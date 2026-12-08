#!/usr/bin/env node
// legible-app: build, release and deploy apps, export and verify records.
//
// Whoever runs a host can add commands of their own (sealing credentials,
// reading its logs) through run(argv, commands).
//
//   legible-app build  <appDir>
//   legible-app deploy <appDir>        --url URL --token TOKEN
//   legible-app dev    <appDir>...     [--fixture NAME] [--records FILE]   (a local host; see cli/dev.mjs;
//                --records loads a Legible Records bundle into the apps that emit its types, skipping
//                records of any other type and saying how many)
//   legible-app check  <appDir> [--fixture NAME] [--json FILE]   (drives the app as a black box on a throwaway
//                host and reports leaks, missing tier checks, injection and 5xx; see cli/check.mjs.
//                Exit 0: no high finding; 1: one or more; 2: it couldn't run. Ports as legible-app dev)
//   legible-app records [--type T]...  --url URL --token TOKEN [--out file | --bundle FILE.zip | --dir DIR] [--schemas DIR]...
//                (--bundle packs the records as a Legible Records bundle, --dir writes that bundle unpacked into a new
//                or empty directory; each checks the records against every DIR/<type>/v<n>.json under --schemas,
//                which either needs)
//   legible-app verify <recordsFile>   --url URL   (against the host's key set: every key it has used)
//   legible-app keys rotate --url URL        (a new record key; the old one is retired, its records still verify)
//   legible-app keys revoke <keyId> --url URL (after a compromise: what that key signed stops verifying)
//   legible-app login  --url URL [--paste]   (sign in as yourself; see cli/login.mjs)
//   legible-app logout --url URL
//   legible-app access-log [--since 30d] [--who EMAIL] [--kind K]... --url URL   (NDJSON, oldest first)
//   legible-app access-log note --reason TEXT --url URL   (a break-glass note, as the signed-in person)
//   legible-app release <appDir> --key KEY.json --sequence N --release TEXT [--notes FILE] [--source URL@COMMIT] -o OUT.zip
//                (builds the app and packs it, with its software-release record, as a Legible Records bundle
//                signed with the publisher's key file, as `legible keys new -o` writes; the key file must be mode 0600)
//   legible-app install <zip> --url URL   (uploads a signed release; a signer approves it on the page printed. Needs legible-app login)
//   legible-app publishers pin <domain>/<id>=<publicKey> [--replace] | list | remove <domain>  --url URL
//                (the publishers whose signed releases the host accepts; needs legible-app login as a signer.
//                Another key under an id already pinned needs --replace)
//   legible-app publish <appDir> --key KEY.json --url URL [--release TEXT] [--sequence N] [--notes FILE] [--source URL@COMMIT] [-o OUT.zip]
//                (release, publishers pin and install in one: signs the app with the key file, pins the key if its
//                publisher has nothing pinned yet, and uploads it for a signer to approve. The sequence defaults to one
//                above the highest the host has seen for the app, the release to its title and version. Needs legible-app login as a signer)
//   legible-app schedules [--json] --url URL   (scheduled apps, one line each: app, every, last success,
//                last error (its time and message), next run)
//
// URL can also come from LEGIBLE_APP_URL. The token is --token, else the one
// legible-app login saved for the URL's host, else LEGIBLE_APP_TOKEN.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildApp, printWarnings } from "./build.mjs";
import { verifiesWith } from "./lib/signature.js";
import { savedLogin } from "./login.mjs";

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-o" || a.startsWith("--")) {
      const key = a === "-o" ? "o" : a.slice(2);
      const val = argv[i + 1]?.startsWith("--") || i + 1 >= argv.length ? true : argv[++i];
      (out[key] ??= []).push(val);
    } else out._.push(a);
  }
  return out;
}
const one = (o, k, env) => (o[k]?.[0] ?? process.env[env]);

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined)
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

// A record's own signature (app contract § A record's signature): ML-DSA-65
// (or Ed25519, for what was signed before) by key over "<$type> v<version>\n"
// and the record's content line without signature (Legible Records'
// canonical form, without produced_by and source). The signature's alg must
// be its key's.
function verifies(key, record) {
  const { signature, produced_by, source, ...content } = record;
  if (typeof signature?.value !== "string") return false;
  return verifiesWith(key, signature.alg, `${record.$type} v${record.version}\n${canonicalJson(content)}`, signature.value);
}

async function call(url, token, path, init = {}) {
  const res = await fetch(`${url.replace(/\/$/, "")}${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text}`);
  return JSON.parse(text);
}

// Credentials in use, kept out of any error printed.
const secrets = [];

// commands: more commands, by name: { run(o, ctx), login?: true (a saved
// login is checked, as for the commands below), vendorToken?: true (--token is
// a vendor's, never sent to the host) }. ctx is { url, token, call, one, secrets }.
export async function run(argv, commands = {}) {
  const o = args(argv);
  const [cmd, target] = o._;
  const extra = Object.hasOwn(commands, cmd) ? commands[cmd] : null;
  const url = one(o, "url", "LEGIBLE_APP_URL");
  // The commands that talk to a host say so when they have no URL (or a bare
  // --url), rather than failing somewhere further in on `undefined`.
  const toHost = extra?.login || ["deploy", "records", "access-log", "keys", "schedules", "install", "publishers", "publish", "login"].includes(cmd);
  if (toHost && (typeof url !== "string" || url === "")) {
    throw new Error(`legible-app ${cmd} needs --url URL (or LEGIBLE_APP_URL), e.g. --url https://outpost.example.com`);
  }
  // A saved login that has expired, or that would go over plain http, stops
  // the commands that send a token rather than quietly sending LEGIBLE_APP_TOKEN
  // (the deploy token, which names nobody) instead. --token is used as given.
  // (For a command with vendorToken, --token is the vendor's, never the platform's.)
  const own = extra?.vendorToken ? undefined : o.token?.[0];
  const saved = url && !own ? savedLogin(url) : null;
  if (extra?.login || ["deploy", "records", "access-log", "keys", "schedules", "install", "publishers", "publish"].includes(cmd)) {
    const host = url && new URL(url).host;
    if (saved?.expired) throw new Error(`login expired for ${host}: run legible-app login --url ${url}`);
    if (saved?.insecure) throw new Error(`not sending the login for ${host} over ${new URL(url).protocol}: use https://${host}`);
  }
  const token = own ?? saved?.token ?? process.env.LEGIBLE_APP_TOKEN;
  secrets.push(token);

  if (extra) {
    await extra.run(o, { url, token, call, one, secrets });
    return;
  }

  const files = (n) => (n ? `, ${n} file${n === 1 ? "" : "s"}` : "");
  if (cmd === "build") {
    const { manifest, code, assets, warnings } = await buildApp(target);
    console.log(`built ${manifest.id} v${manifest.version}: ${code.length} bytes${files(Object.keys(assets).length)}, ${manifest.bundleHash.slice(0, 16)}`);
    printWarnings(warnings);
    return;
  }
  if (cmd === "deploy") {
    const { deployBundle } = await import("./deploy.mjs");
    const built = await buildApp(target);
    const r = await deployBundle(url, token, built.dir);
    console.log(`deployed ${r.id} v${r.version} (${r.bundleHash.slice(0, 16)})${files(Object.keys(built.assets).length)}`);
    printWarnings(built.warnings, r.warnings);
    return;
  }
  if (cmd === "records") {
    // A bundle is checked against the types' schemas, its kind:key references
    // included: without them nothing would be checked, so they are required.
    if ((o.bundle || o.dir) && !(o.schemas ?? []).length) throw new Error("--schemas DIR is required with --bundle or --dir");
    const params = new URLSearchParams();
    for (const t of o.type ?? []) params.append("type", t);
    const all = [];
    let after = 0;
    for (;;) {
      params.set("after", String(after));
      const { records, next } = await call(url, token, `/api/records?${params}`);
      all.push(...records);
      if (!next || records.length < 500) break;
      after = next;
    }
    if (o.bundle || o.dir) {
      const { packRecords, readSchemas, unpackBundle } = await import("./lib/records-bundle.js");
      const { zip } = packRecords(all, readSchemas(o.schemas ?? []));
      if (o.bundle) writeFileSync(o.bundle[0], zip);
      if (o.dir) unpackBundle(zip, o.dir[0]);
      return;
    }
    const text = JSON.stringify(all, null, 2);
    if (o.out) writeFileSync(o.out[0], text);
    else console.log(text);
    return;
  }
  if (cmd === "verify") {
    // Each record that carries its own signature, against the key it names
    // in the key set: an active or retired key verifies; a revoked or unknown
    // one is INVALID. A record of a type without a signature field isn't
    // signed record by record, and is counted apart.
    const records = JSON.parse(readFileSync(target, "utf8"));
    const set = await call(url, null, "/api/keys");
    const keys = new Map(set.keys.map((k) => [k.id, k]));
    const covers = new Map(set.keys.map((k) => [k.id, 0]));
    const signed = records.filter((r) => r.signature !== undefined);
    let bad = 0;
    for (const r of signed) {
      const keyId = r.signature?.key;
      const key = keys.get(keyId);
      covers.set(keyId, (covers.get(keyId) ?? 0) + 1);
      const why = r.signature?.publisher !== set.publisher ? `signed for ${r.signature?.publisher}, not ${set.publisher}`
        : !key ? `unknown key ${keyId}`
          : key.revoked_at ? `revoked key ${key.id}`
            : !verifies(key, r) ? `bad signature by ${key.id}` : null;
      if (why) { bad++; console.log(`INVALID ${r.$type} ${r.id} (${why})`); }
    }
    console.log(`${signed.length - bad}/${signed.length} signed records verified against the key set of ${set.publisher}${records.length > signed.length ? `; ${records.length - signed.length} of types not signed record by record` : ""}`);
    for (const [id, n] of covers) {
      const k = keys.get(id);
      const state = !k ? "unknown" : k.revoked_at ? "revoked" : k.retired_at ? "retired" : "active";
      console.log(`  key ${id} (${state}): ${n} record${n === 1 ? "" : "s"}`);
    }
    process.exitCode = bad ? 1 : 0;
    return;
  }
  if (cmd === "keys") {
    if (target === "rotate") {
      const r = await call(url, token, "/api/keys/rotate", { method: "POST" });
      console.log(`rotated: records are signed with key ${r.keyId} from now on; key ${r.previous} is retired and what it signed still verifies`);
      console.log(`readers that pin or approve this host's keys must approve key ${r.keyId}`);
      return;
    }
    if (target === "revoke") {
      const id = o._[2];
      if (!id) throw new Error("legible-app keys revoke needs a key id");
      const r = await call(url, token, "/api/keys/revoke", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }),
      });
      console.log(`revoked key ${r.id} at ${r.revoked_at}: nothing it signed verifies any more`);
      return;
    }
    throw new Error("usage: legible-app keys rotate|revoke <keyId> --url URL");
  }
  if (cmd === "release") {
    const { release } = await import("./release.mjs");
    await release(o);
    return;
  }
  if (cmd === "install" || cmd === "publishers" || cmd === "publish") {
    const m = await import("./release.mjs");
    await m[cmd](o, { url, token, call });
    return;
  }
  if (cmd === "schedules") {
    const rows = await call(url, token, "/api/schedules");
    if (o.json?.[0]) { console.log(JSON.stringify(rows, null, 2)); return; }
    for (const r of rows) {
      const error = r.lastError === null ? "-" : `${r.lastErrorAt} ${JSON.stringify(r.lastError)}`;
      console.log([r.app, r.every, r.lastSuccessAt ?? "never", error, r.nextAt].join("  ")
        + (r.runningSince ? `  (running since ${r.runningSince})` : ""));
    }
    return;
  }
  if (cmd === "login") {
    const { login } = await import("./login.mjs");
    const { user, exp } = await login(url, { paste: Boolean(o.paste) });
    console.log(`signed in to ${new URL(url).host} as ${user.name ?? user.sub} (${user.email ?? "no email"}), ${user.tier}, until ${new Date(exp * 1000).toISOString()}`);
    return;
  }
  if (cmd === "logout") {
    const { logout } = await import("./login.mjs");
    if (!url) throw new Error("legible-app logout needs --url");
    console.log(logout(url) ? `signed out of ${new URL(url).host}` : `not signed in to ${new URL(url).host}`);
    return;
  }
  if (cmd === "access-log") {
    const { exportLog, note } = await import("./access-log.mjs");
    if (target === "note") {
      const reason = one(o, "reason");
      if (typeof reason !== "string" || !reason.trim()) throw new Error("legible-app access-log note needs --reason TEXT");
      await note(url, token, reason);
      console.error("note recorded");
      return;
    }
    if (target) throw new Error(`unknown access-log command: ${target}`);
    console.error("Signers' Pocket ID sign-ins are not in this log: they are in Pocket ID's admin pages (Audit Log).");
    await exportLog(url, token, { since: one(o, "since"), who: one(o, "who"), kinds: o.kind ?? [] });
    return;
  }
  if (cmd === "dev") {
    const { dev } = await import("./dev.mjs");
    await dev(o._.slice(1), { fixture: o.fixture?.[0], records: o.records?.[0] });
    return;
  }
  if (cmd === "check") {
    const { check, formatReport } = await import("./check.mjs");
    if (!o._[1]) throw new Error("usage: legible-app check <appDir> [--fixture NAME] [--json FILE]");
    let report;
    try {
      report = await check({ appDir: o._[1], fixture: o.fixture?.[0] ?? "small" });
    } catch (e) {
      console.error(`legible-app check couldn't run: ${e.message ?? e}`);
      process.exit(2);
    }
    console.log(formatReport(report));
    if (o.json?.[0]) writeFileSync(o.json[0], JSON.stringify(report, null, 2) + "\n");
    process.exit(report.findings.some((f) => f.severity === "high") ? 1 : 0);
  }
  const names = ["build", "deploy", "dev", "check", "records", "verify", "keys", "release", "install", "publishers", "publish", "schedules", "login", "logout", "access-log", ...Object.keys(commands)];
  console.log(`usage: legible-app ${names.join("|")} (see the header of cli/legible-app.mjs)`);
  process.exitCode = 2;
}

// Errors from curl or DuckDB can echo a request; never print a credential.
export function fail(e, env = ["LEGIBLE_APP_TOKEN"]) {
  let msg = String(e?.message ?? e);
  for (const k of env) {
    const v = process.env[k];
    if (v && v.length >= 8) msg = msg.split(v).join("[redacted]");
  }
  for (const v of secrets) if (typeof v === "string" && v.length >= 8) msg = msg.split(v).join("[redacted]");
  console.error(msg);
  process.exit(1);
}

// Run as a script (or through the package's bin link), not when imported.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) run(process.argv.slice(2)).catch((e) => fail(e));
