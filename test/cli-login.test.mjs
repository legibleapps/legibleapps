// legible-app login and legible-app access-log, against a fake outpost: the one-time
// listener, the state check, the code exchange, the token file, and the
// export's paging. the reference runtime's own tests run both against it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { exportLog, note } from "../cli/access-log.mjs";
import { login, logout, safeForToken, savedLogin, tokenFor } from "../cli/login.mjs";
import { execFile } from "node:child_process";

const TOKEN = "cli.sealed-token-value";
const USER = { sub: "alice", tier: "signer", name: "Alice", email: "alice@example.test" };

// The fake outpost: POST /auth/cli/token checks the verifier against the
// challenge the CLI sent; GET /api/access-log serves `log` in pages of `page`.
let server, base, host, cfg;
const seen = { challenge: null, exchanges: [], gets: [], posts: [] };
let exchangeStatus = 200;
let log = [];
const exp = () => Math.floor(Date.now() / 1000) + 3600;

before(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, "http://x");
    const json = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (req.method === "POST" && url.pathname === "/auth/cli/token") {
      const { code, verifier } = JSON.parse(body);
      seen.exchanges.push({ code, verifier, origin: req.headers.origin, cookie: req.headers.cookie });
      const ok = exchangeStatus === 200 && code === "the-code" &&
        createHash("sha256").update(verifier).digest("base64url") === seen.challenge;
      return ok ? json(200, { token: TOKEN, exp: exp(), user: USER }) : json(400, { errors: ["no"] });
    }
    if (req.method === "GET" && url.pathname === "/api/access-log") {
      seen.gets.push({ query: Object.fromEntries([...url.searchParams.keys()].map((k) => [k, url.searchParams.getAll(k)])), auth: req.headers.authorization });
      const after = Number(url.searchParams.get("after") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 500);
      const entries = log.filter((e) => e.seq > after).slice(0, limit);
      return json(200, { entries, next: entries.length ? entries.at(-1).seq : null });
    }
    if (req.method === "POST" && url.pathname === "/api/access-log/note") {
      seen.posts.push({ body: JSON.parse(body), auth: req.headers.authorization });
      return req.headers.authorization === `Bearer ${TOKEN}`
        ? json(200, { note: JSON.parse(body).reason })
        : json(403, { errors: ["a note has to name someone: sign in with legible-app login"] });
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  host = `127.0.0.1:${server.address().port}`;
  base = `http://${host}`;
});
after(() => server.close());

beforeEach(() => {
  cfg = mkdtempSync(join(tmpdir(), "outpost-login-"));
  process.env.XDG_CONFIG_HOME = cfg;
  Object.assign(seen, { challenge: null, exchanges: [], gets: [], posts: [] });
  exchangeStatus = 200;
});
afterEach(() => rmSync(cfg, { recursive: true, force: true }));

const file = () => join(cfg, "legible-app", `${host}.json`);

// Plays the browser and the outpost's consent page: checks what the CLI
// opened, then sends the callback with the given state (default: the CLI's).
function browser({ state, code = "the-code", result } = {}) {
  return async (opened) => {
    const u = new URL(opened);
    assert.equal(`${u.protocol}//${u.host}${u.pathname}`, `${base}/auth/cli`);
    assert.match(u.searchParams.get("state"), /^[A-Za-z0-9_-]{16,64}$/);
    assert.match(u.searchParams.get("challenge"), /^[A-Za-z0-9_-]{43}$/);
    assert.match(u.searchParams.get("port"), /^[0-9]+$/);
    assert.equal(u.searchParams.has("paste"), false);
    seen.challenge = u.searchParams.get("challenge");
    const cb = `http://127.0.0.1:${u.searchParams.get("port")}/callback?state=${state ?? u.searchParams.get("state")}&code=${code}`;
    const res = await fetch(cb);
    if (result) result.push({ status: res.status, text: await res.text(), port: u.searchParams.get("port") });
  };
}

test("login: one callback with the right state saves a 0600 token file, and tokenFor returns it", async () => {
  const result = [];
  const got = await login(base, { open: browser({ result }) });
  assert.deepEqual(got.user, USER);
  assert.equal(typeof got.exp, "number");
  assert.equal(result[0].status, 200);
  assert.match(result[0].text, /close this tab/i);
  assert.equal(statSync(file()).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file(), "utf8"))).sort(), ["exp", "token", "user"]);
  assert.equal(tokenFor(base), TOKEN);
  assert.equal(tokenFor(`${base}/some/path`), TOKEN, "keyed by host");
  // The exchange: the code and verifier, as JSON, with no cookie and no Origin.
  assert.equal(seen.exchanges.length, 1);
  assert.equal(seen.exchanges[0].origin, undefined);
  assert.equal(seen.exchanges[0].cookie, undefined);
  assert.match(seen.exchanges[0].verifier, /^[A-Za-z0-9_-]{43}$/);
});

test("login: the listener is gone after its one callback", async () => {
  const result = [];
  await login(base, { open: browser({ result }) });
  await assert.rejects(fetch(`http://127.0.0.1:${result[0].port}/callback?state=x&code=y`));
});

test("login: a callback with the wrong state is refused, and nothing is saved", async () => {
  const result = [];
  await assert.rejects(login(base, { open: browser({ state: "wrong-state-0123456789", result }), timeout: 300 }), /timed out/);
  assert.equal(result[0].status, 400);
  assert.equal(seen.exchanges.length, 0, "the code was never traded");
  assert.equal(existsSync(file()), false);
  assert.equal(tokenFor(base), null);
  await assert.rejects(fetch(`http://127.0.0.1:${result[0].port}/callback?state=x&code=y`), "closed after the timeout");
});

test("login: odd callbacks (a multibyte state, a bad URL) are refused, the process lives, and the right one still signs in", async () => {
  const odd = [];
  const got = await login(base, {
    open: async (opened) => {
      const u = new URL(opened);
      seen.challenge = u.searchParams.get("challenge");
      const at = `http://127.0.0.1:${u.searchParams.get("port")}`;
      // 32 characters, 64 bytes: the same length as a state only in characters.
      odd.push((await fetch(`${at}/callback?state=${"%C3%A9".repeat(32)}&code=the-code`)).status);
      odd.push((await fetch(`${at}/callback?state=${"%C3%A9".repeat(u.searchParams.get("state").length)}&code=the-code`)).status);
      odd.push((await fetch(`${at}/callback?state=%ZZ&code=the-code`)).status);
      odd.push((await fetch(`${at}/callback?code=the-code`)).status);
      odd.push((await fetch(`${at}/callback?state=${u.searchParams.get("state")}&code=the-code`)).status);
    },
  });
  assert.deepEqual(odd, [400, 400, 400, 400, 200]);
  assert.deepEqual(got.user, USER);
  assert.equal(seen.exchanges.length, 1);
  assert.equal(tokenFor(base), TOKEN);
});

test("login: a refused exchange saves nothing", async () => {
  exchangeStatus = 400;
  const result = [];
  await assert.rejects(login(base, { open: browser({ result }) }), /400/);
  assert.notEqual(result[0].status, 200);
  assert.equal(existsSync(file()), false);
});

test("login --paste: prints a paste URL, reads the code, and saves the token", async () => {
  let shown;
  const got = await login(base, {
    paste: true,
    open: () => assert.fail("paste mode opens no browser"),
    readCode: async (url) => {
      shown = new URL(url);
      seen.challenge = shown.searchParams.get("challenge");
      return "  the-code\n";
    },
  });
  assert.equal(shown.searchParams.get("paste"), "1");
  assert.equal(shown.searchParams.has("port"), false);
  assert.match(shown.searchParams.get("state"), /^[A-Za-z0-9_-]{16,64}$/);
  assert.deepEqual(got.user, USER);
  assert.equal(tokenFor(base), TOKEN);
});

test("tokenFor: null with no file, an expired file, or another host's file", () => {
  assert.equal(tokenFor(base), null);
  mkdirSync(join(cfg, "legible-app"), { recursive: true });
  writeFileSync(file(), JSON.stringify({ token: TOKEN, user: USER, exp: Math.floor(Date.now() / 1000) - 5 }), { mode: 0o600 });
  assert.equal(tokenFor(base), null);
  writeFileSync(file(), JSON.stringify({ token: TOKEN, user: USER, exp: exp() }), { mode: 0o600 });
  assert.equal(tokenFor(base), TOKEN);
  assert.equal(tokenFor("http://127.0.0.2:1"), null);
  writeFileSync(file(), "not json");
  assert.equal(tokenFor(base), null);
});

test("safeForToken: https anywhere, http only to this computer", () => {
  for (const u of ["https://outpost.acme.test", "https://outpost.acme.test:8443/x", "http://localhost:9876",
    "http://policies.localhost:9876", "http://127.0.0.1:1", "http://[::1]:9876"]) assert.equal(safeForToken(u), true, u);
  for (const u of ["http://outpost.acme.test", "http://10.0.0.5:9876", "http://localhost.evil.test",
    "http://127.0.0.2:1", "ftp://localhost"]) assert.equal(safeForToken(u), false, u);
});

test("login: refuses a plain-http outpost, opens nothing and saves nothing", async () => {
  await assert.rejects(login("http://outpost.acme.test", { open: () => assert.fail("no browser") }), /isn't https/);
  assert.equal(existsSync(join(cfg, "legible-app", "outpost.acme.test.json")), false);
});

test("tokenFor: a login saved for a host is never handed out for http:// to it", () => {
  mkdirSync(join(cfg, "legible-app"), { recursive: true });
  writeFileSync(join(cfg, "legible-app", "outpost.acme.test.json"), JSON.stringify({ token: TOKEN, user: USER, exp: exp() }), { mode: 0o600 });
  assert.equal(tokenFor("https://outpost.acme.test"), TOKEN);
  assert.equal(tokenFor("http://outpost.acme.test"), null);
  assert.deepEqual(savedLogin("http://outpost.acme.test"), { insecure: true });
  assert.equal(savedLogin("http://other.acme.test"), null);
});

// The CLI itself, as a child process (async: the fake outpost answers from this one).
const cli = (args, env = {}) => new Promise((resolve) => {
  execFile(process.execPath, [join(import.meta.dirname, "../cli/legible-app.mjs"), ...args],
    { env: { ...process.env, XDG_CONFIG_HOME: cfg, LEGIBLE_APP_TOKEN: "deploy-token-from-env", ...env } },
    (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
});

test("an expired login stops the command, instead of falling back to LEGIBLE_APP_TOKEN", async () => {
  mkdirSync(join(cfg, "legible-app"), { recursive: true });
  writeFileSync(file(), JSON.stringify({ token: TOKEN, user: USER, exp: Math.floor(Date.now() / 1000) - 5 }), { mode: 0o600 });
  assert.deepEqual(savedLogin(base), { expired: true });
  log = [];
  const r = await cli(["access-log", "--url", base]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, new RegExp(`login expired for ${host}: run legible-app login`));
  assert.equal(seen.gets.length, 0, "nothing was sent");
  // --token is used as given.
  const t = await cli(["access-log", "--url", base, "--token", "given-token"]);
  assert.equal(t.code, 0, t.stderr);
  assert.equal(seen.gets[0].auth, "Bearer given-token");
  // A live login is used ahead of LEGIBLE_APP_TOKEN.
  writeFileSync(file(), JSON.stringify({ token: TOKEN, user: USER, exp: exp() }), { mode: 0o600 });
  seen.gets = [];
  assert.equal((await cli(["access-log", "--url", base])).code, 0);
  assert.equal(seen.gets[0].auth, `Bearer ${TOKEN}`);
});

test("a login saved for a host isn't sent over plain http, and the command says so", async () => {
  mkdirSync(join(cfg, "legible-app"), { recursive: true });
  writeFileSync(join(cfg, "legible-app", "outpost.acme.test.json"), JSON.stringify({ token: TOKEN, user: USER, exp: exp() }), { mode: 0o600 });
  const r = await cli(["records", "--url", "http://outpost.acme.test"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /not sending the login for outpost\.acme\.test over http:/);
});

test("a command that talks to a host, with no URL or a bare --url, says it needs one", async () => {
  for (const args of [["deploy", "apps/x"], ["records"], ["schedules", "--url"], ["login", "--url"]]) {
    const r = await cli(args, { LEGIBLE_APP_URL: "" });
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.stderr, new RegExp(`^legible-app ${args[0]} needs --url URL \\(or LEGIBLE_APP_URL\\)`), args.join(" "));
  }
  // LEGIBLE_APP_URL is enough.
  log = [];
  mkdirSync(join(cfg, "legible-app"), { recursive: true });
  writeFileSync(file(), JSON.stringify({ token: TOKEN, user: USER, exp: exp() }), { mode: 0o600 });
  const r = await cli(["access-log"], { LEGIBLE_APP_URL: base });
  assert.equal(r.code, 0, r.stderr);
});

test("logout removes the token file", async () => {
  await login(base, { open: browser() });
  assert.equal(logout(base), true);
  assert.equal(existsSync(file()), false);
  assert.equal(logout(base), false);
});

test("exportLog: pages on next until a short page, oldest first, one JSON line each", async () => {
  log = [1, 2, 3, 4, 5].map((seq) => ({ seq, id: seq, kind: "admin", note: null }));
  const lines = [];
  await exportLog(base, TOKEN, { since: "1d", who: "alice@example.test", kinds: ["admin", "note"], limit: 2 }, (l) => lines.push(l));
  assert.deepEqual(lines.map((l) => JSON.parse(l).seq), [1, 2, 3, 4, 5]);
  assert.ok(lines.every((l) => !l.includes("\n")));
  assert.equal(seen.gets[0].auth, `Bearer ${TOKEN}`);
  assert.deepEqual(seen.gets[0].query.since, ["1d"]);
  assert.deepEqual(seen.gets[0].query.who, ["alice@example.test"]);
  assert.deepEqual(seen.gets[0].query.kind, ["admin", "note"]);
  assert.equal(seen.gets[0].query.after, undefined);
  assert.deepEqual(seen.gets.slice(1).map((g) => g.query.after[0]), ["2", "4"], "no read past the short last page");
});

test("exportLog: an empty log, or a full last page, ends on the next read", async () => {
  log = [1, 2].map((seq) => ({ seq }));
  await exportLog(base, TOKEN, { limit: 2 }, () => {});
  assert.deepEqual(seen.gets.map((g) => g.query.after?.[0]), [undefined, "2"]);
  seen.gets = [];
  log = [];
  const lines = [];
  await exportLog(base, TOKEN, {}, (l) => lines.push(l));
  assert.deepEqual(lines, []);
  assert.equal(seen.gets.length, 1);
});

test("note: posts the reason, and a refusal is an error with the outpost's message", async () => {
  await note(base, TOKEN, "reading the bucket");
  assert.deepEqual(seen.posts[0].body, { reason: "reading the bucket" });
  await assert.rejects(note(base, "deploy", "x"), /a note has to name someone: sign in with legible-app login/);
});
