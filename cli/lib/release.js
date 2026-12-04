// What a signed app release is, read from an opened Legible Records bundle:
// a `software-release` record and the app's built files. Pure: it takes
// anything with paths(), file(path) and manifest() (the package's Bundle), so
// it runs in the Worker and in Node tests alike. Whether the bundle is signed
// by a pinned publisher is checked elsewhere; this only reads and checks the
// release itself.

import { Validator } from "@cfworker/json-schema";
import COMMON_V1 from "./schemas/org.legiblerecords.common/v1.json" with { type: "json" };
import RELEASE_V1 from "./schemas/org.legiblerecords.software.release/v1.json" with { type: "json" };

// The release record's type, published by Legible Records (schemas/, copied
// from legiblerecords/spec; see schemas/SOURCE).
export const RELEASE_TYPE = "org.legiblerecords.software.release";
export const RELEASE_SCHEMA = RELEASE_V1;
// The app contract this host offers (legibleapps/spec/app-contract.md).
export const CONTRACT = 2;

// The most an SBOM may be, so a release can't make the host parse or keep
// something huge.
export const MAX_SBOM_BYTES = 2 * 1024 * 1024;
export const MAX_SBOM_COMPONENTS = 5000;

// A record's path: records/<kind>/<id>.json. The kind is a detail of the
// builder (a schema's title, or the type's last segment), so the release
// record is found by the type the manifest gives it, in any folder.
const RECORD_PATH = /^records\/[^/]+\/[^/]+\.json$/;
const dec = new TextDecoder();

let releaseValidator;

// What is wrong with a release record against its type's schema, as
// "<pointer>: <message>" for the deepest failure, or null.
export function releaseRecordProblem(record) {
  if (!releaseValidator) {
    releaseValidator = new Validator(RELEASE_V1, "2020-12", false);
    releaseValidator.addSchema(COMMON_V1);
  }
  const result = releaseValidator.validate(record);
  if (result.valid) return null;
  // The deepest location is the field itself; shallower ones are the objects
  // around it.
  const pointerOf = (e) => e.instanceLocation.replace(/^#/, "");
  const depth = (e) => (pointerOf(e) ? pointerOf(e).split("/").length : 0);
  const leaf = result.errors.reduce((best, e) => (depth(e) > depth(best) ? e : best));
  return `${pointerOf(leaf) || "/"}: ${leaf.error}`;
}

function parseJson(bytes, what) {
  let value;
  try {
    value = JSON.parse(dec.decode(bytes));
  } catch {
    throw new Error(`${what} is not JSON`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`${what} is not a JSON object`);
  return value;
}

// The release's SBOM, as { components: [{ name, version, purl }], staticFiles,
// fonts: [{ path, sha256 }] }: components are its packages, name the npm name,
// scope included (CycloneDX keeps the scope in `group`); staticFiles is what
// the SBOM says of the app's static files; fonts are the fonts among its
// Typst files (file components, typst:<path>). The size is checked on the
// bytes, before anything is parsed.
function readSbom(record, bundle, have) {
  const ref = record.sbom;
  if (ref === undefined || ref === null || typeof ref.sha256 !== "string") throw new Error("no SBOM");
  const path = `files/${ref.sha256}`;
  if (!have.has(path)) throw new Error("SBOM not in the bundle");
  const bytes = bundle.file(path);
  if (bytes.length > MAX_SBOM_BYTES) throw new Error(`the SBOM is larger than ${MAX_SBOM_BYTES} bytes`);
  let sbom;
  try { sbom = JSON.parse(dec.decode(bytes)); } catch { sbom = null; }
  if (sbom === null || typeof sbom !== "object" || sbom.bomFormat !== "CycloneDX" || !Array.isArray(sbom.components)) {
    throw new Error("the SBOM is not CycloneDX JSON");
  }
  if (sbom.components.length > MAX_SBOM_COMPONENTS) throw new Error(`the SBOM lists more than ${MAX_SBOM_COMPONENTS} components`);
  const props = Array.isArray(sbom.metadata?.properties) ? sbom.metadata.properties : [];
  return {
    components: sbom.components.filter((c) => c?.type !== "file")
      .map((c) => ({ name: c?.group ? `${c.group}/${c.name}` : c?.name, version: c?.version, purl: c?.purl })),
    fonts: sbom.components.filter((c) => c?.type === "file" && String(c?.["bom-ref"] ?? "").startsWith("typst:"))
      .map((c) => ({ path: c.name, sha256: c.hashes?.find((h) => h?.alg === "SHA-256")?.content ?? null })),
    staticFiles: props.find((p) => p?.name === "legibleapps:static-files")?.value ?? "none",
  };
}

// Throws Error(message) for a release this host can't take. Returns
// { record, bundleJson, files, sbom }: files is the hash of every static file
// bundle.json names, each checked to be in the bundle. The caller reads each
// one (bundle.file(`files/${hash}`)) when it stores it, so a release's files
// aren't all held at once. sbom is read here (readSbom), whole: it is capped
// at MAX_SBOM_BYTES and is kept parsed, not as a file.
export function readRelease(bundle) {
  const entries = bundle.manifest()?.files;
  const paths = (Array.isArray(entries) ? entries : [])
    .filter((f) => f?.record_type === RELEASE_TYPE && typeof f.path === "string" && RECORD_PATH.test(f.path))
    .map((f) => f.path);
  if (!paths.length) throw new Error("no software-release record");
  if (paths.length > 1) throw new Error("more than one software-release record");
  const record = parseJson(bundle.file(paths[0]), "the software-release record");

  if (record.$type !== RELEASE_TYPE || record.version !== 1) throw new Error(`not a ${RELEASE_TYPE} v1 record`);
  if (record.id !== record.product) throw new Error(`id ${record.id} is not the product ${record.product}`);

  const platform = record.platform ?? {};
  if (platform.name !== "legible-app") throw new Error("not a Legible app (platform.name is not legible-app)");
  if (platform.contract !== CONTRACT) throw new Error(`needs app contract ${platform.contract}; this host offers ${CONTRACT}`);

  const have = new Set(bundle.paths());
  const artifact = typeof record.artifact?.sha256 === "string" ? `files/${record.artifact.sha256}` : null;
  if (!artifact || !have.has(artifact)) throw new Error("artifact not in the bundle");
  const bundleJson = parseJson(bundle.file(artifact), "bundle.json");

  const id = bundleJson.manifest?.id;
  if (record.product !== id) throw new Error(`product ${record.product} is not the app's id ${id}`);
  if (!Number.isSafeInteger(record.sequence) || record.sequence < 1) throw new Error("sequence must be a positive integer");
  // Then everything else the type says, after the checks above that say more.
  const problem = releaseRecordProblem(record);
  if (problem) throw new Error(`invalid release record: ${problem}`);

  const sbom = readSbom(record, bundle, have);

  const files = [...new Set([...Object.values(bundleJson.assets ?? {}), ...Object.values(bundleJson.typst ?? {})])];
  for (const hash of files) {
    if (!have.has(`files/${hash}`)) throw new Error(`file ${String(hash).slice(0, 12)} not in the bundle`);
  }
  return { record, bundleJson, files, sbom };
}

// What an app's manifest lets it do ("authority"), and what a new release
// adds or takes away, as sentences the approval page shows a signer.
const EVERY_MS = { "15m": 15 * 60e3, "1h": 60 * 60e3, "6h": 6 * 60 * 60e3, "1d": 24 * 60 * 60e3 };
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function authorityOf(manifest) {
  const m = manifest ?? {};
  return {
    audience: m.audience === "signer" ? "signer" : "staff",
    // A type at its version, as people read it: example.note v1.
    reads: (m.records?.read ?? []).map((r) => `${r.type} v${r.version}`).sort(byText),
    emits: (m.records?.emit ?? []).map((e) => ({ type: `${e.type} v${e.version}`, tier: e.tier })).sort((a, b) => byText(a.type, b.type)),
    streams: (m.streams ?? []).map((s) => ({ name: s.name, type: s.type, version: s.version ?? null })).sort((a, b) => byText(a.name, b.name) || byText(a.type, b.type)),
    egress: (m.egress ?? []).map((e) => e.credential).sort(byText),
    // Each intent: its name, label (for people), lowest tier, and what it
    // writes as "<type> <operations>", the operations sorted.
    intents: Object.entries(m.intents ?? {}).map(([name, i]) => ({
      name,
      label: typeof i?.label === "string" && i.label !== "" ? i.label : null,
      tier: i?.tier === "signer" ? "signer" : "staff",
      writes: Object.entries(i?.writes ?? {})
        .map(([type, ops]) => `${type} ${[...new Set(Array.isArray(ops) ? ops : [])].sort(byText).join(", ")}`)
        .sort(byText),
    })).sort((a, b) => byText(a.name, b.name)),
    schedule: m.schedule?.every ?? null,
    script: m.assets != null,
    typst: typeof m.typst?.profile === "string" ? m.typst.profile : null,
    // The limits the platform applies (apphost.js): defaults and caps included.
    cpuMs: Math.min(m.limits?.cpuMs ?? 1000, 5000),
    scheduledCpuMs: Math.min(m.limits?.scheduledCpuMs ?? 30000, 30000),
  };
}

const who = (tier) => (tier === "signer" ? "signers" : "staff");

export function authorityDiff(before, after) {
  const b = before ?? { audience: "signer", reads: [], emits: [], streams: [], egress: [], intents: [], schedule: null, script: false, typst: null, cpuMs: 0, scheduledCpuMs: 0 };
  const wider = [];
  const narrower = [];

  if (!before || (b.audience === "signer" && after.audience === "staff")) {
    if (after.audience === "staff") wider.push("Now open to all staff");
  } else if (b.audience === "staff" && after.audience === "signer") narrower.push("No longer open to all staff");

  for (const r of after.reads) if (!b.reads.includes(r)) wider.push(`Now also reads ${r}`);
  for (const r of b.reads) if (!after.reads.includes(r)) narrower.push(`No longer reads ${r}`);

  const was = new Map(b.emits.map((e) => [e.type, e.tier]));
  const is = new Map(after.emits.map((e) => [e.type, e.tier]));
  for (const [type, tier] of is) {
    const old = was.get(type);
    if (old !== tier) {
      if (old === undefined || (old === "signer" && tier === "staff")) wider.push(`Now lets ${who(tier)} create ${type} records`);
      else narrower.push(`No longer lets ${who(old)} create ${type} records`);
    }
  }
  for (const [type, tier] of was) if (!is.has(type)) narrower.push(`No longer lets ${who(tier)} create ${type} records`);

  for (const c of after.egress) if (!b.egress.includes(c)) wider.push(`Now calls out with the credential ${c}`);
  for (const c of b.egress) if (!after.egress.includes(c)) narrower.push(`No longer calls out with the credential ${c}`);

  // An authority kept from before intents has none.
  const wasI = new Map((b.intents ?? []).map((i) => [i.name, i]));
  const isI = new Map((after.intents ?? []).map((i) => [i.name, i]));
  const writesOf = (i) => new Map(i.writes.map((w) => { const at = w.indexOf(" "); return [w.slice(0, at), w.slice(at + 1).split(", ")]; }));
  const VERB = { create: "creates", update: "updates", remove: "removes" };
  for (const [name, i] of isI) {
    const old = wasI.get(name);
    if (!old) {
      wider.push(`Now also does ${name}${i.label ? ` (${i.label})` : ""}, as ${who(i.tier)}${i.writes.length ? `: ${i.writes.join("; ")}` : ""}`);
      continue;
    }
    if (old.tier === "signer" && i.tier === "staff") wider.push(`${name} is now open to all staff`);
    else if (old.tier === "staff" && i.tier === "signer") narrower.push(`${name} now needs a signer`);
    const wasW = writesOf(old);
    const isW = writesOf(i);
    for (const [type, ops] of isW) for (const op of ops) if (!wasW.get(type)?.includes(op)) wider.push(`${name} now also ${VERB[op] ?? `${op}s`} ${type}`);
    for (const [type, ops] of wasW) for (const op of ops) if (!isW.get(type)?.includes(op)) narrower.push(`${name} no longer ${VERB[op] ?? `${op}s`} ${type}`);
  }
  for (const name of wasI.keys()) if (!isI.has(name)) narrower.push(`No longer does ${name}`);

  if (after.script && !b.script) wider.push("Now runs script in the browser");
  if (!after.script && b.script) narrower.push("No longer runs script in the browser");

  // A release from before rendering has no typst: the same as none.
  if (after.typst && after.typst !== (b.typst ?? null)) wider.push(`Now renders PDFs with ${after.typst}`);
  else if (!after.typst && b.typst) narrower.push("No longer renders PDFs");

  if (after.schedule && !b.schedule) wider.push(`Now runs every ${after.schedule}`);
  else if (!after.schedule && b.schedule) narrower.push("No longer runs on a schedule");
  else if (after.schedule && b.schedule && after.schedule !== b.schedule) {
    if (EVERY_MS[after.schedule] < EVERY_MS[b.schedule]) wider.push(`Now runs every ${after.schedule}`);
    else narrower.push(`Now runs only every ${after.schedule}`);
  }

  const key = (s) => `${s.name}\0${s.type}\0${s.version}`;
  const label = (s) => `${s.name} (${s.type}${s.version == null ? "" : s.version === 1 ? "" : `, v${s.version}`})`;
  const wasS = new Set(b.streams.map(key));
  const isS = new Set(after.streams.map(key));
  for (const s of after.streams) if (!wasS.has(key(s))) wider.push(`Now publishes the stream ${label(s)}`);
  for (const s of b.streams) if (!isS.has(key(s))) narrower.push(`No longer publishes the stream ${label(s)}`);

  if (after.cpuMs > b.cpuMs) wider.push(`Now may use up to ${after.cpuMs} ms of CPU per request`);
  else if (after.cpuMs < b.cpuMs) narrower.push(`Now may use at most ${after.cpuMs} ms of CPU per request`);
  // Only an app that runs on a schedule has a scheduled run to limit.
  if (after.schedule) {
    if (!b.schedule || after.scheduledCpuMs > b.scheduledCpuMs) wider.push(`Now may use up to ${after.scheduledCpuMs} ms of CPU per scheduled run`);
    else if (after.scheduledCpuMs < b.scheduledCpuMs) narrower.push(`Now may use at most ${after.scheduledCpuMs} ms of CPU per scheduled run`);
  }

  return { wider, narrower };
}
