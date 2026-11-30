// Reading and checking a release from an opened Legible Records bundle.
// Bundles are built here with the package's Node build; the handbook test app is built for real.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync as tempDir, readFileSync, rmSync as removeDir } from "node:fs";
import { tmpdir as tempRoot } from "node:os";
import { after as afterAll, test } from "node:test";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { Bundle, BundleBuilder } from "@legiblerecords/legible";
import { buildApp } from "../cli/build.mjs";
import { CONTRACT, MAX_SBOM_BYTES, MAX_SBOM_COMPONENTS, RELEASE_TYPE, authorityDiff, authorityOf, readRelease } from "../cli/lib/release.js";

const enc = new TextEncoder();
const sha = (b) => createHash("sha256").update(b).digest("hex");
// Just enough schema for the builder to file the record under records/software-release/.
const SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://example.test/org.legiblerecords.software.release/v1.json",
  title: "software-release",
  type: "object",
  properties: { $type: { const: RELEASE_TYPE }, version: { const: 1 } },
};

// The handbook app is built and released from a copy of its own, so this
// file's builds never meet another test file's in the same folder.
const HANDBOOK_COPY = `${tempDir(`${tempRoot()}/release-handbook-`)}/handbook`;
cpSync(new URL("apps/handbook", import.meta.url).pathname, HANDBOOK_COPY, { recursive: true });
afterAll(() => removeDir(HANDBOOK_COPY.replace(/\/handbook$/, ""), { recursive: true, force: true }));
const built = await buildApp(HANDBOOK_COPY);
const BUNDLE_JSON = readFileSync(`${built.dir}/bundle.json`);

// A release bundle. `record` and `bundleJson` are changed by the test; the
// bundle.json bytes are attached under their hash unless `attach` is false.
// The SBOM is attached and named by the record too, unless `sbom` is false
// (a release from before SBOMs) or `attachSbom` is false (named, not attached).
// title: the schema's, which names the record's folder (null: no schema, so
// the type's last segment, as legible feed publish files it). extraRecord: one
// more release record, of version 2, which no schema names, so it is filed
// under records/release/.
const GOOD_SBOM = {
  bomFormat: "CycloneDX", specVersion: "1.6",
  metadata: { properties: [{ name: "legibleapps:static-files", value: "none" }] },
  components: [
    { type: "library", name: "marked", version: "12.0.0", purl: "pkg:npm/marked@12.0.0", "bom-ref": "pkg:npm/marked@12.0.0" },
    { type: "library", group: "@s", name: "b", version: "1.0.0", purl: "pkg:npm/%40s/b@1.0.0", "bom-ref": "pkg:npm/%40s/b@1.0.0" },
  ],
};
function make({ record = {}, bundleJson = BUNDLE_JSON, attach = true, records = 1, extra = [], title = "software-release", extraRecord = false, sbom = GOOD_SBOM, attachSbom = true } = {}) {
  const sbomBytes = sbom === false ? null : typeof sbom === "string" ? enc.encode(sbom) : sbom instanceof Uint8Array ? sbom : enc.encode(JSON.stringify(sbom));
  const bytes = typeof bundleJson === "string" || bundleJson instanceof Uint8Array ? bundleJson : enc.encode(JSON.stringify(bundleJson));
  const full = {
    $type: RELEASE_TYPE, version: 1, id: "handbook", product: "handbook", release: "1.0", sequence: 1,
    platform: { name: "legible-app", contract: CONTRACT },
    artifact: { sha256: sha(bytes), name: "bundle.json", media_type: "application/vnd.legibleapps.app+json" },
    ...(sbomBytes ? { sbom: { sha256: sha(sbomBytes), name: "sbom.cdx.json", media_type: "application/vnd.cyclonedx+json" } } : {}),
    ...record,
  };
  const b = new BundleBuilder();
  for (let i = 0; i < records; i++) {
    b.add(`r${i}.json`, enc.encode(JSON.stringify({ ...full, id: `${full.id}${i || ""}` })));
  }
  if (attach) b.add("bundle.json", enc.encode(typeof bytes === "string" ? bytes : Buffer.from(bytes).toString()));
  if (sbomBytes && attachSbom) b.add("sbom.cdx.json", sbomBytes);
  if (extraRecord) b.add("r-extra.json", enc.encode(JSON.stringify({ ...full, id: "extra", version: 2 })));
  for (const [name, data] of extra) b.add(name, data);
  // The schema must match the record's own type and version for it to be filed as a release.
  const schema = { ...SCHEMA, $id: `${SCHEMA.$id}#${full.$type}/${full.version}`, properties: { $type: { const: full.$type }, version: { const: full.version } } };
  return Bundle.open(b.finish(title === null ? [] : [{ ...schema, title }]).zip());
}
const none = () => {
  const b = new BundleBuilder();
  b.add("x.json", enc.encode("{}"));
  return Bundle.open(b.finish([SCHEMA]).zip());
};

test("a good release", () => {
  const r = readRelease(make());
  assert.equal(r.record.product, "handbook");
  assert.equal(r.bundleJson.manifest.id, "handbook");
  assert.ok(r.bundleJson.code);
  assert.deepEqual(r.files, []);
  assert.ok(r.sbom.components.some((c) => c.name === "marked"));
});

test("the SBOM's components are npm names with their purls, and its static files are read", () => {
  const r = readRelease(make());
  assert.deepEqual(r.sbom.components.map((c) => [c.name, c.version, c.purl]), [
    ["marked", "12.0.0", "pkg:npm/marked@12.0.0"], ["@s/b", "1.0.0", "pkg:npm/%40s/b@1.0.0"],
  ]);
  assert.equal(r.sbom.staticFiles, "none");
  const lock = { ...GOOD_SBOM, metadata: { properties: [{ name: "legibleapps:static-files", value: "lockfile" }] } };
  assert.equal(readRelease(make({ sbom: lock })).sbom.staticFiles, "lockfile");
  assert.equal(readRelease(make({ sbom: { ...GOOD_SBOM, metadata: undefined } })).sbom.staticFiles, "none");
});

test("an SBOM is required, present, CycloneDX, and not too large", () => {
  assert.throws(() => readRelease(make({ sbom: false })), /^Error: no SBOM$/);
  assert.throws(() => readRelease(make({ attachSbom: false })), /^Error: SBOM not in the bundle$/);
  assert.throws(() => readRelease(make({ sbom: { bomFormat: "SPDX" } })), /^Error: the SBOM is not CycloneDX JSON$/);
  assert.throws(() => readRelease(make({ sbom: "not json" })), /^Error: the SBOM is not CycloneDX JSON$/);
  const big = new Uint8Array(MAX_SBOM_BYTES + 1).fill(32);
  assert.throws(() => readRelease(make({ sbom: big })), /^Error: the SBOM is larger than 2097152 bytes$/);
  const many = (n) => ({ ...GOOD_SBOM, components: Array.from({ length: n }, (_, i) => ({ type: "library", name: `p${i}`, version: "1", purl: `pkg:npm/p${i}@1` })) });
  assert.equal(readRelease(make({ sbom: many(MAX_SBOM_COMPONENTS) })).sbom.components.length, MAX_SBOM_COMPONENTS);
  assert.throws(() => readRelease(make({ sbom: many(MAX_SBOM_COMPONENTS + 1) })), /^Error: the SBOM lists more than 5000 components$/);
});

test("static files named by bundle.json are listed by hash, once each, and left in the bundle", () => {
  const file = enc.encode("<p>hi</p>");
  const h = sha(file);
  const bj = { ...JSON.parse(BUNDLE_JSON), assets: { "index.html": h, "copy.html": h } };
  const bundle = make({ bundleJson: bj, extra: [["index.html", file]] });
  const r = readRelease(bundle);
  assert.deepEqual(r.files, [h]);
  assert.deepEqual(Buffer.from(bundle.file(`files/${h}`)), Buffer.from(file));
});

test("no release record", () => assert.throws(() => readRelease(none()), /no software-release record/));
test("two release records", () => assert.throws(() => readRelease(make({ records: 2 })), /more than one software-release record/));
test("a newer app contract", () =>
  assert.throws(() => readRelease(make({ record: { platform: { name: "legible-app", contract: 2 } } })), /needs app contract 2; this host offers 1/));
test("another platform", () =>
  assert.throws(() => readRelease(make({ record: { platform: { name: "other", contract: 1 } } })), /not a Legible app/));
test("an artifact that is not in the bundle", () =>
  assert.throws(() => readRelease(make({ attach: false })), /artifact not in the bundle/));
test("an asset that is not in the bundle", () => {
  const h = "ab".repeat(32);
  const bj = { ...JSON.parse(BUNDLE_JSON), assets: { "index.html": h } };
  assert.throws(() => readRelease(make({ bundleJson: bj })), new RegExp(`file ${h.slice(0, 12)} not in the bundle`));
});
test("a product that is not the app's id", () =>
  assert.throws(() => readRelease(make({ record: { product: "other", id: "other" } })), /product other is not the app's id handbook/));
test("sequence is a positive integer", () => {
  for (const sequence of [0, 1.5, "2", -1, 2 ** 53])
    assert.throws(() => readRelease(make({ record: { sequence } })), /sequence must be a positive integer/, String(sequence));
});

test("a release record of another version", () =>
  assert.throws(() => readRelease(make({ record: { version: 2 } })), /not a org\.legiblerecords\.software\.release v1 record/));
// The release record is found by its type, in whatever folder the builder
// filed it (legible feed publish packs no schemas: records/release/).
test("a bundle whose only record is another type has no release record", () =>
  assert.throws(() => readRelease(make({ record: { $type: "org.example.other" } })), /no software-release record/));
test("a release record filed under records/release/ reads", () => {
  const r = readRelease(make({ title: null }));
  assert.ok(r.bundleJson.code);
  assert.equal(r.record.product, "handbook");
});
test("two release records in different folders", () => {
  const two = make({ extraRecord: true });
  assert.deepEqual(two.paths().filter((p) => p.startsWith("records/")).map((p) => p.split("/")[1]).sort(), ["release", "software-release"]);
  assert.throws(() => readRelease(two), /more than one software-release record/);
});
test("an id that is not the product", () =>
  assert.throws(() => readRelease(make({ record: { id: "other" } })), /id other is not the product handbook/));
test("a bundle.json that is not an object", () =>
  assert.throws(() => readRelease(make({ bundleJson: "null" })), /bundle\.json is not a JSON object/));

// Authority: what a manifest allows, and what an update adds.
const HANDBOOK = JSON.parse(readFileSync(new URL("apps/handbook/legible-app.json", import.meta.url), "utf8"));
const FETCHER = JSON.parse(readFileSync(new URL("apps/fetcher/legible-app.json", import.meta.url), "utf8"));
const diff = (change, base = HANDBOOK) => authorityDiff(authorityOf(base), authorityOf({ ...structuredClone(base), ...change }));
const emitWith = (type, tier) => HANDBOOK.records.emit.map((e) => (e.type === type ? { type, tier } : e));

test("authorityOf lists what the manifest allows, sorted", () => {
  const a = authorityOf(HANDBOOK);
  assert.deepEqual(a, {
    audience: "staff",
    reads: ["handbook-ack/v1", "handbook-page/v1", "roster/v1"],
    emits: [
      { type: "handbook-ack/v1", tier: "staff" },
      { type: "handbook-page/v1", tier: "signer" },
      { type: "roster/v1", tier: "signer" },
    ],
    streams: [], egress: [], schedule: null, script: false, cpuMs: 1000, scheduledCpuMs: 30000,
  });
  const k = authorityOf(FETCHER);
  assert.equal(k.audience, "signer");
  assert.deepEqual(k.egress, ["vendor"]);
  assert.deepEqual(k.streams, [{ name: "alerts", type: "org.example.vendor.alert", version: 1 }]);
  assert.equal(k.schedule, "1h");
  assert.equal(authorityOf({ id: "x" }).audience, "staff");
});
test("the same manifest adds and removes nothing", () =>
  assert.deepEqual(diff({}), { wider: [], narrower: [] }));
test("a new read", () =>
  assert.deepEqual(diff({ records: { ...HANDBOOK.records, read: [...HANDBOOK.records.read, "roster/v2"] } }),
    { wider: ["Now also reads roster/v2"], narrower: [] }));
test("a removed read", () =>
  assert.deepEqual(diff({ records: { ...HANDBOOK.records, read: ["roster/v1", "handbook-page/v1"] } }),
    { wider: [], narrower: ["No longer reads handbook-ack/v1"] }));
test("an emit tier widened or narrowed", () => {
  assert.deepEqual(diff({ records: { ...HANDBOOK.records, emit: emitWith("handbook-page/v1", "staff") } }),
    { wider: ["Now lets staff create handbook-page/v1 records"], narrower: [] });
  assert.deepEqual(diff({ records: { ...HANDBOOK.records, emit: emitWith("handbook-ack/v1", "signer") } }),
    { wider: [], narrower: ["No longer lets staff create handbook-ack/v1 records"] });
});
test("a new and a removed emit type", () => {
  const more = [...HANDBOOK.records.emit, { type: "x/v1", tier: "signer" }];
  assert.deepEqual(diff({ records: { ...HANDBOOK.records, emit: more } }).wider, ["Now lets signers create x/v1 records"]);
  assert.deepEqual(diff({ records: { ...HANDBOOK.records, emit: HANDBOOK.records.emit.slice(1) } }).narrower,
    ["No longer lets signers create handbook-page/v1 records"]);
});
test("the audience", () => {
  const signerOnly = { ...HANDBOOK, audience: "signer" };
  assert.deepEqual(authorityDiff(authorityOf(signerOnly), authorityOf(HANDBOOK)), { wider: ["Now open to all staff"], narrower: [] });
  assert.deepEqual(authorityDiff(authorityOf(HANDBOOK), authorityOf(signerOnly)), { wider: [], narrower: ["No longer open to all staff"] });
});
test("an egress credential", () => {
  assert.deepEqual(diff({ egress: [{ credential: "vendor" }] }), { wider: ["Now calls out with the credential vendor"], narrower: [] });
  assert.deepEqual(authorityDiff(authorityOf({ ...HANDBOOK, egress: [{ credential: "vendor" }] }), authorityOf(HANDBOOK)),
    { wider: [], narrower: ["No longer calls out with the credential vendor"] });
});
test("script in the browser", () => {
  assert.deepEqual(diff({ assets: { dir: "public" } }), { wider: ["Now runs script in the browser"], narrower: [] });
  assert.deepEqual(authorityDiff(authorityOf({ ...HANDBOOK, assets: {} }), authorityOf(HANDBOOK)).narrower, ["No longer runs script in the browser"]);
});
test("a schedule added, shortened, lengthened or removed", () => {
  assert.deepEqual(diff({ schedule: { every: "15m" } }).wider, ["Now runs every 15m", "Now may use up to 30000 ms of CPU per scheduled run"]);
  const hourly = { ...HANDBOOK, schedule: { every: "1h" } };
  assert.deepEqual(diff({ schedule: { every: "15m" } }, hourly), { wider: ["Now runs every 15m"], narrower: [] });
  assert.deepEqual(diff({ schedule: { every: "1d" } }, hourly), { wider: [], narrower: ["Now runs only every 1d"] });
  assert.deepEqual(diff({ schedule: undefined }, hourly), { wider: [], narrower: ["No longer runs on a schedule"] });
});
test("a stream is wider when its name or type is new", () => {
  const s = (name, type) => ({ streams: [{ name, type, version: 1 }] });
  const base = { ...HANDBOOK, ...s("alerts", "t/a") };
  assert.deepEqual(diff({}, base), { wider: [], narrower: [] });
  assert.deepEqual(diff(s("alerts", "t/b"), base).wider, ["Now publishes the stream alerts (t/b)"]);
  assert.deepEqual(diff(s("other", "t/a"), base).wider, ["Now publishes the stream other (t/a)"]);
  assert.deepEqual(diff({ streams: [] }, base).narrower, ["No longer publishes the stream alerts (t/a)"]);
});
test("the CPU limit", () => {
  assert.deepEqual(diff({ limits: { cpuMs: 2000 } }), { wider: ["Now may use up to 2000 ms of CPU per request"], narrower: [] });
  assert.deepEqual(diff({ limits: { cpuMs: 500 } }), { wider: [], narrower: ["Now may use at most 500 ms of CPU per request"] });
});
test("the CPU limit is the effective one", () => {
  const noLimit = { ...HANDBOOK, limits: undefined };
  assert.deepEqual(diff({ limits: { cpuMs: 2000 } }, noLimit).wider, ["Now may use up to 2000 ms of CPU per request"]);
  assert.deepEqual(diff({ limits: { cpuMs: 1000 } }, noLimit), { wider: [], narrower: [] });
  assert.deepEqual(diff({ limits: { cpuMs: 5000 } }, { ...HANDBOOK, limits: { cpuMs: 9000 } }), { wider: [], narrower: [] });
  assert.equal(authorityOf({ limits: { cpuMs: 9000 } }).cpuMs, 5000);
});
test("the scheduled CPU limit", () => {
  const five = { ...HANDBOOK, schedule: { every: "1h" }, limits: { cpuMs: 1000, scheduledCpuMs: 5000 } };
  assert.deepEqual(diff({ limits: { cpuMs: 1000 } }, five), { wider: ["Now may use up to 30000 ms of CPU per scheduled run"], narrower: [] });
  assert.deepEqual(diff({}, HANDBOOK), { wider: [], narrower: [] });
  assert.deepEqual(diff({ limits: { cpuMs: 1000, scheduledCpuMs: 9000 } }, five).wider, ["Now may use up to 9000 ms of CPU per scheduled run"]);
  assert.deepEqual(diff({ limits: { cpuMs: 1000, scheduledCpuMs: 2000 } }, { ...five, limits: { cpuMs: 1000, scheduledCpuMs: 9000 } }).narrower,
    ["Now may use at most 2000 ms of CPU per scheduled run"]);
  // No schedule, no scheduled run: nothing to report.
  assert.deepEqual(diff({ limits: { cpuMs: 1000, scheduledCpuMs: 2000 } }), { wider: [], narrower: [] });
  assert.ok(!authorityDiff(null, authorityOf(HANDBOOK)).wider.some((x) => /scheduled run/.test(x)));
  assert.ok(authorityDiff(null, authorityOf(FETCHER)).wider.includes("Now may use up to 30000 ms of CPU per scheduled run"));
  // A schedule newly added brings both lines.
  assert.deepEqual(diff({ schedule: { every: "1h" } }).wider, ["Now runs every 1h", "Now may use up to 30000 ms of CPU per scheduled run"]);
});
test("a stream's version is part of its identity", () => {
  const s = (version) => ({ streams: [{ name: "alerts", type: "t/a", version }] });
  assert.deepEqual(diff(s(2), { ...HANDBOOK, ...s(1) }), {
    wider: ["Now publishes the stream alerts (t/a, v2)"], narrower: ["No longer publishes the stream alerts (t/a)"] });
});
test("no earlier release: every grant is wider", () => {
  const d = authorityDiff(null, authorityOf(FETCHER));
  assert.deepEqual(d.narrower, []);
  assert.deepEqual(d.wider, [
    "Now calls out with the credential vendor",
    "Now runs every 1h",
    "Now publishes the stream alerts (org.example.vendor.alert)",
    "Now may use up to 1000 ms of CPU per request",
    "Now may use up to 30000 ms of CPU per scheduled run",
  ]);
  const p = authorityDiff(null, authorityOf(HANDBOOK)).wider;
  assert.ok(p.includes("Now open to all staff") && p.includes("Now also reads roster/v1") && p.includes("Now lets signers create roster/v1 records"));
});

// ---- legible-app release, install and publishers (cli/release.mjs) ----
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { generateKey } from "@legiblerecords/legible";
import { bundleHashOf } from "../cli/lib/bundle.js";
import { FIXTURE_MEDIA_TYPE, packFixtures, packRelease } from "../cli/release.mjs";

const HANDBOOK_DIR = HANDBOOK_COPY;
const CLI = new URL("../cli/legible-app.mjs", import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), "release-cli-"));
after(() => rmSync(work, { recursive: true, force: true }));
// The CLI runs with no saved login and no login in its environment but what a
// test gives it.
process.env.XDG_CONFIG_HOME = join(work, "config");
delete process.env.LEGIBLE_APP_URL;
delete process.env.LEGIBLE_APP_TOKEN;

test("packRelease: a signed release that reads, with the folder's own bundle hash", async () => {
  const { secretKey, keySetEntry } = generateKey("acme.example", "k1");
  const zip = await packRelease({ appDir: HANDBOOK_DIR, secretKey, sequence: 3, release: "Handbook 3", notes: "Notes *here*", source: "https://example.test/p@4be1c2d" });
  const bundle = Bundle.open(zip);
  const pin = { publisher: "acme.example", id: "k1", alg: "ed25519", publicKey: keySetEntry.public_key };
  assert.equal(bundle.verifySignature({ pins: [pin] }).status, "verified");
  assert.deepEqual(bundle.verify().problems, []);
  const { record, bundleJson } = readRelease(bundle);
  assert.equal(record.sequence, 3);
  assert.equal(record.release, "Handbook 3");
  assert.equal(record.body, "Notes *here*");
  assert.deepEqual(record.source, { system: "git", refs: ["https://example.test/p", "4be1c2d"] });
  assert.equal(bundleJson.manifest.bundleHash, built.manifest.bundleHash);
  assert.equal(await bundleHashOf(bundleJson.code, bundleJson.assets), built.manifest.bundleHash);
  bundle.free();
});

test("packRelease: packing twice gives the same manifest.json", async () => {
  const { secretKey } = generateKey("acme.example", "k1");
  const args = { appDir: HANDBOOK_DIR, secretKey, sequence: 1, release: "one" };
  const a = Bundle.open(await packRelease(args));
  const b = Bundle.open(await packRelease(args));
  assert.deepEqual(Buffer.from(a.manifestBytes()), Buffer.from(b.manifestBytes()));
  a.free(); b.free();
});

test("packRelease: the app's fixtures go in, as the record names them", async () => {
  const bundle = Bundle.open(await packRelease({ appDir: HANDBOOK_DIR, sequence: 1, release: "one" }));
  assert.deepEqual(bundle.verify().problems, []);
  const { record } = readRelease(bundle);
  assert.equal(record.fixtures.length, 1);
  const [f] = record.fixtures;
  assert.deepEqual({ ...f, sha256: "" }, { fixture: "small", sha256: "", name: "small.json", media_type: FIXTURE_MEDIA_TYPE });
  const packed = JSON.parse(new TextDecoder().decode(bundle.file(`files/${f.sha256}`)));
  const dir = `${HANDBOOK_DIR}/fixtures/small`;
  assert.deepEqual(packed.people, JSON.parse(readFileSync(`${dir}/people.json`, "utf8")));
  // Records as records.jsonl writes them: the person by sub, id and key only when set.
  const lines = readFileSync(`${dir}/records.jsonl`, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  assert.deepEqual(packed.records, lines);
  bundle.free();
});

// An app folder with only fixtures, for packFixtures, which builds nothing.
function fixtureApp(fixtures) {
  const dir = mkdtempSync(join(work, "app-"));
  for (const [name, { people, records = [] }] of Object.entries(fixtures)) {
    mkdirSync(join(dir, "fixtures", name), { recursive: true });
    writeFileSync(join(dir, "fixtures", name, "people.json"), JSON.stringify(people));
    writeFileSync(join(dir, "fixtures", name, "records.jsonl"), records.map((r) => JSON.stringify(r)).join("\n"));
  }
  return dir;
}
const NOTES = { id: "notes", records: { emit: [{ type: "note/v1", tier: "staff" }] } };
const sam = { sub: "sam", name: "Sam", email: "sam@example.test", tier: "signer" };

test("packFixtures: none without a fixtures folder; every folder, in name order", () => {
  assert.deepEqual(packFixtures(mkdtempSync(join(work, "app-")), NOTES), []);
  const dir = fixtureApp({ zeta: { people: [sam] }, alpha: { people: [sam], records: [{ type: "note/v1", as: "sam", body: { t: 1 }, key: "n1" }] } });
  const packed = packFixtures(dir, NOTES);
  assert.deepEqual(packed.map((f) => [f.fixture, f.people, f.records]), [["alpha", 1, 1], ["zeta", 1, 0]]);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(packed[0].bytes)).records, [{ type: "note/v1", as: "sam", body: { t: 1 }, key: "n1" }]);
});

test("packFixtures: a record of a type the app doesn't emit is refused", () => {
  const dir = fixtureApp({ small: { people: [sam], records: [{ type: "other/v1", as: "sam", body: {} }] } });
  assert.throws(() => packFixtures(dir, NOTES), /fixtures\/small: record 1 is a other\/v1, which notes doesn't emit/);
});

test("packFixtures: an email anywhere in a fixture must be invented", () => {
  assert.doesNotThrow(() => packFixtures(fixtureApp({ s: { people: [{ ...sam, email: "Sam@Example.COM" }] } }), NOTES));
  assert.throws(() => packFixtures(fixtureApp({ s: { people: [{ ...sam, email: "sam@acme.io" }] } }), NOTES),
    /fixtures\/s: sam@acme\.io isn't invented: every email in a fixture is at example\.test or example\.com/);
  const inBody = fixtureApp({ s: { people: [sam], records: [{ type: "note/v1", as: "sam", body: { text: "write to ceo@client.co.uk" } }] } });
  assert.throws(() => packFixtures(inBody, NOTES), /ceo@client\.co\.uk isn't invented/);
  // A name under one is reserved too; a name that merely contains one is someone's.
  assert.doesNotThrow(() => packFixtures(fixtureApp({ s: { people: [{ ...sam, email: "a@mail.example.test" }] } }), NOTES));
  assert.throws(() => packFixtures(fixtureApp({ s: { people: [{ ...sam, email: "a@example.com.evil.io" }] } }), NOTES), /a@example\.com\.evil\.io isn't invented/);
  assert.throws(() => packFixtures(fixtureApp({ s: { people: [{ ...sam, email: "a@notexample.com" }] } }), NOTES), /a@notexample\.com isn't invented/);
});

test("packFixtures: a fixture's name is lowercase letters, digits and single hyphens", () => {
  assert.throws(() => packFixtures(fixtureApp({ Big_One: { people: [sam] } }), NOTES), /fixtures\/Big_One: a fixture's name is/);
});

test("packRelease: no key leaves it unsigned", async () => {
  const bundle = Bundle.open(await packRelease({ appDir: HANDBOOK_DIR, sequence: 1, release: "one" }));
  assert.equal(bundle.signature(), undefined);
  bundle.free();
});

// OSV is never reached from a test: the CLI's check is pointed at a port nothing listens on
// (a sync spawn can't share an event loop with a mock), so it answers "couldn't check".
const NO_OSV = { ...process.env, LEGIBLE_APP_OSV_URL: "http://127.0.0.1:1" };
function cli(...args) {
  try {
    return { code: 0, out: execFileSync("node", [CLI, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: NO_OSV }) };
  } catch (e) { return { code: e.status, out: String(e.stdout), err: String(e.stderr) }; }
}

const PACKAGES = JSON.parse(readFileSync(`${built.dir}/sbom.cdx.json`, "utf8")).components.length;

test("legible-app release: writes the zip, prints a line and one per fixture, refuses a key others can read", () => {
  const { secretKey } = generateKey("acme.example", "k1");
  const key = join(work, "key.json");
  writeFileSync(key, secretKey, { mode: 0o600 });
  const notes = join(work, "notes.md");
  writeFileSync(notes, "Changes\n");
  const zip = join(work, "p.zip");
  const r = cli("release", HANDBOOK_DIR, "--key", key, "--sequence", "2", "--release", "Two", "--notes", notes, "--source", "https://example.test/p@abc1234", "-o", zip);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), `${zip}: acme.example/handbook Two (sequence 2), bundle ${built.manifest.bundleHash.slice(0, 12)}\n  ${PACKAGES} packages; couldn't check for known vulnerabilities\n  fixture small: 3 people, 4 records`);
  const bundle = Bundle.open(readFileSync(zip));
  assert.equal(readRelease(bundle).record.body, "Changes\n");
  bundle.free();
  chmodSync(key, 0o644);
  const bad = cli("release", HANDBOOK_DIR, "--key", key, "--sequence", "2", "--release", "Two", "-o", join(work, "x.zip"));
  assert.notEqual(bad.code, 0);
  assert.match(bad.err, /key\.json is readable by others/);
  assert.equal(existsSync(join(work, "x.zip")), false);
});

test("legible-app install and publishers: the requests, with the login token", async () => {
  const seen = [];
  const PUB = generateKey("acme.example", "k1").keySetEntry.public_key;
  const PUB2 = generateKey("acme.example", "k2").keySetEntry.public_key;
  const srv = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers["content-type"], body: Buffer.concat(chunks) });
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/api/releases") res.end(JSON.stringify({ id: "r1", publisher: "acme.example", product: "handbook", sequence: 2, url: "/releases/r1", wider: ["Now open to all staff"] }));
    else if (req.method === "GET") res.end(JSON.stringify([{ domain: "acme.example", keys: [{ id: "k1", publicKey: PUB }], setAt: 0 }]));
    else res.end(JSON.stringify({ domain: "acme.example" }));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const run = (...a) => new Promise((resolve) => execFile("node", [CLI, ...a, "--url", url, "--token", "tok"], (err, out, e) => resolve({ code: err ? 1 : 0, out, err: e })));
  try {
    const zip = join(work, "i.zip");
    writeFileSync(zip, "zipbytes");
    const i = await run("install", zip);
    assert.equal(i.code, 0, i.err);
    assert.deepEqual(seen[0], { method: "POST", url: "/api/releases", auth: "Bearer tok", type: "application/zip", body: Buffer.from("zipbytes") });
    assert.ok(i.out.includes(`${url}/releases/r1`), i.out);
    assert.match(i.out, /Now open to all staff/);

    const pin = await run("publishers", "pin", `acme.example/k1=${PUB}`);
    assert.equal(pin.code, 0, pin.err);
    // It reads what is pinned first, since PUT replaces it, and keeps the other keys.
    assert.equal(seen[1].method, "GET");
    assert.equal(seen[2].method, "PUT");
    assert.equal(seen[2].url, "/api/publishers/acme.example");
    assert.deepEqual(JSON.parse(seen[2].body), { keys: [{ id: "k1", publicKey: PUB }] });
    const second = await run("publishers", "pin", `acme.example/k2=${PUB2}`);
    assert.equal(second.code, 0, second.err);
    assert.deepEqual(JSON.parse(seen[4].body).keys.map((k) => k.id), ["k1", "k2"]);
    const list = await run("publishers", "list");
    assert.match(list.out, new RegExp(`acme\\.example/k1=${PUB}`));
    const rm = await run("publishers", "remove", "acme.example");
    assert.equal(seen[6].method, "DELETE");
    assert.equal(seen[6].url, "/api/publishers/acme.example");
    assert.equal(rm.code, 0, rm.err);
    const badPin = await run("publishers", "pin", "nonsense");
    assert.notEqual(badPin.code, 0);
  } finally { srv.close(); }
});

test("legible-app release: --source is URL@COMMIT, the commit 7 to 40 hex characters", () => {
  const { secretKey } = generateKey("acme.example", "k1");
  const key = join(work, "key-source.json");
  writeFileSync(key, secretKey, { mode: 0o600 });
  for (const source of ["https://example.test/p", "https://example.test/p@abc", "https://example.test/p@main", `https://example.test/p@${"a".repeat(41)}`, "@abc1234"]) {
    const zip = join(work, "s.zip");
    const r = cli("release", HANDBOOK_DIR, "--key", key, "--sequence", "2", "--release", "Two", "--source", source, "-o", zip);
    assert.notEqual(r.code, 0, source);
    assert.match(r.err, /--source must be URL@COMMIT, the commit 7 to 40 hex characters/, source);
    assert.equal(existsSync(zip), false, source);
  }
  const ok = cli("release", HANDBOOK_DIR, "--key", key, "--sequence", "2", "--release", "Two", "--source", `https://example.test/p@${"0123456789abcdef".repeat(2)}01234567`, "-o", join(work, "s40.zip"));
  assert.equal(ok.code, 0, ok.err);
});

test("legible-app publishers pin: another key under an id already pinned needs --replace", async () => {
  const seen = [];
  const PUB = generateKey("acme.example", "k1").keySetEntry.public_key;
  const NEW = generateKey("acme.example", "k1").keySetEntry.public_key;
  const srv = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    seen.push({ method: req.method, url: req.url, body: Buffer.concat(chunks) });
    res.writeHead(200, { "content-type": "application/json" });
    if (req.method === "GET") res.end(JSON.stringify([{ domain: "acme.example", keys: [{ id: "k1", publicKey: PUB }], setAt: 0 }]));
    else res.end(JSON.stringify({ domain: "acme.example" }));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const run = (...a) => new Promise((resolve) => execFile("node", [CLI, ...a, "--url", url, "--token", "tok"], (err, out, e) => resolve({ code: err ? 1 : 0, out, err: e })));
  try {
    const same = await run("publishers", "pin", `acme.example/k1=${PUB}`);
    assert.equal(same.code, 0, same.err);
    seen.length = 0;
    const refused = await run("publishers", "pin", `acme.example/k1=${NEW}`);
    assert.notEqual(refused.code, 0);
    assert.match(refused.err, /acme\.example\/k1 is pinned to another key; to replace it, add --replace/);
    assert.deepEqual(seen.map((r) => r.method), ["GET"], "nothing is sent");
    const replaced = await run("publishers", "pin", `acme.example/k1=${NEW}`, "--replace");
    assert.equal(replaced.code, 0, replaced.err);
    assert.equal(replaced.out.trim(), `replaced acme.example/k1 (was ${PUB})`);
    assert.deepEqual(JSON.parse(seen.at(-1).body), { keys: [{ id: "k1", publicKey: NEW }] });
  } finally { srv.close(); }
});

test("keyFileInfo: the publisher, id and public key of a key file", async () => {
  const { keyFileInfo } = await import("../cli/release.mjs");
  const { secretKey, keySetEntry } = generateKey("acme.example", "k1");
  assert.deepEqual(keyFileInfo(secretKey), { publisher: "acme.example", id: "k1", publicKey: keySetEntry.public_key });
  assert.throws(() => keyFileInfo(enc.encode("{}")), /isn't a Legible Records secret key/);
  assert.throws(() => keyFileInfo(enc.encode("not json")), /isn't a Legible Records secret key/);
});

// A stand-in host for publish: pinned publishers, releases and apps as
// given; it records every request and answers an upload as a host does.
async function standIn({ pinned = [], releases = [], apps = [] } = {}) {
  const seen = [];
  const srv = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/api/publishers") return res.end(JSON.stringify(pinned));
    if (req.url === "/api/apps") return res.end(JSON.stringify(apps));
    if (req.url === "/api/releases" && req.method === "GET") return res.end(JSON.stringify(releases));
    if (req.url === "/api/releases") {
      const b = Bundle.open(body);
      const { record } = readRelease(b);
      const by = b.signedBy();
      b.free();
      return res.end(JSON.stringify({ id: "r9", publisher: by.publisher, product: record.product, sequence: record.sequence, url: "/releases/r9", wider: [] }));
    }
    res.end(JSON.stringify({ domain: "acme.example" }));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const run = (...a) => new Promise((resolve) => execFile("node", [CLI, ...a, "--url", url, "--token", "tok"], (err, out, e) => resolve({ code: err ? 1 : 0, out, err: e })));
  return { seen, url, run, close: () => srv.close() };
}
const keyFile = (name, publisher = "acme.example", id = "k1") => {
  const k = generateKey(publisher, id);
  const file = join(work, name);
  writeFileSync(file, k.secretKey, { mode: 0o600 });
  return { file, publicKey: k.keySetEntry.public_key };
};
const uploaded = (seen) => {
  const up = seen.find((r) => r.method === "POST" && r.url === "/api/releases");
  const b = Bundle.open(up.body);
  const out = { record: readRelease(b).record, by: b.signedBy(), auth: up.auth };
  b.free();
  return out;
};

test("legible-app publish: a first release pins the new publisher, then uploads sequence 1 named by the manifest", async () => {
  const key = keyFile("pub-first.json");
  const s = await standIn();
  try {
    const r = await s.run("publish", HANDBOOK_DIR, "--key", key.file);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(s.seen.map((q) => `${q.method} ${q.url}`),
      ["GET /api/publishers", "GET /api/releases", "GET /api/apps", "PUT /api/publishers/acme.example", "POST /api/releases"]);
    assert.deepEqual(JSON.parse(s.seen[3].body), { keys: [{ id: "k1", publicKey: key.publicKey }] });
    const { record, by, auth } = uploaded(s.seen);
    assert.equal(auth, "Bearer tok");
    assert.deepEqual(by, { key: "k1", publisher: "acme.example" });
    assert.equal(record.sequence, 1);
    assert.equal(record.release, `Handbook ${built.manifest.version}`);
    assert.match(r.out, /^acme\.example\/handbook Handbook \d+ \(sequence 1\)$/m);
    assert.match(r.out, /pinned acme\.example\/k1=/);
    assert.ok(r.out.includes(`${s.url}/releases/r9`), r.out);
  } finally { s.close(); }
});

test("legible-app publish: with the key pinned, the next sequence above every release and the installed app; nothing pinned again", async () => {
  const key = keyFile("pub-next.json");
  const s = await standIn({
    pinned: [{ domain: "acme.example", keys: [{ id: "k1", publicKey: key.publicKey }], setAt: 0 }],
    releases: [
      { publisher: "acme.example", product: "handbook", sequence: 4 },
      { publisher: "other.example", product: "handbook", sequence: 40 },
      { publisher: "acme.example", product: "notes", sequence: 30 },
    ],
    apps: [{ id: "handbook", publisher: "acme.example", sequence: 6 }],
  });
  try {
    const notes = join(work, "pub-notes.md");
    writeFileSync(notes, "Fixed a thing\n");
    const out = join(work, "pub-next.zip");
    const r = await s.run("publish", HANDBOOK_DIR, "--key", key.file, "--release", "Spring", "--notes", notes, "-o", out);
    assert.equal(r.code, 0, r.err);
    assert.ok(!s.seen.some((q) => q.method === "PUT"), "nothing pinned");
    const { record } = uploaded(s.seen);
    assert.equal(record.sequence, 7);
    assert.equal(record.release, "Spring");
    assert.equal(record.body, "Fixed a thing\n");
    assert.deepEqual(readFileSync(out), s.seen.at(-1).body, "-o keeps what was uploaded");
  } finally { s.close(); }
});

test("legible-app publish: --sequence is used as given", async () => {
  const key = keyFile("pub-seq.json");
  const s = await standIn({ pinned: [{ domain: "acme.example", keys: [{ id: "k1", publicKey: key.publicKey }], setAt: 0 }] });
  try {
    const r = await s.run("publish", HANDBOOK_DIR, "--key", key.file, "--sequence", "12");
    assert.equal(r.code, 0, r.err);
    assert.equal(uploaded(s.seen).record.sequence, 12);
    assert.ok(!s.seen.some((q) => q.url === "/api/releases" && q.method === "GET"));
    const bad = await s.run("publish", HANDBOOK_DIR, "--key", key.file, "--sequence", "0");
    assert.match(bad.err, /--sequence must be a positive integer/);
  } finally { s.close(); }
});

test("legible-app publish: a publisher pinned with other keys, or this id with another key, is refused before anything is sent", async () => {
  const key = keyFile("pub-refused.json");
  const other = generateKey("acme.example", "k0").keySetEntry.public_key;
  for (const [keys, says] of [
    [[{ id: "k0", publicKey: other }], /acme\.example is pinned with other keys \(k0\), not k1\. To trust this one too: legible-app publishers pin acme\.example\/k1=/],
    [[{ id: "k1", publicKey: other }], /acme\.example\/k1 is pinned to another key, not this key file's\. If you rotated it, pin the new one: .* --replace/],
  ]) {
    const s = await standIn({ pinned: [{ domain: "acme.example", keys, setAt: 0 }] });
    try {
      const r = await s.run("publish", HANDBOOK_DIR, "--key", key.file);
      assert.notEqual(r.code, 0);
      assert.match(r.err, says);
      assert.deepEqual(s.seen.map((q) => `${q.method} ${q.url}`), ["GET /api/publishers"]);
    } finally { s.close(); }
  }
});

test("legible-app publish: needs a login, and a key file only its owner can read", async () => {
  const key = keyFile("pub-open.json");
  const noLogin = cli("publish", HANDBOOK_DIR, "--key", key.file, "--url", "http://127.0.0.1:1");
  assert.match(noLogin.err, /legible-app publish needs a login: run legible-app login --url/);
  chmodSync(key.file, 0o644);
  const s = await standIn();
  try {
    const r = await s.run("publish", HANDBOOK_DIR, "--key", key.file);
    assert.match(r.err, /pub-open\.json is readable by others/);
    assert.deepEqual(s.seen, []);
  } finally { s.close(); }
});
