// Fixtures for `legible-app dev`: people and the records they emit, in order.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadFixture, signInLink } from "../cli/dev.mjs";

const PEOPLE = [
  { sub: "sam", name: "Sam Ortiz", email: "sam@example.test", tier: "signer" },
  { sub: "alice", name: "Alice Ng", email: "alice@example.test", tier: "staff" },
];

function app(people, records) {
  const dir = mkdtempSync(join(tmpdir(), "fixture-"));
  mkdirSync(join(dir, "fixtures/small"), { recursive: true });
  if (people !== undefined) writeFileSync(join(dir, "fixtures/small/people.json"), typeof people === "string" ? people : JSON.stringify(people));
  if (records !== undefined) writeFileSync(join(dir, "fixtures/small/records.jsonl"), records);
  return dir;
}

test("loads people and records, with each record's person filled in", () => {
  const dir = app(PEOPLE, [
    `{"type":"tech.monorail.people.roster","as":"sam","fields":{"people":[]}}`,
    ``,
    `{"key":"access-control-alice","type":"tech.monorail.policy.acknowledgment","as":"alice","fields":{"policy":{"type":"tech.monorail.policy.document","key":"access-control"}}}`,
  ].join("\n"));
  const f = loadFixture(dir, "small");
  assert.deepEqual(f.people, PEOPLE);
  assert.equal(f.records.length, 2);
  assert.deepEqual(f.records[0], { type: "tech.monorail.people.roster", as: PEOPLE[0], fields: { people: [] } });
  assert.equal(f.records[1].key, "access-control-alice");
  assert.equal(f.records[1].as.sub, "alice");
});

test("a fixture with people and no records is fine", () => {
  assert.deepEqual(loadFixture(app(PEOPLE), "small").records, []);
});

test("names the fixture when it does not exist", () => {
  assert.throws(() => loadFixture(app(PEOPLE), "big"), /no fixture "big"/);
});

test("refuses a person without a sub or with an unknown tier", () => {
  assert.throws(() => loadFixture(app([{ name: "x", tier: "staff" }]), "small"), /people\.json: person 1 needs a sub/);
  assert.throws(() => loadFixture(app([{ sub: "x", tier: "admin" }]), "small"), /people\.json: x: tier must be staff or signer/);
});

test("refuses two people with the same sub", () => {
  assert.throws(() => loadFixture(app([PEOPLE[0], PEOPLE[0]]), "small"), /people\.json: sam appears twice/);
});

test("says which line of records.jsonl is wrong", () => {
  const R = "tech.monorail.people.roster";
  assert.throws(() => loadFixture(app(PEOPLE, `{"type":"${R}","as":"sam","fields":{}}\n{not json`), "small"), /records\.jsonl line 2: not JSON/);
  assert.throws(() => loadFixture(app(PEOPLE, `{"type":"${R}","as":"bob","fields":{}}`), "small"), /records\.jsonl line 1: no person "bob" in people\.json/);
  assert.throws(() => loadFixture(app(PEOPLE, `{"as":"sam","fields":{}}`), "small"), /records\.jsonl line 1: needs a type/);
  assert.throws(() => loadFixture(app(PEOPLE, `{"type":"${R}","as":"sam","fields":[]}`), "small"), /records\.jsonl line 1: fields must be an object/);
  assert.throws(() => loadFixture(app(PEOPLE, `{"type":"${R}","as":"sam","fields":{},"key":"Not A Key"}`), "small"), /records\.jsonl line 1: key must be/);
});

test("sign-in link carries the person and lands on the app", () => {
  const link = new URL(signInLink("http://127.0.0.1:9876", PEOPLE[1], "policies"));
  assert.equal(link.pathname, "/auth/dev");
  assert.deepEqual(Object.fromEntries(link.searchParams), {
    tier: "staff", sub: "alice", name: "Alice Ng", email: "alice@example.test", return_to: "/apps/policies/",
  });
});
