// The conformance runner: every case in conformance/cases/ against one runtime.
//
//   npm run conformance                       # against legible-app dev, as TAP
//   CONFORMANCE_ADAPTER=./my-adapter.mjs node --test --test-reporter=tap conformance/run.test.mjs
//
// conformance/README.md says what a case and an adapter are. Each guarantee
// the app contract marks "not yet a case" is reported too, as a TODO, so a
// run says what it doesn't cover. A case of a runtime profile
// (docs/runtime-profiles.md) runs only if the adapter claims the profile, and
// is reported as not claimed otherwise.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Bundle, generateKey } from "@legiblerecords/legible";
import { buildApp } from "../cli/build.mjs";
import { deployBody, sendDeploy } from "../cli/deploy.mjs";
import { packRelease } from "../cli/release.mjs";
import { ALGS, verifiesWith } from "../cli/lib/signature.js";
import { contentDigest, enrollProof, generateKeyPair, newVerifier, pkceChallenge, publicKeyJson, signRequest } from "../cli/lib/native.js";
import { readProfiles } from "./profiles.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const APPS = ["probe", "probe-files", "probe-egress", "probe-job", "probe-memory"].map((a) => resolve(HERE, "apps", a));
const PEOPLE = {
  alice: { sub: "alice", name: "Alice", tier: "staff" },
  sam: { sub: "sam", name: "Sam", tier: "signer" },
  // A guest, named for probe alone (guests/1).
  gail: { sub: "gail", name: "Gail", tier: "staff", guest: true, apps: ["probe"] },
  // A guest who is a signer: a signer only in probe, and none in the archive.
  gwen: { sub: "gwen", name: "Gwen", tier: "signer", guest: true, apps: ["probe"] },
  // A guest no case signs in, named for no app: the archive never sees gus,
  // so can't tell him from one (archive/1).
  gus: { sub: "gus", name: "Gus", tier: "staff", guest: true, apps: [] },
  // A member, not a guest, from outside the organization: no identity from
  // its identity provider (guests/1, archive/1).
  otto: { sub: "otto", name: "Otto", tier: "staff", outside: true },
};
// The secrets a case's credential carries; only the mock vendor checks them.
// A bearer credential has VENDOR_TOKEN; an OAuth client credential
// VENDOR_CLIENT_ID and VENDOR_CLIENT_SECRET; a GitHub App VENDOR_APP_KEY, an
// RSA key made for the run, in PKCS #1 PEM as GitHub gives one.
const VENDOR_TOKEN = "conformance-vendor-token";
const VENDOR_CLIENT_ID = "conformance-client-id";
const VENDOR_CLIENT_SECRET = "conformance-client-secret";
const VENDOR_APP_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 });
const VENDOR_SECRETS = {
  token: VENDOR_TOKEN,
  clientId: VENDOR_CLIENT_ID,
  clientSecret: VENDOR_CLIENT_SECRET,
  privateKey: VENDOR_APP_KEY.privateKey.export({ type: "pkcs1", format: "pem" }),
  appId: "4242",
  installationId: "77",
};

const cases = readdirSync(resolve(HERE, "cases")).filter((f) => f.endsWith(".json")).sort()
  .map((f) => ({ file: f, ...JSON.parse(readFileSync(resolve(HERE, "cases", f), "utf8")) }));

if (!process.env.CONFORMANCE_ADAPTER) throw new Error("set CONFORMANCE_ADAPTER to the runtime's adapter (README.md, An adapter)");
const adapterPath = pathToFileURL(resolve(process.cwd(), process.env.CONFORMANCE_ADAPTER)).href;

const PROFILES = readProfiles();

// The guarantees docs/app-contract.md marks "not yet a case".
function notYetCases() {
  const contract = readFileSync(resolve(HERE, "../spec/app-contract.md"), "utf8");
  const section = contract.split(/^## Guarantees$/m)[1]?.split(/^## /m)[0] ?? "";
  return section.split("\n").filter((l) => l.startsWith("| ") && l.trim().endsWith("| *not yet a case* |"))
    .map((l) => l.slice(2).split(" | ")[0].replace(/`/g, ""));
}

// A vendor for the egress cases: it answers any call with what it saw, and
// whether a credential came with it. Never sees the app.
//
// It also mints tokens, as the two minting kinds' vendors do (contract §
// Calling out): `POST /oauth/token` for an OAuth client credential, and
// `POST /app/installations/<id>/access_tokens` for a GitHub App, which
// checks the app's JWT against VENDOR_APP_KEY. A call carrying a minted token
// says which kind minted it (`via`) and which of that kind's tokens it is
// (`mint`: 1 for the first the vendor gave, 2 for the next), so a case sees
// a token reused, and minted again. `GET /revoke` makes every minted token
// answer 401 from then on. A refused mint answers with a body the proxy must
// not pass on (`token-endpoint-refusal`).
let vendor;
function startVendor() {
  const minted = new Map(); // token → { via, mint }, while it is live
  const count = { oauth: 0, "github-app": 0 };
  const mint = (via) => {
    const token = `minted-${via}-${++count[via]}-${createHash("sha256").update(String(Math.random())).digest("hex").slice(0, 16)}`;
    minted.set(token, { via, mint: count[via] });
    return token;
  };
  const refuse = (res, why) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "invalid_client", detail: "token-endpoint-refusal", why }));
  };
  const jwtOk = (header) => {
    const jwt = /^Bearer (.+)$/.exec(header ?? "")?.[1];
    const parts = jwt?.split(".") ?? [];
    if (parts.length !== 3) return "no JWT";
    let head, claims;
    try {
      head = JSON.parse(Buffer.from(parts[0], "base64url"));
      claims = JSON.parse(Buffer.from(parts[1], "base64url"));
    } catch { return "a JWT part isn't JSON"; }
    if (head.alg !== "RS256") return "not RS256";
    if (!verify("sha256", Buffer.from(`${parts[0]}.${parts[1]}`), VENDOR_APP_KEY.publicKey, Buffer.from(parts[2], "base64url"))) return "a bad signature";
    if (String(claims.iss) !== VENDOR_APP_ID) return "the wrong iss";
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isInteger(claims.iat) || !Number.isInteger(claims.exp)) return "no iat or exp";
    if (claims.iat > now + 5 || claims.exp <= now || claims.exp - claims.iat > 600) return "iat and exp out of bounds";
    return null;
  };
  return new Promise((resolveStart) => {
    vendor = http.createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      const path = req.url.split("?")[0];
      if (req.method === "POST" && path === "/oauth/token") {
        const basic = `Basic ${Buffer.from(`${VENDOR_CLIENT_ID}:${VENDOR_CLIENT_SECRET}`).toString("base64")}`;
        if (req.headers.authorization !== basic) return refuse(res, "client credentials");
        if (!/^application\/x-www-form-urlencoded/.test(req.headers["content-type"] ?? "")) return refuse(res, "content-type");
        if (new URLSearchParams(body).get("grant_type") !== "client_credentials") return refuse(res, "grant_type");
        res.writeHead(200, { "content-type": "application/json" });
        // "Bearer", as many vendors write it: a token type in any case.
        return res.end(JSON.stringify({ access_token: mint("oauth"), expires_in: 3600, token_type: "Bearer" }));
      }
      const install = /^\/app\/installations\/([0-9]+)\/access_tokens$/.exec(path);
      if (req.method === "POST" && install) {
        if (install[1] !== VENDOR_INSTALLATION_ID) return refuse(res, "installation");
        const why = jwtOk(req.headers.authorization);
        if (why) return refuse(res, why);
        res.writeHead(201, { "content-type": "application/json" });
        return res.end(JSON.stringify({ token: mint("github-app"), expires_at: new Date(Date.now() + 3600_000).toISOString() }));
      }
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      if (bearer?.startsWith("minted-") && !minted.has(bearer)) {
        res.writeHead(401, { "content-type": "application/json" });
        return res.end(JSON.stringify({ vendor: true, error: "token revoked" }));
      }
      const by = minted.get(bearer);
      if (path === "/revoke" && by) minted.clear();
      // `/cookie` also sets a cookie, which the proxy mustn't pass on.
      res.writeHead(200, { "content-type": "application/json", ...(path === "/cookie" ? { "set-cookie": "vendor-session=conformance; Path=/" } : {}) });
      res.end(JSON.stringify({
        vendor: true, method: req.method, path: req.url,
        authorized: bearer === VENDOR_TOKEN || Boolean(by),
        ...(by ? { via: by.via, mint: by.mint } : {}),
      }));
    }).listen(0, "127.0.0.1", () => resolveStart(`http://127.0.0.1:${vendor.address().port}`));
  });
}
// The GitHub App the vendor knows, and its installation.
const VENDOR_APP_ID = VENDOR_SECRETS.appId;
const VENDOR_INSTALLATION_ID = VENDOR_SECRETS.installationId;

// Each app folder built into the bundle the contract defines (§ The bundle
// and its hash): { dir, manifest, code, assets }, with each static file at
// dir/files/<sha256>. Built from a copy, so nothing is written into the
// repository. An adapter may install the bundle and never build anything.
const buildDir = mkdtempSync(join(tmpdir(), "conformance-build-"));
async function bundleOf(appDir) {
  const copy = join(buildDir, appDir.split("/").at(-1));
  rmSync(copy, { recursive: true, force: true });
  cpSync(appDir, copy, { recursive: true });
  return buildApp(copy);
}

// A copy of apps/<appDir> with its manifest's id and version set to these
// (each kept when absent), for a case that needs an app of its own; and with
// nativeEnroll, its nativeApps.enroll replaced; and with icon, its manifest's
// icon replaced.
let copies = 0;
function appCopy(appDir, { id, version, nativeEnroll, icon } = {}) {
  const dir = join(buildDir, "copies", String(++copies), appDir);
  cpSync(resolve(HERE, "apps", appDir), dir, { recursive: true });
  const file = join(dir, "legible-app.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  if (id !== undefined) manifest.id = id;
  if (version !== undefined) manifest.version = version;
  if (nativeEnroll !== undefined) manifest.nativeApps.enroll = nativeEnroll;
  if (icon !== undefined) manifest.icon = icon;
  writeFileSync(file, JSON.stringify(manifest, null, 2));
  return { dir, manifest };
}

// Publisher keys for the releases/1 cases, each made the first time a case
// names it ("<publisher>/<id>", such as "acme.example/k1") and kept for the
// run: { secretKey, keySetEntry: { public_key, … } }.
const keys = new Map();
function keyOf(name) {
  if (!keys.has(name)) {
    const at = name.lastIndexOf("/");
    if (at < 1) throw new Error(`a key is named <publisher>/<id>, not "${name}"`);
    keys.set(name, generateKey(name.slice(0, at), name.slice(at + 1)));
  }
  return keys.get(name);
}

// A release's bytes, as a publisher packs it with `legible-app release`: the app
// in apps/<app> (probe-release by default) under the id and version given,
// signed with key (unsigned without one). damage "tamper" changes a byte of
// the app's bundle after signing; "substitute" puts in its place the bundle of
// another build of the app, whole and consistent (its version 100 higher),
// so only checking the signed manifest's hashes refuses it. bundleHashAs saves the app's bundle hash
// (the contract's § The bundle and its hash) under a name.
// The damage a release step may ask for (test/contract.test.mjs checks the same list).
const DAMAGE = ["tamper", "substitute"];
async function releaseOf(spec, vars) {
  const { dir, manifest } = appCopy(spec.app ?? "probe-release", spec);
  let zip = await packRelease({
    appDir: dir, secretKey: spec.key ? keyOf(spec.key).secretKey : undefined,
    sequence: spec.sequence, release: `${manifest.id} ${spec.sequence}`,
    ...(spec.contract !== undefined ? { contract: spec.contract } : {}),
  });
  if (spec.damage !== undefined) {
    if (!DAMAGE.includes(spec.damage)) throw new Error(`no damage "${spec.damage}"`);
    writeFileSync(join(dir, "signed.zip"), zip);
    const args = [resolve(HERE, "./release-damage.mjs"), spec.damage, join(dir, "signed.zip"), join(dir, "tampered.zip")];
    if (spec.damage === "substitute") {
      const other = appCopy(spec.app ?? "probe-release", { id: manifest.id, version: manifest.version + 100 });
      await buildApp(other.dir);
      args.push(join(other.dir, ".legible-app", "bundle.json"));
    }
    const r = spawnSync(process.execPath, args);
    if (r.status !== 0) throw new Error(`tampering with a release failed: ${r.stderr}`);
    zip = readFileSync(join(dir, "tampered.zip"));
  }
  if (spec.bundleHashAs) vars[spec.bundleHashAs] = JSON.parse(readFileSync(join(dir, ".legible-app", "bundle.json"), "utf8")).manifest.bundleHash;
  return zip;
}

// The form on an HTML page that posts to path, as a browser would send it:
// each of its inputs' name and value, URL-encoded. Only that much of the
// page's markup is read; the rest is the runtime's own.
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeHtml = (t) => t.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (whole, dec, hex, name) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = dec !== undefined ? Number(dec) : parseInt(hex, 16);
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});
function attributes(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    out[m[1].toLowerCase()] = unescapeHtml(m[2] ?? m[3] ?? m[4]);
  }
  return out;
}
function formOf(html, path, base) {
  for (const m of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const action = attributes(m[1]).action;
    if (action === undefined || new URL(action, base).pathname !== path) continue;
    const fields = new URLSearchParams();
    for (const input of m[2].matchAll(/<input\b([^>]*)>/gi)) {
      const a = attributes(input[1]);
      if (a.name !== undefined) fields.append(a.name, a.value ?? "");
    }
    return fields.toString();
  }
  return null;
}

// Playwright, for steps that need a real browser (what a CSP or a content
// type actually stops). Without it, those cases are skipped and say why.
let playwright;
try {
  playwright = createRequire(import.meta.url)("playwright");
} catch {
  playwright = null;
}
let browser;
async function browserFor() {
  browser ??= await playwright.chromium.launch(runtime.browserLaunchOptions ?? {});
  return browser;
}

let runtime;
const sessions = new Map();
// The sessions a person had when they last signed out everywhere, by the same
// key: what a step with `priorSession` sends, to show it no longer opens.
const priorSessions = new Map();

before(async () => {
  const adapter = await import(adapterPath);
  const bundles = [];
  for (const dir of APPS) bundles.push(await bundleOf(dir));
  runtime = await adapter.start({ apps: APPS, bundles, vendor: await startVendor() });
}, { timeout: 180_000 });

after(async () => { await browser?.close(); await runtime?.stop(); vendor?.close(); rmSync(buildDir, { recursive: true, force: true }); });

async function cookieFor(who, app) {
  const key = `${who}@${app ?? ""}`;
  if (!sessions.has(key)) {
    const person = PEOPLE[who];
    if (!person) throw new Error(`no person "${who}"; the cases know ${Object.keys(PEOPLE).join(", ")}`);
    sessions.set(key, await runtime.session(person, app));
  }
  return sessions.get(key);
}

// The session a person had, at an app or the host, before they last signed
// out everywhere in this case.
function priorCookieFor(who, app) {
  const key = `${who}@${app ?? ""}`;
  if (!priorSessions.has(key)) throw new Error(`priorSession: ${who} had no session at ${app ?? "the host"} before signing out; a step before the sign-out makes one`);
  return priorSessions.get(key);
}

// What the adapter says its runtime claims: { "<profile>": { <parameter>: n } }.
const claimed = () => runtime.profiles ?? {};

// The cases the adapter says its runtime knowingly doesn't meet yet:
// { "<case id>": "<why>" }.
const knownGaps = () => runtime.knownGaps ?? {};

// "{param:<name>}" is a parameter the runtime declared for a profile the case
// requires. A symbol, so no saved body can have its name.
const PARAMS = Symbol("params");
// Every answer a case's requests got, for scanAnswers: { name, bytes }, the
// bytes its status line, headers and body.
const ANSWERS = Symbol("answers");

// "{app}" and "{host}" are origins; "{app:<id>}" is another app's;
// "{var:<name>}" is a body an earlier step saved with saveBodyAs.
function fill(value, app, vars) {
  return value
    .replace(/\{param:([A-Za-z0-9]+)\}/g, (_, name) => {
      const value = vars[PARAMS]?.[name];
      if (value === undefined) throw new Error(`no parameter "${name}" in the profiles this case requires`);
      return String(value);
    })
    .replaceAll("{app}", runtime.url(app))
    .replaceAll("{host}", runtime.url(null))
    .replace(/\{app:([a-z][a-z0-9-]*)\}/g, (_, other) => runtime.url(other))
    .replace(/\{publicKey:([^}]+)\}/g, (_, name) => keyOf(name).keySetEntry.public_key)
    .replace(/\{challenge:([a-z][a-z0-9-]*)\}/g, (_, key) => {
      const c = vars[CHALLENGES]?.[key];
      if (c === undefined) throw new Error(`no challenge for native app key "${key}"`);
      return c;
    })
    .replace(/\{nativeId:([a-z][a-z0-9-]*)\}/g, (_, key) => nativeKey(vars, key).id)
    .replace(/\{var:([a-z][a-z0-9-]*)\}/g, (_, name) => {
      if (!(name in vars)) throw new Error(`no saved value "${name}"`);
      return vars[name];
    });
}

// A scan for sealed-secrets/1: each of `find` must be in what the adapter
// gives (a control: the scan sees what the runtime keeps), and no form of
// each of `absent` may be: as text, base64, base64url or hex. "{secret}" is
// the token a bearer credential carries, "{clientSecret}" an OAuth client
// credential's secret.
function scan(parts, step, at) {
  const fillSecret = (t) => t.replaceAll("{secret}", VENDOR_TOKEN).replaceAll("{clientSecret}", VENDOR_CLIENT_SECRET);
  const forms = (t) => {
    const b = Buffer.from(t, "utf8");
    return [t, b.toString("base64").replace(/=+$/, ""), b.toString("base64url"), b.toString("hex")];
  };
  const has = (needle) => parts.find(({ bytes }) => bytes.indexOf(Buffer.from(needle, "utf8")) !== -1)?.name;
  for (const f of step.find ?? []) {
    assert.ok(has(fillSecret(f)), `${at}: ${JSON.stringify(f)} isn't anywhere in ${parts.length} parts: the scan doesn't see what the runtime keeps`);
  }
  for (const a of step.absent ?? []) {
    for (const form of forms(fillSecret(a))) {
      const where = has(form);
      assert.ok(!where, `${at}: ${a === "{secret}" ? "the credential's secret" : JSON.stringify(a)} is in ${where}${form === fillSecret(a) ? "" : ` (as ${form})`}`);
    }
  }
}
const asParts = (list) => list.map(({ name, bytes }) => ({ name, bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes) }));

// An action asks the runtime to do something a person or a clock would, not
// to answer a request. Each needs a method the adapter may not have.
const ACTIONS = {
  runSchedule: { method: "runSchedule", run: (s) => runtime.runSchedule(s.app) },
  setCredential: {
    method: "setCredential",
    // The runner's secrets, then the case's fields: a case may give a wrong
    // secret of its own (`clientSecret`) to see the vendor refuse it.
    run: (s) => runtime.setCredential({ ...VENDOR_SECRETS, ...s.credential }),
  },
  // What the runtime keeps, and what it logged, scanned (sealed-secrets/1).
  scanAtRest: { method: "atRest", run: async (s, at) => scan(asParts(await runtime.atRest()), s, at) },
  scanLogs: { method: "logs", run: async (s, at) => scan([{ name: "logs", bytes: Buffer.from(await runtime.logs(), "utf8") }], s, at) },
  // Every answer the case's requests have got so far (sealed-secrets/1).
  scanAnswers: { run: async (s, at, vars) => scan(vars[ANSWERS], s, at) },
  // The off-node copy (offnode-encrypted/1): `find` must be in its contents as
  // the runtime reads them, the control; `absent` in no form in its bytes or
  // its objects' names.
  scanOffNode: {
    method: "offNode",
    run: async (s, at) => {
      const { raw, plain } = await runtime.offNode();
      scan(asParts(plain), { find: s.find }, `${at} (the copy as the runtime reads it)`);
      const named = asParts(raw).flatMap((p) => [p, { name: `${p.name} (its name)`, bytes: Buffer.from(p.name, "utf8") }]);
      assert.ok(raw.length > 0, `${at}: the off-node copy has no objects`);
      scan(named, { absent: s.absent }, `${at} (the copy's bytes and names)`);
    },
  },
  // A change to the off-node copy, as someone with the bucket could make:
  // "flip" a byte of its newest object, or "substitute" an older object's
  // bytes for the newest's.
  // "app": the app whose own database's newest object is changed.
  tamperOffNode: { method: "tamperOffNode", run: (s) => runtime.tamperOffNode(s.kind, s.app) },
  // The runtime crashes and starts again on what it had stored (durability/1).
  crash: { method: "crash", run: () => runtime.crash() },
  // The node is lost and the runtime rebuilt from its off-node storage
  // (node-loss/1). Sessions may be lost with it, so every later step signs
  // in again.
  loseNode: { method: "loseNode", run: async () => { await runtime.loseNode(); sessions.clear(); } },
  // The person signs out at the host, as its own sign-out does: every
  // session they had, at the host and at each app, is to stop opening. The
  // runner keeps the ones it held as their prior sessions (`priorSession`),
  // and forgets them as live ones, so a later step signs in again.
  signOutEverywhere: {
    method: "signOutEverywhere",
    run: async (s) => {
      const person = PEOPLE[s.who];
      if (!person) throw new Error(`no person "${s.who}"; the cases know ${Object.keys(PEOPLE).join(", ")}`);
      await runtime.signOutEverywhere(person);
      for (const [key, cookie] of sessions) {
        if (!key.startsWith(`${s.who}@`)) continue;
        priorSessions.set(key, cookie);
        sessions.delete(key);
      }
    },
  },
  // A session at the host, traded for one at an app, as signing in at the
  // app does once the person is signed in at the host: `expect.session` says
  // whether the host gives one. With `priorSession`, the host session is the
  // one the person had before they signed out everywhere.
  exchangeSession: {
    method: "appSession",
    run: async (s, at) => {
      const host = s.priorSession ? priorCookieFor(s.who, null) : await cookieFor(s.who, null);
      const got = await runtime.appSession(host, s.app);
      assert.equal(Boolean(got), s.expect.session, `${at}: a session at ${s.app} from ${s.who}'s ${s.priorSession ? "prior " : ""}session at the host`);
    },
  },
  // A person's subject id, as the host names them (archive/1), saved as
  // `saveAs`: what a signer gives to make them a member or a reader. How a
  // signer finds it is the runtime's, so the adapter says.
  subject: {
    method: "subject",
    run: async (s, at, vars) => {
      const person = PEOPLE[s.who];
      if (!person) throw new Error(`no person "${s.who}"; the cases know ${Object.keys(PEOPLE).join(", ")}`);
      const id = await runtime.subject(person);
      assert.ok(typeof id === "string" && id, `${at}: the adapter gives ${s.who}'s subject id as a string`);
      vars[s.saveAs] = id;
    },
  },
  // What a signer does for native apps (native-apps/1).
  enableNativeApps: { method: "enableNativeApps", run: (s) => runtime.enableNativeApps(s.app) },
  disableNativeApps: { method: "disableNativeApps", run: (s) => runtime.disableNativeApps(s.app) },
  enrollmentToken: {
    method: "enrollmentToken",
    run: async (s, at, vars) => {
      const token = await runtime.enrollmentToken(s.app, s.label ?? "conformance");
      assert.match(token, /^lan1_[A-Za-z0-9_-]{43}@/, `${at}: an enrollment token is lan1_<secret>@<app's hostname>`);
      vars[s.saveAs] = token;
    },
  },
  revokeEnrollmentToken: { method: "revokeEnrollmentToken", run: (s, at, vars) => runtime.revokeEnrollmentToken(s.app, fill(s.token, s.app, vars)) },
  revokeNativeApp: { method: "revokeNativeApp", run: (s, at, vars) => runtime.revokeNativeApp(s.app, nativeKey(vars, s.key).id) },
  // legible-app deploy, through the CLI's own code (cli/deploy.mjs): an app
  // folder built and sent to the host whole, in one request, with a token
  // (cli-deploy/1). id, version: under an id or at a version of its own.
  // tamper: the request changed first, "dropFile" (a file the bundle names
  // left out) or "alterFile" (a file's bytes not its hash).
  // expect.deployed: whether the host took it; expect.messageIncludes: what
  // its refusal says.
  cliDeploy: {
    run: async (s, at, vars) => {
      const dir = appCopy(s.appDir, s).dir;
      await bundleOf(dir);
      const body = deployBody(join(buildDir, dir.split("/").at(-1), ".legible-app"));
      const hashes = Object.keys(body.files);
      if (s.tamper !== undefined && !hashes.length) throw new Error(`${at}: ${s.appDir} has no files to tamper with`);
      if (s.tamper === "dropFile") delete body.files[hashes[0]];
      else if (s.tamper === "alterFile") body.files[hashes[0]] = Buffer.from("not the file this hash names").toString("base64");
      else if (s.tamper !== undefined) throw new Error(`${at}: no tamper "${s.tamper}"`);
      let answer, refusal;
      try {
        answer = await sendDeploy(runtime.url(null), fill(s.token ?? "", null, vars), body, "/api/apps");
      } catch (e) {
        refusal = e.message;
      }
      const e = s.expect ?? {};
      if (e.deployed !== undefined) assert.equal(answer !== undefined, e.deployed, `${at}: deployed (${refusal ?? JSON.stringify(answer)})`);
      if (e.messageIncludes !== undefined) {
        assert.ok(refusal?.includes(e.messageIncludes), `${at}: the refusal should include ${JSON.stringify(e.messageIncludes)}, was ${JSON.stringify(refusal)}`);
      }
    },
  },
  install: {
    method: "install",
    run: async (s, at) => {
      // id, version: the app installed under its own id, or at a version of its own.
      const own = s.id === undefined && s.version === undefined && s.nativeEnroll === undefined && s.icon === undefined;
      const dir = own ? resolve(HERE, "apps", s.appDir) : appCopy(s.appDir, s).dir;
      const r = await runtime.install(dir, await bundleOf(dir));
      const e = s.expect ?? {};
      if (e.installed !== undefined) assert.equal(r.installed, e.installed, `${at}: installed (${r.message})`);
      if (e.messageIncludes !== undefined) {
        assert.ok(r.message.includes(e.messageIncludes), `${at}: message should include ${JSON.stringify(e.messageIncludes)}, was ${JSON.stringify(r.message.slice(0, 400))}`);
      }
    },
  },
};

// Native apps' keys for the native-apps/1 cases, by the name a case gives
// them, kept for that case only: { privateKey, publicKey, verifier, id, last },
// id once the runtime has enrolled it, last the last request it signed (for a
// replay). Each key is made the first time a case names it.
const NATIVE = Symbol("native");
const CHALLENGES = Symbol("challenges");
async function nativeKeyMade(vars, name) {
  vars[NATIVE] ??= new Map();
  if (!vars[NATIVE].has(name)) vars[NATIVE].set(name, { ...(await generateKeyPair()), verifier: newVerifier(), id: null, last: null });
  return vars[NATIVE].get(name);
}
function nativeKey(vars, name) {
  const key = vars[NATIVE]?.get(name);
  if (!key) throw new Error(`no native app key "${name}" in this case`);
  if (!key.id) throw new Error(`native app key "${name}" isn't enrolled`);
  return key;
}

// An enroll step: the body a native app sends to enroll its key, built here
// because it holds a proof: { key, via: "token" | "code", with, label }, and
// to see refusals, proof "wrong" (another key pair's), "p256" or "mldsa65"
// (that half another key's), or "none", verifier "wrong", and shares
// { from, half } for a new key pair whose "p256" or "mlDsa65" half is the
// named key's. A key already enrolled is the same name enrolled again.
async function enrollBody(e, app, vars) {
  const key = await nativeKeyMade(vars, e.key);
  if (e.shares) {
    const from = await nativeKeyMade(vars, e.shares.from);
    const half = e.shares.half;
    if (half !== "p256" && half !== "mlDsa65") throw new Error(`shares.half is p256 or mlDsa65, not ${JSON.stringify(half)}`);
    key.privateKey = { ...key.privateKey, [half]: from.privateKey[half] };
    key.publicKey = { ...key.publicKey, [half]: from.publicKey[half] };
  }
  const secret = fill(e.with, app, vars);
  const other = (await generateKeyPair()).privateKey;
  const prover = e.proof === "wrong" ? other
    : e.proof === "p256" ? { ...key.privateKey, p256: other.p256 }
    : e.proof === "mldsa65" ? { ...key.privateKey, mlDsa65: other.mlDsa65 }
    : key.privateKey;
  const body = { publicKey: await publicKeyJson(key.publicKey) };
  if (e.proof !== "none") body.proof = await enrollProof(prover, secret);
  if (e.via === "token") Object.assign(body, { token: secret, label: e.label ?? `${e.key}'s computer` });
  else if (e.via === "code") Object.assign(body, { code: secret, verifier: e.verifier === "wrong" ? newVerifier() : key.verifier });
  else throw new Error(`an enroll step's via is token or code, not ${JSON.stringify(e.via)}`);
  return { key, path: `/_legible/native/${e.via}`, body: JSON.stringify(body) };
}

// A request signed as a native app: { key, tamper } where tamper is one of
// skew (made ten minutes ago), body (another body sent than signed),
// unenrolled (a key the runtime never saw), p256 or mldsa65 (that one of the
// two signatures made with another key), and signFor an app whose hostname
// the signature names instead of this one's.
async function signNative(step, url, method, body, vars) {
  const n = typeof step.native === "string" ? { key: step.native } : step.native;
  const enrolled = n.tamper === "unenrolled" ? null : nativeKey(vars, n.key);
  const key = enrolled ?? { ...(await generateKeyPair()), id: `na_${newVerifier().slice(0, 22)}` };
  const signedUrl = n.signFor ? runtime.url(n.signFor) + new URL(url).pathname + new URL(url).search : url;
  const created = Math.floor(Date.now() / 1000) - (n.tamper === "skew" ? 600 : 0);
  const signedBody = n.tamper === "body" ? `${body ?? ""} and more` : body;
  const other = n.tamper === "p256" || n.tamper === "mldsa65" ? (await generateKeyPair()).privateKey : null;
  const privateKey = n.tamper === "p256" ? { ...key.privateKey, p256: other.p256 }
    : n.tamper === "mldsa65" ? { ...key.privateKey, mlDsa65: other.mlDsa65 }
    : key.privateKey;
  const out = await signRequest({ method, url: signedUrl, body: signedBody, privateKey, keyId: key.id, created });
  // The digest is the body's, as sent; the signature covers another's.
  if (n.tamper === "body") out["content-digest"] = await contentDigest(body ?? "");
  if (enrolled) enrolled.last = { url, method, body, headers: out };
  return out;
}

// A member of a JSON value: the top-level key, or a path of keys and list
// indexes joined by dots, a negative index counting from the end.
function jsonAt(value, key) {
  if (value !== null && typeof value === "object" && Object.hasOwn(value, key)) return value[key];
  return key.split(".").reduce((v, k) => {
    if (Array.isArray(v) && /^-?[0-9]+$/.test(k)) return v.at(Number(k));
    return v !== null && typeof v === "object" ? v[k] : undefined;
  }, value);
}

// Whether a value has everything `want` names: an object, each of its keys,
// recursively; a string, the same text (placeholders filled, and a number
// read as its text); anything else, the same value.
function matches(actual, want, fillText) {
  if (want !== null && typeof want === "object") {
    return actual !== null && typeof actual === "object" && Object.entries(want).every(([k, v]) => matches(actual[k], v, fillText));
  }
  if (typeof want === "string") return actual !== undefined && actual !== null && String(actual) === fillText(want);
  return actual === want;
}

// The host's records export: for each object listed, some record has
// everything it names.
function checkRecords(res, wants, app, vars, at) {
  const records = JSON.parse(res.body).records;
  assert.ok(Array.isArray(records), `${at}: the body has a list of records`);
  for (const want of wants) {
    assert.ok(records.some((x) => matches(x, want, (t) => fill(t, app, vars))), `${at}: no record has ${JSON.stringify(want)} (of ${records.length})`);
  }
}

// The spec's canonical form (Legible Records § Record sets): no whitespace,
// object keys sorted by their UTF-8 bytes, numbers as JavaScript writes them.
function specCanonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(specCanonical).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${specCanonical(value[k])}`).join(",")}}`;
}

// A record's own signature, as the contract's § A record's signature says:
// ML-DSA-65 (or Ed25519, for what was signed before) over "<$type>
// v<version>\n" and its content line without signature, by a key of the same
// alg in the host's key set, the publisher the host's hostname. A stamped by
// is covered: changing it must not verify.
async function checkRecordSignature(record, at, keys) {
  const { signature, produced_by, source, ...content } = record;
  const shown = `${record.$type} ${record.id}`;
  assert.ok(signature && Object.hasOwn(ALGS, signature.alg) && typeof signature.value === "string", `${at}: ${shown} has an ml-dsa-65 or ed25519 signature`);
  assert.equal(signature.publisher, new URL(runtime.url(null)).hostname, `${at}: ${shown}'s publisher is the host's hostname`);
  const key = keys.find((k) => k.id === signature.key);
  assert.ok(key, `${at}: ${shown}'s key ${signature.key} is in the key set`);
  const raw = Buffer.from(key.public_key, "base64url");
  assert.equal(createHash("sha256").update(raw).digest("hex").slice(0, 16), key.id, `${at}: key ${key.id} is its public key's id`);
  assert.equal(key.alg, signature.alg, `${at}: ${shown}'s alg is its key's`);
  const message = (c) => `${record.$type} v${record.version}\n${specCanonical(c)}`;
  const verifies = (c) => verifiesWith(key, signature.alg, message(c), signature.value);
  assert.ok(verifies(content), `${at}: ${shown}'s signature verifies`);
  if (content.by !== undefined) {
    assert.ok(!verifies({ ...content, by: { emails: ["someone-else@example.test"] } }), `${at}: ${shown}'s signature covers by`);
  }
}

async function hostKeys(at) {
  const set = await runtime.request(`${runtime.url(null)}/.well-known/legible-records/keys.json`, { method: "GET", headers: {} });
  assert.equal(set.status, 200, `${at}: the key set`);
  return JSON.parse(set.body).keys ?? [];
}

// recordsVerified: every record on the export's page has its own signature, and it verifies.
async function verifyRecords(res, at) {
  const keys = await hostKeys(at);
  for (const r of JSON.parse(res.body).records) await checkRecordSignature(r, at, keys);
}

// signedRecord: the body's member of that name is a record whose own signature verifies.
async function verifySignedRecord(res, name, at) {
  const record = JSON.parse(res.body)[name];
  assert.ok(record && typeof record === "object", `${at}: the body has a record under ${name}`);
  await checkRecordSignature(record, at, await hostKeys(at));
}

// The journal (runtime profile journal/1): a page of GET /api/journal,
// checked whole. Every entry is an org.legiblerecords.intent v1 the host
// produced, numbered one more than the entry before it on the page and
// chained to it (log.prev, its content hash with op bodies left out), and to
// any entry an earlier step of the case read; its sig verifies under the
// intent context by a key in the host's key set; and each put's body is the
// record as kept, its bytes' SHA-256 its attachment's and its content hash
// the op's. Each entry's files, in the page's files by its seq, are hashes
// that a member sha256 in one of its bodies names. want: true, or
// { after, newest, entries, files }: after, the seq the
// page's first entry follows, and newest, the page's newest (each a number,
// or text with placeholders filled); entries, one object per entry on the
// page, in order, each matched as `entries` matches, except that null means
// the member is absent; files, one list per entry on the page, in order, of
// the SHA-256s of its files (empty for none).
const JOURNAL = Symbol("journal");
const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");
// A record's or an entry's content hash: its canonical line without
// produced_by and source (Legible Records § Content lines), and for an entry
// without any op's body (§ The log).
function contentHash(record) {
  const { produced_by, source, ...content } = record;
  if (Array.isArray(content.ops)) content.ops = content.ops.map(({ body, ...op }) => op);
  return sha256Hex(specCanonical(content));
}
const HEX64 = /^[0-9a-f]{64}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
function matchesEntry(actual, want, fillText) {
  if (want === null) return actual === undefined;
  if (typeof want === "object") {
    return actual !== null && typeof actual === "object" && Object.entries(want).every(([k, v]) => matchesEntry(actual[k], v, fillText));
  }
  return matches(actual, want, fillText);
}
// An intent's sig: by a key in the host's key set, the host's hostname its
// publisher, under the intent context, over its canonical line without sig
// and without any op's body (Legible Records § Signing).
function checkIntentSig(e, keys, hostname, shown) {
  const { sig, ...unsigned } = e;
  assert.ok(sig && Object.hasOwn(ALGS, sig.alg) && typeof sig.signature === "string", `${shown} has an ml-dsa-65 or ed25519 sig`);
  assert.equal(sig.publisher, hostname, `${shown}'s publisher is the host's hostname`);
  const key = keys.find((k) => k.id === sig.key);
  assert.ok(key, `${shown}'s key ${sig.key} is in the host's key set`);
  assert.ok(Array.isArray(e.ops), `${shown} has ops`);
  const line = specCanonical({ ...unsigned, ops: e.ops.map(({ body, ...op }) => op) });
  assert.ok(verifiesWith(key, sig.alg, `legible-records/v1 intent\n${line}`, sig.signature), `${shown}'s sig verifies`);
  assert.ok(!verifiesWith(key, sig.alg, `legible-records/v1 manifest\n${line}`, sig.signature), `${shown}'s sig is under the intent context`);
}

async function verifyJournal(res, want, app, vars, at) {
  const page = JSON.parse(res.body);
  const { entries, bodies, oldest, newest, generation } = page;
  const files = page.files ?? {};
  assert.ok(files && typeof files === "object" && !Array.isArray(files), `${at}: the page's files, if any, are lists by seq`);
  for (const [seq, list] of Object.entries(files)) {
    assert.ok(entries.some((e) => String(e.log?.seq) === seq), `${at}: files are listed for ${seq}, which isn't an entry on the page`);
    assert.ok(Array.isArray(list) && list.every((h) => HEX64.test(h)), `${at}: entry ${seq}'s files are SHA-256s`);
  }
  assert.ok(Array.isArray(entries), `${at}: the journal's page has a list of entries`);
  assert.ok(bodies && typeof bodies === "object" && !Array.isArray(bodies), `${at}: the page has bodies by SHA-256`);
  assert.ok(Number.isInteger(newest) && newest >= 0, `${at}: newest is a whole number, not ${JSON.stringify(newest)}`);
  assert.ok(oldest === null || (Number.isInteger(oldest) && oldest >= 1 && oldest <= newest + 1), `${at}: oldest is null or a seq, not ${JSON.stringify(oldest)}`);
  assert.ok(typeof generation === "string" && generation, `${at}: the page names the generation`);
  if (entries.length) {
    assert.notEqual(oldest, null, `${at}: entries are held, so oldest isn't null`);
    assert.ok(oldest <= entries[0].log?.seq, `${at}: oldest ${oldest} is after the page's first entry, ${entries[0].log?.seq}`);
    assert.ok(entries.at(-1).log?.seq <= newest, `${at}: newest ${newest} is before the page's last entry, ${entries.at(-1).log?.seq}`);
  }
  const hostname = new URL(runtime.url(null)).hostname;
  const keys = entries.length ? await hostKeys(at) : [];
  const seen = (vars[JOURNAL] ??= new Map()); // seq → content hash, of entries the case has read
  for (const [i, e] of entries.entries()) {
    const shown = `entry ${e.log?.seq ?? i}`;
    assert.equal(e.$type, "org.legiblerecords.intent", `${at}: ${shown} is an intent`);
    assert.equal(e.version, 1, `${at}: ${shown} is version 1`);
    assert.equal(e.produced_by?.app, "host", `${at}: ${shown} is produced by host`);
    const output = e.produced_by?.output;
    assert.ok(typeof output === "string" && output, `${at}: ${shown} names the app in produced_by.output`);
    const suffix = SLUG.test(output) ? output : sha256Hex(output).slice(0, 16);
    assert.ok(typeof e.id === "string" && e.id.endsWith(`-${suffix}`) && /^[a-z0-9]{1,64}$/.test(e.id.slice(0, -suffix.length - 1)),
      `${at}: ${shown}'s id ${JSON.stringify(e.id)} is <intent id>-${suffix}`);
    assert.equal(e.source?.system, "legible-app", `${at}: ${shown}'s source`);
    assert.ok(typeof e.at === "string" && !Number.isNaN(Date.parse(e.at)), `${at}: ${shown} says when it was applied`);
    assert.ok(typeof e.actor?.role === "string", `${at}: ${shown}'s actor has a role`);
    if (e.actor?.person !== undefined) {
      assert.ok(e.actor.person.identifiers?.some((x) => x.system === `legible-app:${hostname}`), `${at}: ${shown}'s person is the host's (legible-app:${hostname})`);
    }
    // Its place in the log.
    const { seq, prev } = e.log ?? {};
    assert.ok(Number.isInteger(seq) && seq >= 1, `${at}: ${shown} has a seq`);
    assert.ok(typeof e.log.generation === "string" && e.log.generation, `${at}: ${shown} has a generation`);
    if (i === 0 && want.after !== undefined) {
      const after = Number(fill(String(want.after), app, vars));
      assert.equal(seq, after + 1, `${at}: the page's first entry follows ${after}`);
    }
    if (i > 0) {
      assert.equal(seq, entries[i - 1].log.seq + 1, `${at}: ${shown} is one more than the entry before it`);
      assert.equal(prev, contentHash(entries[i - 1]), `${at}: ${shown}'s prev is the content hash of the entry before it, bodies left out`);
    }
    if (seen.has(seq - 1)) assert.equal(prev, seen.get(seq - 1), `${at}: ${shown}'s prev is the content hash of entry ${seq - 1}, read before`);
    const hash = contentHash(e);
    if (seen.has(seq)) assert.equal(hash, seen.get(seq), `${at}: ${shown} is the entry of that seq read before`);
    // Its ops, and each put's body.
    assert.ok(Array.isArray(e.ops) && e.ops.length, `${at}: ${shown} has ops`);
    for (const [n, op] of e.ops.entries()) {
      const where = `${at}: ${shown}, op ${n}`;
      assert.ok(["put", "remove"].includes(op.op), `${where} is a put or a remove`);
      assert.ok(typeof op.record?.type === "string" && typeof op.record?.key === "string", `${where} names a record's type and key`);
      if (op.previous !== undefined) assert.match(op.previous, HEX64, `${where}'s previous is a content hash`);
      if (op.op === "remove") {
        assert.match(op.previous ?? "", HEX64, `${where}, a remove, names the content hash it removed`);
        assert.equal(op.body, undefined, `${where}, a remove, has no body`);
        continue;
      }
      assert.match(op.record.sha256 ?? "", HEX64, `${where}, a put, has its record's content hash`);
      const b = op.body;
      assert.ok(b && HEX64.test(b.sha256 ?? ""), `${where}, a put, has a body attachment`);
      assert.equal(b.name, `${op.record.key}.json`, `${where}'s body is named <key>.json`);
      assert.equal(b.media_type, "application/json", `${where}'s body is application/json`);
      const text = bodies[b.sha256];
      assert.equal(typeof text, "string", `${where}'s body is on the page`);
      assert.equal(sha256Hex(text), b.sha256, `${where}'s body's bytes have the attachment's SHA-256`);
      const record = JSON.parse(text);
      assert.equal(text, `${specCanonical(record)}\n`, `${where}'s body is the record's canonical line and a newline`);
      assert.equal(record.$type, op.record.type, `${where}'s body is a record of the op's type`);
      assert.equal(record.id, op.record.key, `${where}'s body is the record of the op's key`);
      assert.equal(contentHash(record), op.record.sha256, `${where}'s body's content hash is the op's`);
    }
    // Its files, each named by one of its puts' bodies.
    const named = new Set();
    const collect = (v) => {
      if (Array.isArray(v)) v.forEach(collect);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) k === "sha256" && typeof x === "string" ? named.add(x) : collect(x);
    };
    for (const op of e.ops) if (op.op === "put") collect(JSON.parse(bodies[op.body.sha256]));
    for (const h of files[String(seq)] ?? []) assert.ok(named.has(h), `${at}: ${shown}'s file ${h} is named by none of its bodies`);
    checkIntentSig(e, keys, hostname, `${at}: ${shown}`);
    seen.set(seq, hash);
  }
  if (want.newest !== undefined) assert.equal(String(newest), fill(String(want.newest), app, vars), `${at}: newest`);
  if (want.entries !== undefined) {
    const fillText = (t) => fill(t, app, vars);
    assert.equal(entries.length, want.entries.length, `${at}: the page has ${want.entries.length} entries, not ${entries.length}`);
    for (const [i, w] of want.entries.entries()) {
      assert.ok(matchesEntry(entries[i], w, fillText), `${at}: entry ${i} on the page has ${JSON.stringify(w)}: ${JSON.stringify(entries[i])}`);
    }
  }
  if (want.files !== undefined) {
    assert.equal(entries.length, want.files.length, `${at}: files are expected for ${want.files.length} entries, the page has ${entries.length}`);
    for (const [i, w] of want.files.entries()) {
      assert.deepEqual(files[String(entries[i].log.seq)] ?? [], w.map((h) => fill(h, app, vars)), `${at}: entry ${i}'s files`);
    }
  }
}

// filed (runtime profile archive/1): each item of a folder's page is one
// record filed with the entry it came in. The entry is signed by the host
// under the intent context and carries no op's body; one of its puts is the
// item's type, key and content hash; and the item's body is that record's
// canonical line and a newline, its content hash the item's.
async function verifyFiled(res, at) {
  const items = JSON.parse(res.body).entries;
  assert.ok(Array.isArray(items), `${at}: the body has a list of entries`);
  const hostname = new URL(runtime.url(null)).hostname;
  const keys = items.length ? await hostKeys(at) : [];
  for (const [i, item] of items.entries()) {
    const shown = `${at}: item ${i} (${item.type} ${item.key})`;
    const e = item.entry;
    assert.ok(e && typeof e === "object" && e.$type === "org.legiblerecords.intent", `${shown} carries its entry`);
    assert.equal(item.seq, e.log?.seq, `${shown}'s seq is its entry's`);
    assert.ok(e.ops.every((op) => op.body === undefined), `${shown}'s entry carries no op's body`);
    checkIntentSig(e, keys, hostname, `${shown}'s entry`);
    assert.ok(e.ops.some((op) => op.op === "put" && op.record?.type === item.type && op.record?.key === item.key && op.record?.sha256 === item.sha256),
      `${shown} is one of its entry's puts`);
    assert.equal(typeof item.body, "string", `${shown} has its body`);
    const record = JSON.parse(item.body);
    assert.equal(item.body, `${specCanonical(record)}\n`, `${shown}'s body is the record's canonical line and a newline`);
    assert.ok(record.$type === item.type && record.id === item.key, `${shown}'s body is that record`);
    assert.equal(contentHash(record), item.sha256, `${shown}'s body's content hash is the item's`);
  }
}

// bundle (runtime profile archive/1): the body is an export, a Legible
// Records bundle signed by a key in the archive's key set, its publisher the
// archive's hostname, sound as the spec checks one; its record set
// records/intent.ndjson holds intents each signed by the host, and each body
// an op points at is in the bundle, its bytes' SHA-256 the attachment's and
// its content hash the op's. want: true, or { intents, intentsAbsent, bodies,
// bodiesAbsent }: intents matched as `entries` matches; bodies, record keys
// whose put carries a body, and bodiesAbsent, keys named whose put carries
// none.
async function verifyBundle(res, want, app, vars, at) {
  assert.ok(res.bytes, `${at}: the adapter gives the export's bytes (request's bytes, conformance/README.md § An adapter)`);
  const bundle = Bundle.open(new Uint8Array(res.bytes));
  const archive = runtime.url("archive");
  const set = await runtime.request(`${archive}/.well-known/legible-records/keys.json`, { method: "GET", headers: {} });
  assert.equal(set.status, 200, `${at}: the archive's key set`);
  const keySet = set.bytes ? new Uint8Array(set.bytes) : new TextEncoder().encode(set.body);
  const signed = bundle.verifySignature({ keySets: [keySet], expectedPublisher: new URL(archive).hostname });
  assert.equal(signed.status, "verified", `${at}: the export is signed by the archive's key set`);
  const { problems } = bundle.verify([]);
  assert.deepEqual(problems, [], `${at}: the export is a sound bundle`);
  const file = bundle.file("records/intent.ndjson");
  const intents = file ? new TextDecoder().decode(file).split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const ids = intents.map((x) => x.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))), `${at}: the intents are sorted by id`);
  const hostname = new URL(runtime.url(null)).hostname;
  const keys = intents.length ? await hostKeys(at) : [];
  const withBody = new Set();
  const named = new Set();
  for (const e of intents) {
    const shown = `${at}: intent ${e.id}`;
    checkIntentSig(e, keys, hostname, shown);
    for (const op of e.ops) {
      if (op.op !== "put") continue;
      named.add(op.record.key);
      if (op.body === undefined) continue;
      const bytes = bundle.file(`files/${op.body.sha256}`);
      assert.ok(bytes, `${shown}: the body of ${op.record.key} is in the bundle`);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), op.body.sha256, `${shown}: ${op.record.key}'s body has its attachment's SHA-256`);
      const record = JSON.parse(new TextDecoder().decode(bytes));
      assert.equal(contentHash(record), op.record.sha256, `${shown}: ${op.record.key}'s body's content hash is the op's`);
      withBody.add(op.record.key);
    }
  }
  if (want === true) return;
  const fillText = (t) => fill(t, app, vars);
  for (const w of want.intents ?? []) assert.ok(intents.some((x) => matches(x, w, fillText)), `${at}: no intent in the export has ${JSON.stringify(w)}`);
  for (const w of want.intentsAbsent ?? []) assert.ok(!intents.some((x) => matches(x, w, fillText)), `${at}: an intent in the export has ${JSON.stringify(w)}`);
  for (const k of want.bodies ?? []) assert.ok(withBody.has(fillText(k)), `${at}: the export holds no body of ${k}`);
  for (const k of want.bodiesAbsent ?? []) {
    assert.ok(named.has(fillText(k)), `${at}: the export names no put of ${k}`);
    assert.ok(!withBody.has(fillText(k)), `${at}: the export holds ${k}'s body`);
  }
}

// The access log's export (runtime profile access-log/1): its page's entries.
function checkEntries(res, e, app, vars, at) {
  const entries = JSON.parse(res.body).entries;
  assert.ok(Array.isArray(entries), `${at}: the body has a list of entries`);
  const fillText = (t) => fill(t, app, vars);
  const shown = (w) => JSON.stringify(w);
  for (const want of e.entries ?? []) {
    assert.ok(entries.some((x) => matches(x, want, fillText)), `${at}: no entry has ${shown(want)} (of ${entries.length})`);
  }
  for (const want of e.entriesAbsent ?? []) {
    const found = entries.find((x) => matches(x, want, fillText));
    assert.ok(!found, `${at}: an entry has ${shown(want)}: ${shown(found)}`);
  }
  for (const key of e.entriesHave ?? []) {
    const without = entries.find((x) => !(key in x));
    assert.ok(!without, `${at}: an entry has no ${key}: ${shown(without)}`);
  }
  if (e.entriesCount !== undefined) assert.equal(entries.length, e.entriesCount, `${at}: entries`);
}

// A time bound in seconds: a number, or { param, times, plus }, a parameter
// the runtime declared for a profile the case requires, times `times`
// (1 if absent), plus `plus` (0): { "param": "cpuMs", "times": 0.002,
// "plus": 1 } is twice cpuMs, in seconds, and one more.
function secondsOf(bound, vars) {
  if (typeof bound === "number") return bound;
  const value = vars[PARAMS]?.[bound.param];
  if (value === undefined) throw new Error(`no parameter "${bound.param}" in the profiles this case requires`);
  return value * (bound.times ?? 1) + (bound.plus ?? 0);
}

function check(res, e, app, vars, at, seconds) {
  // either: [expect, ...], passing when any one of them does (each checked
  // as a whole expect), as when a read may fail or give what was written.
  if (e.either) {
    const fails = [];
    for (const alt of e.either) {
      try { check(res, alt, app, vars, at, seconds); return; } catch (err) { fails.push(err.message); }
    }
    assert.fail(`${at}: none of ${e.either.length} outcomes held (status ${res.status}, ${JSON.stringify(res.body.slice(0, 200))}):\n${fails.join("\n")}`);
  }
  if (e.minSeconds !== undefined) {
    const min = secondsOf(e.minSeconds, vars);
    assert.ok(seconds >= min, `${at}: answered in ${seconds.toFixed(1)} s, sooner than ${min} s`);
  }
  if (e.maxSeconds !== undefined) {
    const max = secondsOf(e.maxSeconds, vars);
    assert.ok(seconds <= max, `${at}: answered in ${seconds.toFixed(1)} s, later than ${max} s`);
  }
  if (e.status !== undefined) assert.equal(res.status, e.status, `${at}: status`);
  if (e.statusAtLeast !== undefined) assert.ok(res.status >= e.statusAtLeast, `${at}: status ${res.status} is under ${e.statusAtLeast}`);
  for (const [name, want] of Object.entries(e.headers ?? {})) {
    assert.equal(res.headers[name.toLowerCase()], fill(want, app, vars), `${at}: header ${name}`);
  }
  for (const name of e.headersAbsent ?? []) {
    assert.equal(res.headers[name.toLowerCase()], undefined, `${at}: header ${name} should be absent`);
  }
  for (const [name, prefix] of Object.entries(e.headerStartsWith ?? {})) {
    assert.ok(String(res.headers[name.toLowerCase()] ?? "").startsWith(fill(prefix, app, vars)),
      `${at}: header ${name} is ${JSON.stringify(res.headers[name.toLowerCase()])}, should start ${JSON.stringify(fill(prefix, app, vars))}`);
  }
  if (e.bodyIncludes !== undefined) {
    const want = fill(e.bodyIncludes, app, vars);
    assert.ok(res.body.includes(want), `${at}: body should include ${JSON.stringify(want)}, was ${JSON.stringify(res.body.slice(0, 300))}`);
  }
  if (e.bodyExcludes !== undefined) {
    const not = fill(e.bodyExcludes, app, vars);
    assert.ok(!res.body.includes(not), `${at}: body should not include ${JSON.stringify(not)}`);
  }
  if (e.json) {
    const got = JSON.parse(res.body);
    const filled = (v) => typeof v === "string" ? fill(v, app, vars)
      : Array.isArray(v) ? v.map(filled)
      : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, filled(x)])) : v;
    for (const [k, v] of Object.entries(e.json)) assert.deepEqual(got[k], filled(v), `${at}: json ${k}`);
  }
  if (e.entries || e.entriesAbsent || e.entriesHave || e.entriesCount !== undefined) checkEntries(res, e, app, vars, at);
  if (e.records) checkRecords(res, e.records, app, vars, at);
  if (e.jsonAbsent) {
    const got = JSON.parse(res.body);
    for (const k of e.jsonAbsent) assert.ok(!(k in got), `${at}: json should have no ${k}, has ${JSON.stringify(got[k])}`);
  }
}

// A browser step: open a page of an app, signed in as a person, and read
// something from it once it has loaded.
async function runBrowserStep(step, n, vars) {
  const app = step.app ?? null;
  const at = `step ${n + 1} (browser ${app ?? "host"}${step.browser}${step.as ? ` as ${step.as}` : ""}): ${step.says ?? ""}`;
  const context = await (await browserFor()).newContext();
  let listener;
  try {
    const page = await context.newPage();
    // Signed in as a person does it: at the host, then through the
    // runtime's own exchange when the page opens the app.
    if (step.as) {
      const person = PEOPLE[step.as];
      if (!person) throw new Error(`no person "${step.as}"`);
      await page.goto(await runtime.browserSignIn(person));
    }
    // listen: a program on this computer listening on that port, as a CLI
    // waits for its sign-in (cli-sign-in/1). It answers every request with
    // an empty page, so a step can read where the browser was led.
    if (step.listen !== undefined) {
      listener = http.createServer((_, res) => res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>listening</title>"));
      await new Promise((ok, fail) => listener.once("error", fail).listen(step.listen, "127.0.0.1", ok));
    }
    let response = await page.goto(runtime.url(app) + fill(step.browser, app, vars));
    // click: press an element, as a person would, and read the page it leads
    // to (a form's answer) instead of the one opened. A browser that refuses
    // to go there (a page's policy, say) leaves the step failing here.
    if (step.click !== undefined) {
      try {
        [response] = await Promise.all([page.waitForNavigation({ timeout: 10000 }), page.click(step.click)]);
      } catch (err) {
        assert.fail(`${at}: pressing ${step.click} led nowhere (${err.message.split("\n")[0]}); the page is still ${page.url()}`);
      }
    }
    await page.waitForTimeout(step.waitMs ?? 300);
    const e = step.expect ?? {};
    if (e.status !== undefined) assert.equal(response?.status(), e.status, `${at}: status`);
    if (e.evaluate !== undefined) {
      assert.deepEqual(await page.evaluate(e.evaluate), e.equals, `${at}: ${e.evaluate}`);
    }
  } finally {
    await context.close();
    listener?.close();
  }
}

async function runStep(step, n, vars, running) {
  if (step.browser !== undefined) return runBrowserStep(step, n, vars);
  // await: the step that went on in the background under this name is
  // answered, and its expectations hold.
  if (step.await !== undefined) {
    if (!running.has(step.await)) throw new Error(`step ${n + 1}: nothing running as "${step.await}"`);
    const p = running.get(step.await);
    running.delete(step.await);
    return p;
  }
  // background: send it and go on to the next step without its answer, for
  // what another request does while this one waits.
  if (step.background !== undefined) {
    const p = runStep({ ...step, background: undefined }, n, vars, running);
    p.catch(() => {}); // reported where it's awaited
    running.set(step.background, p);
    return;
  }
  if (step.delayMs) await new Promise((r) => setTimeout(r, step.delayMs));
  // delaySeconds: a wait that may be a declared parameter ("{param:lossSeconds}").
  if (step.delaySeconds !== undefined) {
    const s = Number(fill(String(step.delaySeconds), null, vars));
    if (!(s >= 0)) throw new Error(`step ${n + 1}: delaySeconds ${JSON.stringify(step.delaySeconds)} isn't a number of seconds`);
    await new Promise((r) => setTimeout(r, s * 1000));
  }
  if (step.action) {
    const action = ACTIONS[step.action];
    if (!action) throw new Error(`step ${n + 1}: no action "${step.action}"`);
    try {
      return await action.run(step, `step ${n + 1} (${step.action}): ${step.says ?? ""}`, vars);
    } catch (e) {
      // mayFail on an action: one the runtime may refuse to come back from
      // (a tampered copy); the steps after it say what must hold.
      if (step.mayFail) return;
      throw e;
    }
  }
  const app = step.app ?? null;
  const headers = {};
  for (const [k, v] of Object.entries(step.headers ?? {})) headers[k.toLowerCase()] = fill(v, app, vars);
  // {challenge:<key>}: the PKCE challenge of that native app key's verifier.
  for (const m of JSON.stringify(step).matchAll(/\{challenge:([a-z][a-z0-9-]*)\}/g)) {
    const key = await nativeKeyMade(vars, m[1]);
    (vars[CHALLENGES] ??= {})[m[1]] = await pkceChallenge(key.verifier);
  }
  if (step.as) {
    try {
      // priorSession: the session they had there before signing out everywhere.
      headers.cookie = step.priorSession ? priorCookieFor(step.as, step.sessionAt ?? app) : await cookieFor(step.as, step.sessionAt ?? app);
    } catch (e) {
      // mayFail: signing in at an app the runtime couldn't bring back is no
      // answer either.
      if (step.mayFail) return;
      throw e;
    }
  }
  // enroll: the body is an enrollment the runner builds (native-apps/1).
  const enrolling = step.enroll !== undefined ? await enrollBody(step.enroll, app, vars) : null;
  if (enrolling) headers["content-type"] ??= "application/json";
  // replay: the named native app's last signed request, sent again as it was.
  const replay = step.replay !== undefined ? nativeKey(vars, step.replay).last : null;
  if (step.replay !== undefined && !replay) throw new Error(`native app key "${step.replay}" has signed nothing to replay`);
  if (replay) Object.assign(headers, replay.headers);
  const path = enrolling?.path ?? (replay ? new URL(replay.url).pathname + new URL(replay.url).search : step.path);
  const method = replay?.method ?? (enrolling ? "POST" : step.method ?? "GET");
  // release: the body is a release the runner packs, not text.
  const body = replay ? replay.body : enrolling ? enrolling.body : step.release !== undefined ? await releaseOf(step.release, vars)
    : step.body === undefined ? undefined : fill(step.body, app, vars);
  if (step.release !== undefined && !headers["content-type"]) headers["content-type"] = "application/zip";
  if (body !== undefined && !headers["content-type"]) headers["content-type"] = "text/plain";
  const at = `step ${n + 1} (${method} ${app ?? "host"}${path}${step.as ? ` as ${step.as}` : ""}${step.native ? " signed" : ""}): ${step.says ?? ""}`;
  const url = runtime.url(app) + fill(path, app, vars);
  // native: signed as a native app (native-apps/1), once, so a retry resends it.
  if (step.native !== undefined) Object.assign(headers, await signNative(step, url, method, body, vars));

  // retrySeconds: try again until the expectations hold, for what a runtime
  // does in the background (a scheduled run).
  const until = Date.now() + (step.retrySeconds ?? 0) * 1000;
  for (;;) {
    const started = Date.now();
    let res;
    try {
      res = await runtime.request(url, { method, headers, body });
    } catch (e) {
      // mayFail: a request a crash may cut off; no answer is no failure.
      if (step.mayFail) return;
      throw e;
    }
    vars[ANSWERS]?.push({
      name: `${method} ${app ?? "host"}${path}`,
      bytes: Buffer.from(`${res.status}\n${JSON.stringify(res.headers)}\n${res.body}`, "utf8"),
    });
    try {
      check(res, step.expect ?? {}, app, vars, at, (Date.now() - started) / 1000);
      if (step.expect?.recordsVerified) await verifyRecords(res, at);
      if (step.expect?.signedRecord) await verifySignedRecord(res, step.expect.signedRecord, at);
      if (step.expect?.journal) await verifyJournal(res, step.expect.journal === true ? {} : step.expect.journal, app, vars, at);
      if (step.expect?.filed) await verifyFiled(res, at);
      if (step.expect?.bundle) await verifyBundle(res, step.expect.bundle, app, vars, at);
      if (step.saveBodyAs) vars[step.saveBodyAs] = res.body;
      // saveJson: { "<name>": "<key>" }, that key's value as text: a
      // top-level key, or a path of keys and list indexes joined by dots
      // ("entries.0.log.seq"), a negative index counting from the end.
      for (const [name, key] of Object.entries(step.saveJson ?? {})) vars[name] = String(jsonAt(JSON.parse(res.body), key));
      // saveQuery: { "<name>": "<parameter>" }, from the Location a redirect gave.
      for (const [name, param] of Object.entries(step.saveQuery ?? {})) {
        const value = new URL(res.headers.location ?? "", "http://x.invalid").searchParams.get(param);
        assert.ok(value !== null, `${at}: the redirect has no ${param}`);
        vars[name] = value;
      }
      // An enrollment the runtime took: the key is enrolled, as this id.
      if (enrolling && res.status === 201) enrolling.key.id = JSON.parse(res.body).id;
      // saveForm: { "<name>": "<path>" }, the fields of the page's form that posts there.
      for (const [name, path] of Object.entries(step.saveForm ?? {})) {
        const form = formOf(res.body, fill(path, app, vars), runtime.url(app));
        assert.ok(form !== null, `${at}: the page has no form that posts to ${fill(path, app, vars)}`);
        vars[name] = form;
      }
      return;
    } catch (e) {
      if (Date.now() >= until) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

// What the adapter claims, checked against what the profiles define: a claim
// of a profile that isn't one, or without its parameters, fails the run.
test("the runtime's profiles", () => {
  for (const [name, params] of Object.entries(claimed())) {
    const profile = PROFILES.get(name);
    assert.ok(profile, `the adapter claims ${name}, which docs/runtime-profiles.md doesn't define (it defines ${[...PROFILES.keys()].join(", ")})`);
    assert.equal(typeof params, "object", `${name}: its parameters are an object`);
    for (const p of profile.params) {
      const min = profile.min[p];
      assert.ok(Number.isInteger(params[p]) && params[p] >= min, `${name} declares ${p} as a whole number from ${min}, not ${JSON.stringify(params[p])}`);
    }
    const extra = Object.keys(params).filter((p) => !profile.params.includes(p));
    assert.deepEqual(extra, [], `${name} has no parameter ${extra.join(", ")}`);
    for (const other of profile.with) assert.ok(claimed()[other], `${name} is claimed only with ${other}, which the adapter doesn't claim`);
  }
});

// A known gap names a case and says why: a gap in nothing, or unexplained,
// fails the run.
test("the adapter's known gaps name cases, each with its reason", () => {
  for (const [id, why] of Object.entries(knownGaps())) {
    assert.ok(cases.some((c) => c.id === id), `knownGaps names "${id}", which is no case`);
    assert.ok(typeof why === "string" && why.trim(), `knownGaps gives no reason for ${id}`);
  }
});

// One line a profile, so the report says what the runtime claims.
for (const [name, profile] of PROFILES) {
  test(`profile ${name}`, (t) => {
    const params = claimed()[name];
    if (!params) return t.skip("not claimed");
    t.diagnostic(`claimed${profile.params.length ? ` with ${profile.params.map((p) => `${p} = ${params[p]}`).join(", ")}` : ""}`);
  });
}

for (const c of cases) {
  test(`${c.id}: ${c.title}`, { timeout: 60_000 }, async (t) => {
    assert.equal(c.file, `${c.id}.json`, "a case's file is named for its id");
    // A case of a profile the runtime doesn't claim is reported as not
    // claimed; of one it claims, it has to run, so what it needs and the
    // adapter lacks is a failure, not a skip.
    const requires = c.requires ?? [];
    const unclaimed = requires.filter((r) => !claimed()[r]);
    if (unclaimed.length) return t.skip(`not claimed: ${unclaimed.join(", ")}`);
    // A case for a runtime without a profile (`unless`): what it must do
    // instead, such as refuse an app that needs the profile. Where the
    // profile is claimed, it doesn't apply.
    const claimedAnyway = (c.unless ?? []).filter((r) => claimed()[r]);
    if (claimedAnyway.length) return t.skip(`claimed: ${claimedAnyway.join(", ")}, and the case is for a runtime without it`);
    const lacks = (why) => (requires.length ? assert.fail(`${why}, and the case is of ${requires.join(", ")}, which the runtime claims`) : t.skip(why));
    // A case whose actions the adapter can't do is skipped, saying which:
    // reported, not passed.
    const needs = [...new Set(c.steps.filter((s) => s.action).map((s) => ACTIONS[s.action]?.method))].filter(Boolean);
    const absent = needs.filter((m) => typeof runtime[m] !== "function");
    if (absent.length) return lacks(`the adapter has no ${absent.join(", ")}`);
    if (c.steps.some((s) => s.browser !== undefined)) {
      if (!playwright) return lacks("needs a browser, and Playwright isn't installed");
      if (typeof runtime.browserSignIn !== "function") return lacks("the adapter has no browserSignIn");
    }
    // A case that tampers with the off-node copy may leave the runtime unable
    // to come back (which is what it should do): afterwards, pass or fail,
    // the adapter's recover() gives the next case a fresh runtime.
    const tampers = c.steps.some((s) => s.action === "tamperOffNode");
    if (tampers && typeof runtime.recover !== "function") return lacks("the adapter has no recover");
    const vars = { [PARAMS]: Object.assign({}, ...requires.map((r) => claimed()[r])), [ANSWERS]: [] };
    const running = new Map();
    // A known gap (the adapter's knownGaps): the case still runs. Failing, it
    // is reported as a todo with the adapter's reason, neither passed nor
    // failed; passing, it fails, since the gap is closed and still declared.
    const gap = knownGaps()[c.id];
    try {
      try {
        for (const [n, step] of c.steps.entries()) await runStep(step, n, vars, running);
        assert.equal(running.size, 0, `steps in the background never awaited: ${[...running.keys()].join(", ")}`);
      } catch (e) {
        if (gap === undefined) throw e;
        t.diagnostic(`known gap: ${gap}`);
        t.diagnostic(String(e?.message ?? e).split("\n")[0].slice(0, 300));
        t.todo(`known gap: ${gap}`);
        throw e;
      }
      if (gap !== undefined) assert.fail(`the adapter declares ${c.id} a known gap (${gap}), and the case passes: take it out of knownGaps`);
    } finally {
      // A case's prior sessions are its own.
      priorSessions.clear();
      if (tampers) {
        await runtime.recover();
        sessions.clear();
      }
    }
  });
}

for (const g of notYetCases()) test(`not yet a case: ${g}`, { todo: "no conformance case checks this yet" }, () => {});
// A claimed profile's guarantees checked by review, not by a case, are
// reported as such: declared by the runtime, never passed.
for (const [name, profile] of PROFILES) {
  for (const g of profile.guarantees.filter((g) => g.cell.startsWith("*by review"))) {
    test(`by review: ${name}: ${g.text.replace(/`/g, "")}`, (t) => {
      t.skip(claimed()[name] ? "the runtime declares it; no case checks it from outside" : "not claimed");
    });
  }
}
// A claimed profile's guarantees with no case yet are reported the same way.
for (const [name, profile] of PROFILES) {
  for (const g of profile.guarantees.filter((g) => g.cell === "*not yet a case*")) {
    test(`not yet a case: ${name}: ${g.text.replace(/`/g, "")}`, (t) => {
      if (!claimed()[name]) return t.skip("not claimed");
      t.todo("no conformance case checks this yet");
    });
  }
}
