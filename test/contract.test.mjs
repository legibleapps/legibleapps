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
    // {param:<name>} is a parameter of a profile the case requires.
    const params = new Set((c.requires ?? []).flatMap((r) => profiles.get(r)?.params ?? []));
    for (const [, param] of JSON.stringify(c.steps).matchAll(/\{param:([^}]*)\}/g)) {
      assert.ok(params.has(param), `${f}: {param:${param}} is no parameter of a profile it requires`);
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
      // A socket step (conformance/README.md § A case): open one, or send,
      // close or receive on one an earlier step opened.
      if (s.socket !== undefined) {
        const does = ["open", "send", "sendBinary", "close", "receive"].filter((k) => s[k] !== undefined);
        assert.equal(does.length, 1, `${f}: a socket step does one of open, send, sendBinary, close and receive`);
        if (s.open !== undefined) {
          assert.ok(typeof s.open === "string" && s.open.startsWith("/"), `${f}: a socket opens a path`);
          assert.ok(s.expect && Object.keys(s.expect).length, `${f}: every socket it opens expects something`);
        } else {
          const at = c.steps.indexOf(s);
          assert.ok(c.steps.slice(0, at).some((o) => o.socket === s.socket && o.open !== undefined), `${f}: socket "${s.socket}" is used before a step opens it`);
        }
        if (s.sendBinary !== undefined) assert.match(s.sendBinary, /^([0-9a-f]{2})+$/, `${f}: sendBinary is hex`);
        if (s.close !== undefined) assert.ok(Number.isInteger(s.close) && s.close >= 1000 && s.close < 5000, `${f}: a close code is 1000 to 4999`);
        if (s.receive !== undefined) {
          const kinds = ["text", "json", "binary", "closed"].filter((k) => s.receive[k] !== undefined);
          assert.equal(kinds.length, 1, `${f}: a receive expects one of text, json, binary and closed`);
        }
        continue;
      }
      if (s.action !== undefined) {
        assert.ok(["runSchedule", "setCredential", "install", "crash", "loseNode", "scanAtRest", "scanLogs", "scanAnswers", "scanOffNode", "tamperOffNode"].includes(s.action), `${f}: no action "${s.action}"`);
        continue;
      }
      assert.ok(typeof s.path === "string" && s.path.startsWith("/"), `${f}: every request step has a path`);
      // A release the runner packs (conformance/run.test.mjs, releaseOf).
      if (s.release !== undefined) {
        const r = s.release;
        assert.ok(Number.isInteger(r.sequence) && r.sequence > 0, `${f}: a release has a whole-number sequence`);
        if (r.key !== undefined) assert.match(r.key, /^[a-z0-9-]+(\.[a-z0-9-]+)+\/[A-Za-z0-9_-]+$/, `${f}: a release's key is <publisher>/<id>`);
        if (r.damage !== undefined) assert.ok(["tamper", "substitute"].includes(r.damage), `${f}: no damage "${r.damage}"`);
        assert.equal(s.body, undefined, `${f}: a step's body is its release or its body, not both`);
      }
      assert.ok(s.expect && Object.keys(s.expect).length, `${f}: every request step expects something`);
    }
  }
});
