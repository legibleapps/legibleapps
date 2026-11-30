// The CLI's OSV client (cli/lib/osv.js) against the mock OSV: what it asks, what it makes of the
// answers, and that every kind of failure is one `ok: false` with no list.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { checkPackages, cvss3Score, severityOf } from "../cli/lib/osv.js";
import { startMockOsv } from "./mock-osv.mjs";

let mock;
const control = (body) => fetch(`${mock.base}/__mock`, { method: "POST", body: JSON.stringify(body) });
const seen = async () => (await (await fetch(`${mock.base}/__mock`)).json()).requests;

before(async () => { mock = await startMockOsv(0); });
after(() => mock.close());
beforeEach(() => control({ reset: true }));

const vuln = (id, extra = {}) => ({
  id, aliases: [], summary: `Invented ${id}`, database_specific: { severity: "HIGH" },
  affected: [{ package: { ecosystem: "npm", name: "marked" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "15.0.7" }] }] }],
  ...extra,
});

describe("cvss3Score", () => {
  test("the published base scores", () => {
    assert.equal(cvss3Score("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H"), 9.8);
    assert.equal(cvss3Score("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H"), 7.5);
    assert.equal(cvss3Score("CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N"), 6.1);
    assert.equal(cvss3Score("CVSS:3.0/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N"), 0);
  });
  test("not a vector", () => {
    assert.equal(cvss3Score("nonsense"), null);
    assert.equal(cvss3Score("CVSS:3.1/AV:N/AC:L"), null);
    assert.equal(cvss3Score(undefined), null);
  });
});

describe("severityOf", () => {
  test("the database's word first, then the vector", () => {
    assert.equal(severityOf({ database_specific: { severity: "MODERATE" } }), "moderate");
    assert.equal(severityOf({ database_specific: { severity: "weird" }, severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H" }] }), "critical");
    assert.equal(severityOf({ severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N" }] }), "moderate");
    assert.equal(severityOf({ severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H" }] }), "high");
    assert.equal(severityOf({ severity: [{ type: "CVSS_V2", score: "x" }] }), "unknown");
    assert.equal(severityOf({}), "unknown");
  });
  test("names of Object's own properties are not severities or metrics", () => {
    assert.equal(severityOf({ database_specific: { severity: "constructor" } }), "unknown");
    assert.equal(severityOf({ database_specific: { severity: "toString" } }), "unknown");
    assert.equal(cvss3Score("CVSS:3.1/AV:toString/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H"), null);
    assert.equal(cvss3Score("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:constructor/I:H/A:H"), null);
  });
});

describe("checkPackages", () => {
  test("one advisory, with its fix", async () => {
    await control({ vulns: { "pkg:npm/marked": [vuln("GHSA-aaaa-bbbb-cccc", { aliases: ["CVE-2026-1234"] })] } });
    const c = await checkPackages(["pkg:npm/marked@15.0.0"], { url: mock.base });
    assert.equal(c.ok, true);
    assert.ok(!Number.isNaN(Date.parse(c.checkedAt)));
    assert.deepEqual(c.advisories, [{
      id: "GHSA-aaaa-bbbb-cccc", aliases: ["CVE-2026-1234"], summary: "Invented GHSA-aaaa-bbbb-cccc", severity: "high",
      package: "marked", version: "15.0.0", fixed: "15.0.7", detail: true,
    }]);
    const reqs = await seen();
    assert.deepEqual(reqs.map((r) => `${r.method} ${r.path}`), ["POST /v1/querybatch", "GET /v1/vulns/GHSA-aaaa-bbbb-cccc"]);
    assert.deepEqual(reqs[0].body, { queries: [{ package: { purl: "pkg:npm/marked@15.0.0" } }] });
  });

  test("a scoped package is named decoded, and sorting is severity, package, id", async () => {
    const scoped = (id, severity) => ({ id, database_specific: { severity }, affected: [{ package: { purl: "pkg:npm/%40s/lib" }, ranges: [{ type: "SEMVER", events: [{ fixed: "2.0.0" }] }] }] });
    await control({ vulns: {
      "pkg:npm/%40s/lib": [scoped("GHSA-2", "LOW"), scoped("GHSA-1", "CRITICAL")],
      "pkg:npm/marked": [vuln("GHSA-3")],
    } });
    const c = await checkPackages(["pkg:npm/marked@1.0.0", "pkg:npm/%40s/lib@1.0.0"], { url: mock.base });
    assert.deepEqual(c.advisories.map((a) => [a.id, a.package, a.severity, a.fixed]), [
      ["GHSA-1", "@s/lib", "critical", "2.0.0"], ["GHSA-3", "marked", "high", "15.0.7"], ["GHSA-2", "@s/lib", "low", "2.0.0"],
    ]);
  });

  test("the fix is the one from the range the installed version is in", async () => {
    const next = vuln("GHSA-next", { affected: [{ package: { ecosystem: "npm", name: "next" }, ranges: [
      { type: "SEMVER", events: [{ introduced: "0" }, { fixed: "13.5.7" }] },
      { type: "SEMVER", events: [{ introduced: "14.0.0" }, { fixed: "14.2.10" }] },
    ] }] });
    await control({ vulns: { "pkg:npm/next": [next] } });
    const c = await checkPackages(["pkg:npm/next@14.1.0", "pkg:npm/next@13.0.0", "pkg:npm/next@14.2.10", "pkg:npm/next@13.5.7"], { url: mock.base });
    assert.deepEqual(c.advisories.map((a) => [a.version, a.fixed]), [["14.1.0", "14.2.10"], ["13.0.0", "13.5.7"], ["14.2.10", null], ["13.5.7", null]]);
  });

  test("versions compare by number, and a prerelease comes before its release", async () => {
    const ranged = vuln("GHSA-pre", { affected: [{ package: { ecosystem: "npm", name: "marked" }, ranges: [
      { type: "SEMVER", events: [{ introduced: "2.0.0-rc.1" }, { fixed: "2.10.0" }] },
    ] }] });
    await control({ vulns: { "pkg:npm/marked": [ranged] } });
    const c = await checkPackages(["pkg:npm/marked@2.9.0", "pkg:npm/marked@2.0.0-rc.2", "pkg:npm/marked@2.0.0-beta", "pkg:npm/marked@2.10.0-rc.1"], { url: mock.base });
    assert.deepEqual(c.advisories.map((a) => [a.version, a.fixed]), [["2.9.0", "2.10.0"], ["2.0.0-rc.2", "2.10.0"], ["2.0.0-beta", null], ["2.10.0-rc.1", "2.10.0"]]);
  });

  test("versions a vuln lists decide whether it matches", async () => {
    await control({ vulns: { "pkg:npm/marked": [vuln("GHSA-v", { affected: [{ package: { ecosystem: "npm", name: "marked" }, versions: ["1.0.0"] }] })] } });
    const c = await checkPackages(["pkg:npm/marked@1.0.0", "pkg:npm/marked@2.0.0"], { url: mock.base });
    assert.deepEqual(c.advisories.map((a) => [a.id, a.version, a.fixed]), [["GHSA-v", "1.0.0", null]]);
  });

  test("1,001 purls are two batches; 5,001 are refused without asking", async () => {
    const purls = (n) => Array.from({ length: n }, (_, k) => `pkg:npm/lib-${k}@1.0.0`);
    const c = await checkPackages(purls(1001), { url: mock.base });
    assert.equal(c.ok, true);
    const reqs = await seen();
    assert.deepEqual(reqs.map((r) => r.body.queries.length), [1000, 1]);
    await control({ reset: true });
    const big = await checkPackages(purls(5001), { url: mock.base });
    assert.equal(big.ok, false);
    assert.deepEqual(big.advisories, []);
    assert.deepEqual(await seen(), []);
  });

  test("51 distinct ids fetch 50 details; the 51st has none", async () => {
    const vulns = Array.from({ length: 51 }, (_, k) => vuln(`GHSA-${String(k).padStart(3, "0")}`));
    await control({ vulns: { "pkg:npm/marked": vulns } });
    const c = await checkPackages(["pkg:npm/marked@1.0.0"], { url: mock.base });
    assert.equal(c.ok, true);
    assert.equal(c.advisories.length, 51);
    assert.equal((await seen()).filter((r) => r.path.startsWith("/v1/vulns/")).length, 50);
    const bare = c.advisories.filter((a) => !a.detail);
    assert.deepEqual(bare, [{ id: "GHSA-050", aliases: [], summary: null, severity: "unknown", package: "marked", version: "1.0.0", fixed: null, detail: false }]);
  });

  const failing = async (label, setup, opts = {}) => {
    await control({ vulns: { "pkg:npm/marked": [vuln("GHSA-x")] } });
    await setup?.();
    const c = await checkPackages(["pkg:npm/marked@1.0.0"], { url: mock.base, ...opts });
    assert.equal(c.ok, false, label);
    assert.deepEqual(c.advisories, [], label);
    assert.ok(!Number.isNaN(Date.parse(c.checkedAt)), label);
  };

  test("every failure is ok: false and no list", async () => {
    await failing("down", () => control({ down: true }));
    await failing("garbage", () => control({ garbage: true }));
    await failing("slow", () => control({ delayMs: 1000 }), { timeoutMs: 200 });
    await failing("wrong length", () => control({ shortResults: true }));
    await failing("404", () => control({ vulns: { "pkg:npm/marked": [vuln("GHSA-x")] }, missing: ["GHSA-x"] }));
    await failing("refused", null, { url: "http://127.0.0.1:1" });
    await failing("fetch throws", null, { fetch: () => { throw new Error("boom"); } });
  });

  test("no npm purl with a version means no request", async () => {
    for (const purls of [["pkg:github/acme/x@1.0.0"], ["pkg:npm/marked"], [undefined, 5, null, {}], []]) {
      const c = await checkPackages(purls, { url: mock.base });
      assert.equal(c.ok, true);
      assert.deepEqual(c.advisories, []);
    }
    assert.deepEqual(await seen(), []);
    assert.equal((await checkPackages("nope", { url: mock.base })).ok, false);
  });
});
