// legible-app login: sign in as yourself, so the admin API (and the access log)
// knows who is calling. The host asks in the browser first, then hands
// the CLI a one-time code, which the CLI trades with its PKCE verifier for a
// token (platform/src/auth.js, /auth/cli). The token never travels in a URL
// and is never printed: it lives in a 0600 file per host, and is only
// ever sent over https (or to localhost).
//
//   listener: open <url>/auth/cli?state&port&challenge; the browser comes back
//             to http://127.0.0.1:<port>/callback?state&code, once.
//   --paste:  print <url>/auth/cli?state&paste=1&challenge; the page shows the
//             code, which the person pastes here.
import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const LISTEN_MS = 5 * 60 * 1000;

const tokenFile = (url) => {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "legible-app", `${new URL(url).host}.json`);
};

// Whether a token may travel to this URL: over https, or to this computer
// (localhost, *.localhost as legible-app dev uses, 127.0.0.1, ::1). A token is
// saved per host, not per scheme, so without this a mistyped http:// would
// send the 12-hour admin token in clear text.
export function safeForToken(url) {
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  return u.protocol === "https:" || (u.protocol === "http:" &&
    (host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]"));
}

// The saved login for the URL's host: { token }, { expired: true }, or null
// when there is none. A URL a token mustn't travel to gets { insecure: true }
// when there is one, and null when there isn't.
export function savedLogin(url) {
  let saved;
  try {
    saved = JSON.parse(readFileSync(tokenFile(url), "utf8"));
  } catch {
    return null;
  }
  const { token, exp } = saved ?? {};
  if (typeof token !== "string" || typeof exp !== "number") return null;
  if (!safeForToken(url)) return { insecure: true };
  return exp > Date.now() / 1000 ? { token } : { expired: true };
}

// The saved, unexpired token for the URL's host, if it may be sent there; or null.
export function tokenFor(url) {
  return savedLogin(url)?.token ?? null;
}

// Forget the saved token for the URL's host. True when there was one.
export function logout(url) {
  try {
    rmSync(tokenFile(url));
    return true;
  } catch (e) {
    if (e.code === "ENOENT") return false;
    throw e;
  }
}

function save(url, value) {
  if (!safeForToken(url)) throw new Error(`refusing to save a login for ${url}: use https://`);
  const file = tokenFile(url);
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  // Written beside it with 0600 from the start, then moved into place, so the
  // token is never readable by anyone else, even briefly.
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

// $BROWSER if set, else the platform's opener. The URL is printed as well, in
// case nothing opens; it holds no secret (state and challenge only).
function defaultOpen(url) {
  console.error(`Opening ${url}\nIf no browser opens, visit that address and authorize the CLI there.`);
  const [cmd, ...args] = process.env.BROWSER ? [process.env.BROWSER]
    : process.platform === "darwin" ? ["open"]
    : process.platform === "win32" ? ["cmd", "/c", "start", ""]
    : ["xdg-open"];
  try {
    const child = spawn(cmd, [...args, url], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // Printed above.
  }
}

async function defaultReadCode(url) {
  console.error(`Open this address in a browser where you are signed in to the host, and authorize the CLI:\n\n  ${url}\n`);
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await new Promise((resolve, reject) => {
      rl.question("Code: ", resolve);
      rl.on("close", () => reject(new Error("no code given")));
    });
  } finally {
    rl.close();
  }
}

// Only a state of the shape we make is compared, as bytes of equal length:
// timingSafeEqual throws on unequal lengths, and a state with multibyte
// characters can match ours in characters but not in bytes.
const STATE = /^[A-Za-z0-9_-]{16,64}$/;
const sameState = (got, want) => {
  if (typeof got !== "string" || !STATE.test(got)) return false;
  const a = Buffer.from(got), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
};

const page = (title, text) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1><p>${text}</p>`;

// Sign in to the host at `url`. Resolves to { user, exp } once the token
// is saved. `open` and `readCode` stand in for the browser and the terminal
// in tests; `timeout` bounds the wait for the browser.
export async function login(url, { paste = false, open = defaultOpen, readCode = defaultReadCode, timeout = LISTEN_MS } = {}) {
  if (!safeForToken(url)) {
    throw new Error(`legible-app login: ${url} isn't https: the token would travel in clear text (only localhost may use http)`);
  }
  const base = url.replace(/\/$/, "");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(24).toString("base64url");

  // No cookie and no Origin: the host refuses this exchange from a browser.
  const trade = async (code) => {
    const res = await fetch(`${base}/auth/cli/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: code.trim(), verifier }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${res.status} ${text}`);
    const { token, exp, user } = JSON.parse(text);
    if (typeof token !== "string" || !token.startsWith("cli.") || typeof exp !== "number" || !user) {
      throw new Error("the host's answer is not a CLI token");
    }
    save(base, { token, user, exp });
    return { user, exp };
  };

  if (paste) {
    const q = new URLSearchParams({ state, paste: "1", challenge });
    return trade(String(await readCode(`${base}/auth/cli?${q}`)));
  }

  const server = createServer();
  const port = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  const result = waitForCallback(server, state, timeout, trade);
  result.catch(() => {}); // handled by our caller; this only keeps an early timeout from going unhandled
  try {
    await open(`${base}/auth/cli?${new URLSearchParams({ state, port: String(port), challenge })}`);
  } catch (e) {
    result.cancel();
    throw e;
  }
  return result;
}

// Wait on `server` for one /callback carrying our state, hand its code to
// `trade`, and tell the browser how that went. Anything else is refused and
// the wait goes on. The server closes after that callback, or after `timeout`.
function waitForCallback(server, state, timeout, trade) {
  let cancel;
  const result = new Promise((resolve, reject) => {
    let done = false;
    const close = (all) => { server.close(); if (all) server.closeAllConnections(); else server.closeIdleConnections(); };
    const stop = (why) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      close(true);
      reject(new Error(why));
    };
    const timer = setTimeout(() => stop("legible-app login timed out waiting for the browser"), timeout);
    cancel = () => stop("legible-app login cancelled");
    // Anyone who can reach the port can send anything: no request may throw
    // out of here, or the login (and the process) would die with it.
    server.on("request", (req, res) => {
      const reply = (status, title, text) => {
        if (res.headersSent) return;
        res.writeHead(status, {
          "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", connection: "close",
        });
        res.end(page(title, text));
      };
      try {
        handle(req, reply);
      } catch {
        reply(400, "Not this sign-in", "");
      }
    });
    const handle = (req, reply) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (done || req.method !== "GET" || u.pathname !== "/callback") return reply(404, "Not found", "");
      const code = u.searchParams.get("code");
      if (!sameState(u.searchParams.get("state"), state) || !code) {
        return reply(400, "Not this sign-in", "This isn't the sign-in the legible-app CLI is waiting for.");
      }
      done = true;
      finish(code, reply).catch(() => {});
    };
    const finish = async (code, reply) => {
      clearTimeout(timer);
      try {
        const got = await trade(code);
        reply(200, "Signed in", "The legible-app CLI is signed in. You can close this tab.");
        resolve(got);
      } catch (e) {
        reply(400, "Sign-in failed", "The legible-app CLI could not finish signing in. Close this tab and try again.");
        reject(e);
      } finally {
        close();
      }
    };
  });
  result.cancel = cancel;
  return result;
}
