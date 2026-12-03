// legible-app release | install | publishers: signed app releases.
//
//   legible-app release <appDir> --key KEY.json --sequence N --release TEXT [--notes FILE] [--source URL@COMMIT] -o OUT.zip
//   legible-app install <zip> --url URL
//   legible-app publishers pin <domain>/<id>=<publicKey> [--replace] | list | remove <domain>   --url URL
//   legible-app publish <appDir> --key KEY.json --url URL [--release TEXT] [--sequence N] [--notes FILE] [--source URL@COMMIT] [-o OUT.zip]
//
// publish is release, publishers pin and install in one: for a publisher
// shipping its own apps to a host it signs in to.
//
// A release is a Legible Records bundle: the app's bundle.json and its static
// files as attachments, and a software-release record (lib/release.js)
// at records/software-release/<product>.json, signed with the publisher's key
// (the file `legible keys new -o` writes). Each folder under the app's
// fixtures/ goes in too, as one invented-data file the record's `fixtures`
// names; only previews and legible-app check read them, never a host.
// install, and publishers, need an `legible-app login` token, not the deploy token.
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { Bundle, BundleBuilder, parsePin, signBundle } from "@legiblerecords/legible";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { CONTRACT, RELEASE_SCHEMA, RELEASE_TYPE, releaseRecordProblem } from "./lib/release.js";
import { buildApp, printWarnings } from "./build.mjs";
import { loadFixture } from "./dev.mjs";
import { formatAdvisories } from "./advisories.mjs";
import { checkPackages } from "./lib/osv.js";

const USAGE = `usage: legible-app release <appDir> --key KEY.json --sequence N --release TEXT [--notes FILE] [--source URL@COMMIT] -o OUT.zip
       legible-app install <zip> --url URL
       legible-app publishers pin <domain>/<id>=<publicKey> [--replace] --url URL
       legible-app publishers list --url URL
       legible-app publishers remove <domain> --url URL
       legible-app publish <appDir> --key KEY.json --url URL [--release TEXT] [--sequence N] [--notes FILE] [--source URL@COMMIT] [-o OUT.zip]`;

// Just enough schema for the builder to file the record under records/software-release/.
export const SCHEMA = RELEASE_SCHEMA;
// The manifest holds no time (the package stamps none), so packing the same
// folder twice gives the same manifest.json.
const sha = (b) => createHash("sha256").update(b).digest("hex");

export const SBOM_MEDIA_TYPE = "application/vnd.cyclonedx+json";
export const FIXTURE_MEDIA_TYPE = "application/vnd.legibleapps.fixture+json";
// A fixture reaches every host that installs the release, so its people
// and records must be invented: every email in it at one of these reserved
// domains, or a name under one (RFC 2606 reserves those too).
const INVENTED = ["example.test", "example.com"];
const invented = (domain) => INVENTED.some((d) => domain === d || domain.endsWith(`.${d}`));
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
const FIXTURE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// The app's fixtures, as a release carries them: for each folder under
// fixtures/, in name order, one file, { people, records }, its records as
// records.jsonl writes them ({ type, as, fields, key? }, as a person's
// sub). Throws for a record of a type the manifest doesn't emit, or an
// email that isn't invented.
export function packFixtures(appDir, manifest) {
  const root = join(resolve(appDir), "fixtures");
  if (!existsSync(root)) return [];
  const emits = new Set((manifest.records?.emit ?? []).map((e) => e.type));
  const names = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  return names.map((name) => {
    const at = `fixtures/${name}`;
    if (!FIXTURE_NAME.test(name)) throw new Error(`${at}: a fixture's name is lowercase letters, digits and single hyphens`);
    const { people, records } = loadFixture(appDir, name);
    const packed = {
      people,
      records: records.map((r, i) => {
        if (!emits.has(r.type)) throw new Error(`${at}: record ${i + 1} is a ${r.type}, which ${manifest.id} doesn't emit`);
        return { type: r.type, as: r.as.sub, fields: r.fields, ...(r.key ? { key: r.key } : {}) };
      }),
    };
    const text = JSON.stringify(packed);
    for (const [email, domain] of text.matchAll(EMAIL)) {
      if (!invented(domain.toLowerCase())) {
        throw new Error(`${at}: ${email} isn't invented: every email in a fixture is at example.test or example.com, or a name under one`);
      }
    }
    return { fixture: name, bytes: new TextEncoder().encode(text), people: people.length, records: records.length };
  });
}

// The signed release's bytes. No secretKey leaves it unsigned (for tests).
// source is "URL@COMMIT": the record's code, its repository and commit. say, if
// given, is told what each fixture packed. contract is the app contract the
// release says it needs: this one's by default (another only for tests).
export async function packReleaseWithWarnings({ appDir, secretKey, sequence, release, notes, source, contract = CONTRACT, say = () => {} }) {
  const built = await buildApp(appDir);
  const bundleJson = readFileSync(`${built.dir}/bundle.json`);
  // The SBOM build wrote, signed with the release so a host can check what the app is made of.
  const sbom = readFileSync(`${built.dir}/sbom.cdx.json`);
  const product = built.manifest.id;
  const fixtures = packFixtures(appDir, built.manifest);
  const at = source === undefined ? -1 : source.lastIndexOf("@");
  if (source !== undefined && at < 1) throw new Error("source must be URL@COMMIT");
  const code = source === undefined ? undefined : { repository: source.slice(0, at), commit: source.slice(at + 1) };
  const record = {
    $type: RELEASE_TYPE, version: 1, id: product, product, release,
    sequence: Number(sequence), platform: { name: "legible-app", contract },
    artifact: { sha256: sha(bundleJson), name: "bundle.json", media_type: "application/vnd.legibleapps.app+json" },
    sbom: { sha256: sha(sbom), name: "sbom.cdx.json", media_type: SBOM_MEDIA_TYPE },
    ...(code ? { code } : {}),
    ...(fixtures.length ? {
      fixtures: fixtures.map((f) => ({ fixture: f.fixture, sha256: sha(f.bytes), name: `${f.fixture}.json`, media_type: FIXTURE_MEDIA_TYPE })),
    } : {}),
    ...(notes !== undefined ? { notes } : {}),
  };
  const problem = releaseRecordProblem(record);
  if (problem) throw new Error(`the release record is invalid: ${problem}`);
  const b = new BundleBuilder();
  b.add(`${product}.json`, new TextEncoder().encode(JSON.stringify(record)));
  b.add("bundle.json", bundleJson);
  b.add("sbom.cdx.json", sbom);
  for (const hash of new Set([...Object.values(built.assets), ...Object.values(built.typst ?? {})])) b.add(hash, readFileSync(`${built.dir}/files/${hash}`));
  for (const f of fixtures) {
    b.add(`${f.fixture}.json`, f.bytes);
    say(`  fixture ${f.fixture}: ${f.people} ${f.people === 1 ? "person" : "people"}, ${f.records} ${f.records === 1 ? "record" : "records"}`);
  }
  const zip = b.finish([SCHEMA]).zip();
  return { zip: secretKey ? signBundle(zip, secretKey) : zip, warnings: built.warnings };
}

// packReleaseWithWarnings's zip alone.
export async function packRelease(o) {
  return (await packReleaseWithWarnings(o)).zip;
}

const val = (o, k) => {
  const v = o[k]?.at(-1); // the last of a repeated flag wins
  if (v === true) throw new Error(`--${k} needs a value`);
  return v;
};

// --source, --notes and the key file, as release and publish take them.
function releaseInputs(o, keyFile) {
  const source = val(o, "source");
  // The commit names the source exactly: a hash, not a branch.
  if (source !== undefined && !/^[^@]+@[0-9a-f]{7,40}$/.test(source)) {
    throw new Error("--source must be URL@COMMIT, the commit 7 to 40 hex characters");
  }
  if (statSync(keyFile).mode & 0o077) throw new Error(`${basename(keyFile)} is readable by others: chmod 600 ${keyFile}`);
  const notesFile = val(o, "notes");
  return { source, secretKey: readFileSync(keyFile), notes: notesFile ? readFileSync(notesFile, "utf8") : undefined };
}

export async function release(o) {
  const dir = o._[1];
  const keyFile = val(o, "key");
  const out = val(o, "o");
  const release = val(o, "release");
  const sequence = val(o, "sequence");
  if (!dir || !keyFile || !out || !release || !sequence) throw new Error(USAGE);
  if (!/^[1-9][0-9]*$/.test(sequence)) throw new Error("--sequence must be a positive integer");
  const { source, secretKey, notes } = releaseInputs(o, keyFile);
  const packed = [];
  const { zip, warnings } = await packReleaseWithWarnings({ appDir: dir, secretKey, sequence, release, notes, source, say: (line) => packed.push(line) });
  const bundle = Bundle.open(zip);
  const publisher = bundle.signedBy().publisher;
  bundle.free();
  const built = JSON.parse(readFileSync(`${resolve(dir)}/.legible-app/bundle.json`, "utf8"));
  writeFileSync(out, zip);
  console.log(`${out}: ${publisher}/${built.manifest.id} ${release} (sequence ${sequence}), bundle ${built.manifest.bundleHash.slice(0, 12)}`);
  // Known vulnerabilities in the packages it carries: printed, never a reason to fail.
  const components = JSON.parse(readFileSync(`${resolve(dir)}/.legible-app/sbom.cdx.json`, "utf8")).components ?? [];
  const check = await checkPackages(components.map((c) => c.purl).filter(Boolean), { url: process.env.LEGIBLE_APP_OSV_URL });
  for (const line of formatAdvisories(components.length, check)) console.log(line);
  for (const line of packed) console.log(line);
  printWarnings(warnings);
}

// install <zip>: uploads it; the release waits, pending, for a signer's approval.
export async function install(o, { url, token }) {
  const file = o._[1];
  if (!file) throw new Error(USAGE);
  if (!url) throw new Error("legible-app install needs --url");
  if (!token) throw new Error(`legible-app install needs a login: run legible-app login --url ${url}`);
  await upload(readFileSync(file), { url, token });
}

// local is the build's warnings (publish has them; install has only the file): printed with the host's, each once.
async function upload(zip, { url, token }, local = []) {
  const res = await fetch(`${url.replace(/\/$/, "")}/api/releases`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/zip" }, body: zip,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text}`);
  const r = JSON.parse(text);
  console.log(`uploaded ${r.publisher}/${r.product} (sequence ${r.sequence}); it waits for a signer to approve it at`);
  console.log(new URL(r.url, url).href);
  for (const line of formatAdvisories(r.packages ?? 0, r.advisories ?? null)) console.log(line);
  for (const w of r.wider ?? []) console.log(`  ${w}`);
  printWarnings(local, r.warnings);
  return r;
}

// What a key file (as `legible keys new -o` writes) says, and its public key
// as a pin writes it, base64url: the key of its 32-byte seed, for an
// ml-dsa-65 key (FIPS 204's ξ) or an ed25519 one (Legible Records § Algorithms).
export function keyFileInfo(secretKey) {
  let k;
  try { k = JSON.parse(new TextDecoder().decode(secretKey)); } catch { k = null; }
  if (k?.$type !== "legible-secret-key" || !["ml-dsa-65", "ed25519"].includes(k.alg) || typeof k.seed !== "string" || !k.publisher || !k.id) {
    throw new Error("the key file isn't a Legible Records secret key (legible keys new -o writes one)");
  }
  const seed = Buffer.from(k.seed, "base64url");
  if (seed.length !== 32) throw new Error("the key file's seed isn't 32 bytes");
  let publicKey;
  if (k.alg === "ml-dsa-65") {
    publicKey = Buffer.from(ml_dsa65.keygen(seed).publicKey).toString("base64url");
  } else {
    const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
    publicKey = createPublicKey(createPrivateKey({ key: der, format: "der", type: "pkcs8" })).export({ format: "jwk" }).x;
  }
  return { publisher: k.publisher, id: k.id, publicKey };
}

// publish <appDir>: release, pin and install in one. The key is pinned only
// when its publisher has nothing pinned yet: a new key for a publisher the
// host already trusts widens that trust, so it stays a deliberate
// `publishers pin`. The sequence, unless given, is one above the highest the
// host has seen for this publisher's app; the release, unless given, is
// the app's title and version.
export async function publish(o, { url, token, call }) {
  const dir = o._[1];
  const keyFile = val(o, "key");
  if (!dir || !keyFile) throw new Error(USAGE);
  if (!url) throw new Error("legible-app publish needs --url");
  if (!token) throw new Error(`legible-app publish needs a login: run legible-app login --url ${url}`);
  let sequence = val(o, "sequence");
  if (sequence !== undefined && !/^[1-9][0-9]*$/.test(sequence)) throw new Error("--sequence must be a positive integer");
  const { source, secretKey, notes } = releaseInputs(o, keyFile);
  const key = keyFileInfo(secretKey);
  const manifest = JSON.parse(readFileSync(join(resolve(dir), "legible-app.json"), "utf8"));
  const product = manifest.id;
  const release = val(o, "release") ?? `${manifest.title ?? product} ${manifest.version}`;

  const pinned = (await call(url, token, "/api/publishers")).find((p) => p.domain === key.publisher)?.keys ?? [];
  const mine = pinned.find((k) => k.id === key.id);
  if (mine && mine.publicKey !== key.publicKey) {
    throw new Error(`${key.publisher}/${key.id} is pinned to another key, not this key file's. If you rotated it, pin the new one: legible-app publishers pin ${key.publisher}/${key.id}=${key.publicKey} --replace --url ${url}`);
  }
  if (!mine && pinned.length) {
    throw new Error(`${key.publisher} is pinned with other keys (${pinned.map((k) => k.id).join(", ")}), not ${key.id}. To trust this one too: legible-app publishers pin ${key.publisher}/${key.id}=${key.publicKey} --url ${url}`);
  }

  if (sequence === undefined) {
    const releases = (await call(url, token, "/api/releases")).filter((r) => r.publisher === key.publisher && r.product === product);
    const app = (await call(url, token, "/api/apps")).find((a) => a.id === product && a.publisher === key.publisher);
    sequence = String(Math.max(0, app?.sequence ?? 0, ...releases.map((r) => r.sequence)) + 1);
  }

  const packed = [];
  const { zip, warnings } = await packReleaseWithWarnings({ appDir: dir, secretKey, sequence, release, notes, source, say: (line) => packed.push(line) });
  const out = val(o, "o");
  if (out) writeFileSync(out, zip);
  console.log(`${out ? `${out}: ` : ""}${key.publisher}/${product} ${release} (sequence ${sequence})`);
  for (const line of packed) console.log(line);

  if (!mine) {
    await call(url, token, `/api/publishers/${key.publisher}`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ keys: [{ id: key.id, publicKey: key.publicKey }] }),
    });
    console.log(`pinned ${key.publisher}/${key.id}=${key.publicKey}: this host now takes releases signed with it`);
  }
  return upload(zip, { url, token }, warnings);
}

export async function publishers(o, { url, token, call }) {
  const [, sub, arg] = o._;
  if (!url) throw new Error("legible-app publishers needs --url");
  if (sub === "list") {
    for (const p of await call(url, token, "/api/publishers")) for (const k of p.keys) console.log(`${p.domain}/${k.id}=${k.publicKey}`);
    return;
  }
  if (sub === "pin") {
    if (!arg) throw new Error(USAGE);
    const pin = parsePin(arg);
    // PUT replaces a publisher's keys, so keep the ones already pinned. A
    // different key under an id already pinned replaces that one only when
    // asked: releases signed with the old key stop being accepted.
    const had = (await call(url, token, "/api/publishers")).find((p) => p.domain === pin.publisher)?.keys ?? [];
    const old = had.find((k) => k.id === pin.id && k.publicKey !== pin.publicKey);
    if (old && !o.replace) throw new Error(`${pin.publisher}/${pin.id} is pinned to another key; to replace it, add --replace`);
    const keys = [...had.filter((k) => k.id !== pin.id), { id: pin.id, publicKey: pin.publicKey }];
    await call(url, token, `/api/publishers/${pin.publisher}`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ keys }),
    });
    console.log(old ? `replaced ${pin.publisher}/${pin.id} (was ${old.publicKey})` : `pinned ${pin.publisher}/${pin.id}`);
    return;
  }
  if (sub === "remove") {
    if (!arg) throw new Error(USAGE);
    await call(url, token, `/api/publishers/${arg}`, { method: "DELETE" });
    console.log(`removed ${arg}`);
    return;
  }
  throw new Error(USAGE);
}
