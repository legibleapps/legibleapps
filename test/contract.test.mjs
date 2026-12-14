// The app contract, the runtime profiles and the conformance cases stay in
// step: every guarantee names its cases (or says it has none yet), every case
// it names exists, and every case is named by some guarantee
// (spec/app-contract.md § Guarantees, and each profile's in
// spec/runtime-profiles.md). A profile's cases, and only they, require it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { namedCases, readProfiles } from "../conformance/profiles.mjs";

const ROOT = new URL("..", import.meta.url);
const contract = readFileSync(new URL("spec/app-contract.md", ROOT), "utf8");
const caseFiles = readdirSync(new URL("conformance/cases/", ROOT)).filter((f) => f.endsWith(".json"));

// The rows of the Guarantees table: | guarantee | enforced in | cases |
function guaranteeRows() {
  const section = contract.split(/^## Guarantees$/m)[1]?.split(/^## /m)[0];
  assert.ok(section, "spec/app-contract.md has a ## Guarantees section");
  return section.split("\n").filter((l) => l.startsWith("| ") && !/^\|\s*-/.test(l) && !l.startsWith("| Guarantee "))
    .map((l) => l.slice(1, -1).split(" | ").map((c) => c.trim()));
}

const named = namedCases;
const profiles = readProfiles();
// Each profile guarantee as a row like the contract's: [guarantee, cases].
const profileRows = () => [...profiles.values()].flatMap((p) => p.guarantees.map((g) => [g.text, g.cell]));
const readCase = (id) => JSON.parse(readFileSync(new URL(`conformance/cases/${id}.json`, ROOT), "utf8"));

test("every guarantee names its cases, or says it has none yet", () => {
  const rows = [...guaranteeRows(), ...profileRows()];
  assert.ok(rows.length > 0, "the table has rows");
  // A profile's guarantee may be checked by review instead ("*by review*"):
  // one no case can see from outside. An app's guarantee may not.
  const reviewed = new Set(profileRows().filter((r) => r.at(-1) === "*by review*").map((r) => r[0]));
  for (const row of rows) {
    const cases = row.at(-1);
    assert.ok(named(cases).length > 0 || cases === "*not yet a case*" || reviewed.has(row[0]), `"${row[0].slice(0, 60)}…" names no case`);
  }
});

test("every case a guarantee names exists, and is the case its link says", () => {
  for (const row of [...guaranteeRows(), ...profileRows()]) {
    for (const id of named(row.at(-1))) {
      assert.ok(caseFiles.includes(`${id}.json`), `conformance/cases/${id}.json doesn't exist`);
      assert.match(row.at(-1), new RegExp(`\\[${id}\\]\\(`), `${id} is linked under another name`);
    }
  }
});

test("every case is named by a guarantee", () => {
  const all = new Set([...guaranteeRows(), ...profileRows()].flatMap((row) => named(row.at(-1))));
  for (const f of caseFiles) assert.ok(all.has(f.replace(/\.json$/, "")), `no guarantee names conformance/cases/${f}`);
});

test("every profile is defined once, with its guarantees", () => {
  assert.ok(profiles.size > 0, "spec/runtime-profiles.md defines a profile");
  for (const [name, p] of profiles) {
    assert.ok(p.guarantees.length > 0, `${name} has a ### Guarantees table`);
    for (const param of p.params) assert.match(param, /^[a-z][A-Za-z0-9]*$/, `${name}: parameter "${param}" is a plain name`);
    for (const other of p.with) assert.ok(profiles.has(other), `${name} is claimed only with ${other}, which isn't a profile`);
  }
});

test("a profile's cases require it, and the contract's require nothing", () => {
  for (const row of guaranteeRows()) {
    for (const id of named(row.at(-1))) assert.equal(readCase(id).requires, undefined, `${id} is the app contract's, so every runtime runs it: it requires no profile`);
  }
  for (const [name, p] of profiles) {
    for (const id of p.guarantees.flatMap((g) => g.cases)) {
      assert.ok(readCase(id).requires?.includes(name), `${id} checks ${name}, so it requires it`);
    }
  }
});

test("every case is well formed", () => {
  for (const f of caseFiles) {
    const c = JSON.parse(readFileSync(new URL(`conformance/cases/${f}`, ROOT), "utf8"));
    assert.equal(`${c.id}.json`, f, `${f}: its id is its file's name`);
    assert.ok(typeof c.title === "string" && c.title, `${f}: has a title`);
    assert.ok(Array.isArray(c.steps) && c.steps.length, `${f}: has steps`);
    if (c.requires !== undefined) {
      assert.ok(Array.isArray(c.requires) && c.requires.length, `${f}: requires is a list of profiles`);
      for (const r of c.requires) assert.ok(profiles.has(r), `${f}: requires "${r}", which spec/runtime-profiles.md doesn't define`);
    }
    // unless: the profiles the case is for a runtime without, so it runs
    // only where none is claimed (a contract case: typst-unavailable).
    if (c.unless !== undefined) {
      assert.ok(Array.isArray(c.unless) && c.unless.length, `${f}: unless is a list of profiles`);
      for (const r of c.unless) assert.ok(profiles.has(r), `${f}: unless "${r}", which spec/runtime-profiles.md doesn't define`);
      for (const r of c.unless) assert.ok(!(c.requires ?? []).includes(r), `${f}: both requires and is unless ${r}`);
    }
    // {param:<name>} is a parameter of a profile the case requires.
    const params = new Set((c.requires ?? []).flatMap((r) => profiles.get(r)?.params ?? []));
    for (const [, param] of JSON.stringify(c.steps).matchAll(/\{param:([^}]*)\}/g)) {
      assert.ok(params.has(param), `${f}: {param:${param}} is no parameter of a profile it requires`);
    }
    // A time bound may be { param, times, plus }: a number, or that.
    for (const s of c.steps) {
      for (const k of ["minSeconds", "maxSeconds"]) {
        const b = s.expect?.[k];
        if (b === undefined || typeof b === "number") continue;
        assert.ok(b && typeof b === "object" && params.has(b.param), `${f}: ${k} names no parameter of a profile it requires`);
        assert.ok(Object.keys(b).every((x) => ["param", "times", "plus"].includes(x)), `${f}: ${k} is { param, times, plus }`);
        assert.ok(["times", "plus"].every((x) => b[x] === undefined || typeof b[x] === "number"), `${f}: ${k}'s times and plus are numbers`);
      }
    }
    for (const s of c.steps) {
      if (s.browser !== undefined) {
        assert.ok(typeof s.browser === "string" && s.browser.startsWith("/"), `${f}: a browser step opens a path`);
        assert.ok(s.expect && Object.keys(s.expect).length, `${f}: every browser step expects something`);
        continue;
      }
      if (s.await !== undefined) {
        assert.ok(c.steps.some((o) => o.background === s.await), `${f}: awaits "${s.await}", which no step runs in the background`);
        continue;
      }
      if (s.action !== undefined) {
        assert.ok(["runSchedule", "setCredential", "install", "crash", "loseNode", "scanAtRest", "scanLogs", "scanAnswers", "scanOffNode", "tamperOffNode", "enableNativeApps", "disableNativeApps", "enrollmentToken", "revokeEnrollmentToken", "revokeNativeApp", "signOutEverywhere", "exchangeSession", "cliDeploy", "subject"].includes(s.action), `${f}: no action "${s.action}"`);
        // Signing out, and trading a host session for an app's, name a person; the trade says what it expects.
        if (s.action === "cliDeploy") {
          assert.ok(typeof s.appDir === "string" && typeof s.token === "string", `${f}: cliDeploy names appDir and token`);
          assert.ok(s.tamper === undefined || ["dropFile", "alterFile"].includes(s.tamper), `${f}: no tamper "${s.tamper}"`);
        }
        if (["signOutEverywhere", "exchangeSession"].includes(s.action)) assert.ok(["alice", "sam", "gail"].includes(s.who), `${f}: ${s.action} names who`);
        if (s.action === "subject") {
          assert.ok(["alice", "sam", "gail", "gus", "otto"].includes(s.who) && /^[a-z][a-z0-9-]*$/.test(s.saveAs ?? ""), `${f}: subject names who, and saveAs`);
          assert.ok((c.requires ?? []).includes("archive/1"), `${f}: a subject action is archive/1's`);
        }
        if (s.action === "exchangeSession") assert.equal(typeof s.expect?.session, "boolean", `${f}: exchangeSession expects a session or none`);
        if (s.priorSession !== undefined) assert.ok(c.steps.slice(0, c.steps.indexOf(s)).some((o) => o.action === "signOutEverywhere" && o.who === s.who), `${f}: priorSession comes after ${s.who} signs out everywhere`);
        continue;
      }
      // An enroll step's path is the runner's, and a replay's the request it repeats (native-apps/1).
      if (s.enroll !== undefined) {
        assert.ok(["token", "code"].includes(s.enroll.via), `${f}: an enroll step's via is token or code`);
        assert.match(s.enroll.key ?? "", /^[a-z][a-z0-9-]*$/, `${f}: an enroll step names its key`);
        assert.equal(s.path, undefined, `${f}: an enroll step has no path`);
        if (s.enroll.proof !== undefined) assert.ok(["wrong", "p256", "mldsa65", "none"].includes(s.enroll.proof), `${f}: no proof "${s.enroll.proof}"`);
        if (s.enroll.shares !== undefined) {
          assert.ok(["p256", "mlDsa65"].includes(s.enroll.shares.half), `${f}: shares.half is p256 or mlDsa65`);
          assert.match(s.enroll.shares.from ?? "", /^[a-z][a-z0-9-]*$/, `${f}: shares names the key it takes a half from`);
        }
      } else if (s.replay !== undefined) {
        assert.equal(s.path, undefined, `${f}: a replay has no path`);
      } else {
        assert.ok(typeof s.path === "string" && s.path.startsWith("/"), `${f}: every request step has a path`);
      }
      if (s.native !== undefined) {
        const n = typeof s.native === "string" ? { key: s.native } : s.native;
        assert.match(n.key ?? "", /^[a-z][a-z0-9-]*$/, `${f}: a signed step names its key`);
        if (n.tamper !== undefined) assert.ok(["skew", "body", "unenrolled", "p256", "mldsa65"].includes(n.tamper), `${f}: no tamper "${n.tamper}"`);
      }
      // A release the runner packs (conformance/run.test.mjs, releaseOf).
      if (s.release !== undefined) {
        const r = s.release;
        assert.ok(Number.isInteger(r.sequence) && r.sequence > 0, `${f}: a release has a whole-number sequence`);
        if (r.key !== undefined) assert.match(r.key, /^[a-z0-9-]+(\.[a-z0-9-]+)+\/[A-Za-z0-9_-]+$/, `${f}: a release's key is <publisher>/<id>`);
        if (r.damage !== undefined) assert.ok(["tamper", "substitute"].includes(r.damage), `${f}: no damage "${r.damage}"`);
        assert.equal(s.body, undefined, `${f}: a step's body is its release or its body, not both`);
      }
      assert.ok(s.expect && Object.keys(s.expect).length, `${f}: every request step expects something`);
      // journal: true, or { after, newest, entries, files } (conformance/run.test.mjs, verifyJournal).
      if (s.expect.journal !== undefined && s.expect.journal !== true) {
        const j = s.expect.journal;
        assert.ok(j && typeof j === "object" && Object.keys(j).every((k) => ["after", "newest", "entries", "files"].includes(k)), `${f}: journal is true or { after, newest, entries, files }`);
        if (j.entries !== undefined) assert.ok(Array.isArray(j.entries), `${f}: journal.entries is a list`);
        if (j.files !== undefined) assert.ok(Array.isArray(j.files) && j.files.every((l) => Array.isArray(l) && l.every((h) => typeof h === "string")), `${f}: journal.files is a list of lists of SHA-256s`);
        assert.ok((c.requires ?? []).some((r) => ["journal/1", "archive/1"].includes(r)), `${f}: a journal expectation is journal/1's or archive/1's`);
      }
      // filed: true, and bundle: true or { intents, intentsAbsent, bodies, bodiesAbsent } (archive/1).
      if (s.expect.filed !== undefined) {
        assert.equal(s.expect.filed, true, `${f}: filed is true`);
        assert.ok((c.requires ?? []).includes("archive/1"), `${f}: a filed expectation is archive/1's`);
      }
      if (s.expect.bundle !== undefined && s.expect.bundle !== true) {
        const b = s.expect.bundle;
        assert.ok(b && typeof b === "object" && Object.keys(b).every((k) => ["intents", "intentsAbsent", "bodies", "bodiesAbsent"].includes(k)), `${f}: bundle is true or { intents, intentsAbsent, bodies, bodiesAbsent }`);
        for (const k of Object.keys(b)) assert.ok(Array.isArray(b[k]), `${f}: bundle.${k} is a list`);
      }
      if (s.expect.bundle !== undefined) assert.ok((c.requires ?? []).includes("archive/1"), `${f}: a bundle expectation is archive/1's`);
      // priorSession: the session a person had before a sign-out the case made.
      if (s.priorSession !== undefined) {
        assert.ok(s.as, `${f}: priorSession is somebody's (as)`);
        assert.ok(c.steps.slice(0, c.steps.indexOf(s)).some((o) => o.action === "signOutEverywhere" && o.who === s.as), `${f}: priorSession comes after ${s.as} signs out everywhere`);
      }
    }
  }
});
