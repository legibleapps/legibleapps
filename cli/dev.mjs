// legible-app dev: a local host with one or more apps in it.
//
//   legible-app dev apps/policies --fixture small
//
// The host is at http://localhost:9876 and each app at http://<id>.localhost:9876,
// which browsers resolve to this machine.
//
// Starts the signer (throwaway key), the egress proxy beside it and celld
// (empty state, dev sign-in), builds and deploys each app, loads the
// fixture's records as the people in it, prints a sign-in link per person,
// and redeploys an app when its files change. Everything the services print goes to .legible-app-dev/log.jsonl.
//
// Dev deploys and fixture records go through /api/dev/*, which exists only
// when the platform runs with DEV_LOGIN=1.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { buildApp, printWarnings, SDK_DIR } from "./build.mjs";
import { deployBundle } from "./deploy.mjs";
import { Bundle } from "@legiblerecords/legible";
import { runtimeDir } from "./runtime.mjs";

const URL_BASE = "http://127.0.0.1:9876"; // where celld listens; the CLI talks to it here
const SITE = "http://localhost:9876"; // PUBLIC_URL in platform/wrangler.jsonc: what people open
const appUrl = (id) => `http://${id}.localhost:9876/`; // each app has a hostname of its own
const SIGNER_URL = "http://127.0.0.1:8788";
const EGRESS_PORT = 8789; // EGRESS_URL in platform/wrangler.jsonc
const EGRESS_URL = `http://127.0.0.1:${EGRESS_PORT}`;
const TOKEN = "dev-token";

// fixtures/<name>/people.json:   [{ sub, name, email, tier }]
// fixtures/<name>/records.jsonl: { type, as: <sub>, fields, key? } per line, emitted in order:
// the type's identifier, and its own fields (contract § Records). A record may
// fix its key, so that a later one replaces it or points at it.
export function loadFixture(appDir, name) {
  const dir = join(appDir, "fixtures", name);
  const peopleFile = join(dir, "people.json");
  if (!existsSync(peopleFile)) throw new Error(`no fixture "${name}" in ${appDir} (looked for ${peopleFile})`);

  const people = JSON.parse(readFileSync(peopleFile, "utf8"));
  const bySub = new Map();
  people.forEach((p, i) => {
    if (!p?.sub) throw new Error(`people.json: person ${i + 1} needs a sub`);
    if (!["staff", "signer"].includes(p.tier)) throw new Error(`people.json: ${p.sub}: tier must be staff or signer`);
    if (bySub.has(p.sub)) throw new Error(`people.json: ${p.sub} appears twice`);
    bySub.set(p.sub, p);
  });

  const records = [];
  const recordsFile = join(dir, "records.jsonl");
  const lines = existsSync(recordsFile) ? readFileSync(recordsFile, "utf8").split("\n") : [];
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const at = `records.jsonl line ${i + 1}`;
    let r;
    try { r = JSON.parse(line); } catch { throw new Error(`${at}: not JSON`); }
    if (typeof r.type !== "string" || !r.type) throw new Error(`${at}: needs a type`);
    if (!bySub.has(r.as)) throw new Error(`${at}: no person "${r.as}" in people.json`);
    if (r.fields === null || typeof r.fields !== "object" || Array.isArray(r.fields)) throw new Error(`${at}: fields must be an object`);
    if (r.key !== undefined && (typeof r.key !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(r.key))) {
      throw new Error(`${at}: key must be lowercase letters, digits and single hyphens`);
    }
    records.push({ ...(r.key ? { key: r.key } : {}), type: r.type, as: bySub.get(r.as), fields: r.fields });
  });
  return { people, records };
}

export function signInLink(base, person, appId) {
  const q = new URLSearchParams({
    tier: person.tier, sub: person.sub, name: person.name ?? person.sub,
    email: person.email ?? `${person.sub}@example.test`, return_to: `/apps/${appId}/`,
  });
  return `${base}/auth/dev?${q}`;
}

// A string that changes when any file under the paths does. Dependencies,
// fixtures, hidden folders and the folders in `skip` are left out.
const NEVER = new Set(["node_modules", "fixtures"]);
const DEV_SIGNER = { sub: "dev-signer", name: "Dev signer", email: "dev-signer@example.test", tier: "signer" };

// A Legible Records bundle's records, as loads for the dev host: each goes to
// the first app whose manifest's records.emit lists its type, as the person
// whose email is in its actor, author or person_match, else the first signer,
// else a dev signer. Records are read from records/**/*.json, and the lines of
// any .ndjson record set. The host strips the fields it writes (restore).
// A record of a type no app here emits is skipped: { loads, skipped }, where
// skipped counts them by type.
export function recordsFromBundle(zipBytes, apps, people) {
  const found = [];
  const b = Bundle.open(zipBytes);
  try {
    const dec = new TextDecoder();
    for (const path of b.paths()) {
      if (!path.startsWith("records/")) continue;
      if (path.endsWith(".json")) found.push(JSON.parse(dec.decode(b.file(path))));
      else if (path.endsWith(".ndjson")) {
        for (const line of dec.decode(b.file(path)).split("\n")) if (line.trim()) found.push(JSON.parse(line));
      }
    }
  } finally {
    b.free();
  }
  const byEmail = new Map(people.map((p) => [String(p.email ?? "").toLowerCase(), p]));
  const fallback = people.find((p) => p.tier === "signer") ?? DEV_SIGNER;
  const personOf = (r) => {
    for (const k of ["actor", "author", "person_match"]) {
      for (const e of r[k]?.emails ?? (r[k]?.email ? [r[k].email] : [])) {
        const p = byEmail.get(String(e).toLowerCase());
        if (p) return p;
      }
    }
    return fallback;
  };
  const loads = [];
  const skipped = new Map();
  for (const r of found) {
    const app = apps.find((a) => (a.manifest?.records?.emit ?? []).some((e) => e.type === r.$type));
    if (!app) skipped.set(r.$type, (skipped.get(r.$type) ?? 0) + 1);
    else loads.push({ app: app.id, as: personOf(r), type: r.$type, key: r.id, fields: r, restore: true });
  }
  return { loads, skipped };
}

// The line `dev --records` prints for what it skipped, or null.
export function skippedLine(skipped) {
  const n = [...skipped.values()].reduce((a, b) => a + b, 0);
  return n ? `skipped ${n} record${n === 1 ? "" : "s"} of types no app here emits: ${[...skipped.keys()].sort().join(", ")}` : null;
}

function stampOf(paths, skip = []) {
  const out = [];
  const visit = (p, name) => {
    if (skip.includes(p) || NEVER.has(name) || (name.startsWith(".") && name !== ".")) return;
    let st;
    try { st = statSync(p); } catch { return; }
    if (st.isDirectory()) for (const child of readdirSync(p).sort()) visit(join(p, child), child);
    else out.push(`${p}:${st.mtimeMs}:${st.size}`);
  };
  for (const p of paths) visit(p, "");
  return out.join("\n");
}

async function api(path, body) {
  const res = await fetch(`${URL_BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path}: ${res.status} ${text}`);
  return JSON.parse(text);
}

async function up(url, tries = 120) {
  for (let i = 0; i < tries; i++) {
    try { if ((await fetch(url)).ok) return true; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

export async function dev(appDirs, { fixture, records } = {}) {
  if (!appDirs.length) throw new Error("usage: legible-app dev <appDir>... [--fixture NAME] [--records FILE]");
  const bundleBytes = records ? new Uint8Array(readFileSync(records)) : null;
  const apps = appDirs.map((d) => ({ dir: resolve(d) }));
  // Read fixtures before starting anything, so a mistake in one costs nothing.
  for (const a of apps) a.fixture = fixture ? loadFixture(a.dir, fixture) : null;

  const logDir = join(process.cwd(), ".legible-app-dev");
  mkdirSync(logDir, { recursive: true });
  const logFile = join(logDir, "log.jsonl");
  writeFileSync(logFile, "");
  const log = (source, line) => appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), source, line }) + "\n");
  const say = (line) => { console.log(line); log("dev", line); };

  // A bundle's records, sorted out before anything starts: which app loads
  // each, and what no app here emits (skipped, and said so).
  let bundle = null;
  if (bundleBytes) {
    const manifests = apps.map((a) => JSON.parse(readFileSync(join(a.dir, "legible-app.json"), "utf8")));
    bundle = recordsFromBundle(bundleBytes, manifests.map((m) => ({ id: m.id, manifest: m })), apps.flatMap((a) => a.fixture?.people ?? []));
    const line = skippedLine(bundle.skipped);
    if (line) say(line);
  }

  // The platform runs from its build (scripts/build-platform.mjs) and reads
  // its variables from .dev.vars beside it.
  const ROOT = runtimeDir();
  const { buildPlatform } = await import(pathToFileURL(join(ROOT, "scripts/build-platform.mjs")).href);
  const { dir: platformDir } = await buildPlatform();
  const vars = join(platformDir, ".dev.vars");
  const hash = createHash("sha256").update(TOKEN).digest("hex");
  const osv = process.env.OUTPOST_DEV_OSV_URL;
  const wanted = `DEPLOY_TOKEN_SHA256=${hash}\nDEV_LOGIN=1\n${osv ? `OSV_URL=${osv}\n` : ""}`;
  if (existsSync(vars) && readFileSync(vars, "utf8") !== wanted) {
    throw new Error(`${vars} exists and isn't the one legible-app dev writes. Remove it and run again.`);
  }
  writeFileSync(vars, wanted);

  const keys = mkdtempSync(join(tmpdir(), "legible-app-dev-keys-"));
  const children = [];
  let stopping = false;
  const stop = (code) => {
    if (stopping) return;
    stopping = true;
    // Each service runs in its own process group: celld starts a child of its own.
    for (const c of children) { try { process.kill(-c.pid, "SIGTERM"); } catch { /* already gone */ } }
    rmSync(keys, { recursive: true, force: true });
    process.exit(code);
  };
  const run = (source, cmd, argv, opts) => {
    const child = spawn(cmd, argv, { stdio: ["ignore", "pipe", "pipe"], detached: true, ...opts });
    children.push(child);
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", (line) => log(source, line));
    }
    child.on("error", (e) => { console.error(`${source}: ${e.message}`); stop(1); });
    child.on("exit", (code) => {
      if (!stopping && !child.crashed) { console.error(`${source} stopped (exit ${code}). See ${logFile}`); stop(1); }
    });
    return child;
  };
  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));

  // SIGUSR2 crashes the runtime, for the durability/1 conformance cases
  // (docs/runtime-profiles.md): celld is killed outright, as power loss or
  // the kernel's OOM killer would, and started again on the state it had
  // stored, not a clean one. The signer and the egress proxy keep running.
  // Prints "ready again after a crash" once it answers.
  //
  // With .legible-app-dev/lose-node present, it loses the node instead
  // (node-loss/1): after the kill, everything celld kept on the node (each
  // Durable Object's database and log, .celld/dev/runtime) is deleted, and
  // only its bucket (.celld/dev/objects.sqlite3) is kept, which celld
  // restores from. The signer's keys stand for the ones an operator keeps to
  // rebuild. Prints "ready again after losing the node".
  let celld = null;
  let crashing = false;
  const startCelld = (clean) => {
    celld = run("celld", "celld", ["dev", ".", ...(clean ? ["--clean"] : []), "--logs"], { cwd: platformDir });
  };
  process.on("SIGUSR2", async () => {
    if (crashing || !celld) return;
    crashing = true;
    const old = celld;
    old.crashed = true;
    const gone = new Promise((resolve) => (old.exitCode !== null ? resolve() : old.once("exit", resolve)));
    try { process.kill(-old.pid, "SIGKILL"); } catch { /* already gone */ }
    await gone;
    const loseFlag = join(logDir, "lose-node");
    const losing = existsSync(loseFlag);
    if (losing) {
      rmSync(loseFlag, { force: true });
      rmSync(join(platformDir, ".celld", "dev", "runtime"), { recursive: true, force: true });
      say("celld killed and its node state deleted (a lost node); its bucket kept");
    } else {
      say("celld killed (a crash)");
    }
    startCelld(false);
    if (!(await up(`${URL_BASE}/healthz`))) {
      console.error(`celld did not come back after a crash. See ${logFile}`);
      stop(1);
    }
    crashing = false;
    say(losing ? "ready again after losing the node" : "ready again after a crash");
  });

  try {
    await serve();
  } catch (e) {
    // Never leave the services running behind an error.
    console.error(String(e?.message ?? e));
    stop(1);
  }

  async function serve() {

    // The egress proxy opens egress/* through the signer's Unix socket, as on
    // a node. EGRESS_TEST_UPSTREAM, if set, sends its vendor calls to a mock.
    const egressSocket = join(logDir, "egress.sock");
    run("signer", process.execPath, [join(ROOT, "signer/server.mjs")], {
      env: { ...process.env, SIGNER_KEY_DIR: keys, SIGNER_EGRESS_SOCKET: egressSocket },
    });
    const egressEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("EGRESS_") && !k.startsWith("SIGNER_")));
    run("egress", process.execPath, [join(ROOT, "egress/server.mjs")], {
      env: {
        ...egressEnv, EGRESS_PORT: String(EGRESS_PORT), SIGNER_EGRESS_SOCKET: egressSocket,
        ...(process.env.EGRESS_TEST_UPSTREAM ? { EGRESS_TEST_UPSTREAM: process.env.EGRESS_TEST_UPSTREAM } : {}),
      },
    });
    startCelld(true);
    if (!(await up(`${SIGNER_URL}/public-key`)) || !(await up(`${EGRESS_URL}/healthz`)) || !(await up(`${URL_BASE}/healthz`))) {
      console.error(`the host did not start. See ${logFile}`);
      stop(1);
    }

    const deploy = async (a) => {
      const built = await buildApp(a.dir);
      a.id = built.manifest.id;
      const r = await deployBundle(URL_BASE, TOKEN, built.dir, "/api/dev/apps");
      say(`deployed ${r.id} (${r.bundleHash.slice(0, 12)})${r.files ? `, ${r.files} files` : ""}`);
      printWarnings(built.warnings, r.warnings);
    };

    for (const a of apps) {
      await deploy(a);
      for (const r of a.fixture?.records ?? []) await api("/api/dev/records", { app: a.id, ...r });
      if (a.fixture) say(`loaded fixture "${fixture}": ${a.fixture.people.length} people, ${a.fixture.records.length} records`);
    }

    if (bundle) {
      for (const l of bundle.loads) await api("/api/dev/records", l);
      say(`loaded ${bundle.loads.length} records from ${records}`);
    }

    say("");
    for (const a of apps) {
      if (!a.fixture) {
        say(`${a.id}: ${appUrl(a.id)}   (sign in at ${SITE}/auth/login)`);
        continue;
      }
      say(`${a.id}: sign in as`);
      for (const p of a.fixture.people) say(`  ${(p.name ?? p.sub).padEnd(16)} ${p.tier.padEnd(7)} ${signInLink(SITE, p, a.id)}`);
    }
    say("");
    say(`log: ${logFile}`);
    say("ready");

    // Redeploy an app when anything in its folder or the helpers changes.
    // Polled, not fs.watch: editors that save by renaming a new file into
    // place leave a recursive watcher on Linux watching the old one.
    for (const a of apps) {
      // Not what a build writes: the bundle, and the files a build step makes.
      const manifest = JSON.parse(readFileSync(join(a.dir, "legible-app.json"), "utf8"));
      const made = [".legible-app", ...(manifest.assets?.build ? [manifest.assets.dir] : [])].map((d) => join(a.dir, d));
      const paths = [a.dir, SDK_DIR];
      const stamp = () => stampOf(paths, made);
      let seen = stamp();
      let busy = false;
      setInterval(async () => {
        const now = stamp();
        if (busy || now === seen) return;
        busy = true;
        seen = now;
        try { await deploy(a); } catch (e) {
          say(`${basename(a.dir)}: not deployed: ${String(e.message ?? e).split("\n")[0]}`);
        }
        busy = false;
      }, 300);
    }
    await new Promise(() => {}); // until interrupted
  }
}
