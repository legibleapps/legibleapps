// What a release's intents add to its authority, and to what the approval page says changed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { authorityDiff, authorityOf } from "../cli/lib/release.js";

const T = "tech.monorail.people.roster";
const BASE = { id: "x", records: { emit: [{ type: T, version: 1, tier: "staff" }] } };
const withIntents = (intents) => ({ ...BASE, intents });
const diff = (from, to) => authorityDiff(authorityOf(withIntents(from)), authorityOf(withIntents(to)));
const SAVE = { label: "Roster saved", tier: "staff", writes: { [T]: ["update", "create"] } };

test("authorityOf lists intents sorted, with sorted writes", () => {
  const a = authorityOf(withIntents({
    "b.two": { tier: "signer", writes: { "z.type": ["remove"], "a.type": ["update", "create", "remove"] } },
    "a.one": SAVE,
  }));
  assert.deepEqual(a.intents, [
    { name: "a.one", label: "Roster saved", tier: "staff", writes: [`${T} create, update`] },
    { name: "b.two", label: null, tier: "signer", writes: ["a.type create, remove, update", "z.type remove"] },
  ]);
  assert.deepEqual(authorityOf({ id: "x" }).intents, []);
});

test("a new intent is wider, with its label, tier and writes", () => {
  assert.deepEqual(diff({}, { "people.save": SAVE }), {
    wider: [`Now also does people.save (Roster saved), as staff: ${T} create, update`],
    narrower: [],
  });
});

test("a new intent without a label has no parentheses; several writes are joined by semicolons", () => {
  const d = diff({}, { decide: { tier: "signer", writes: { "b.t": ["create"], "a.t": ["remove"] } } });
  assert.deepEqual(d.wider, ["Now also does decide, as signers: a.t remove; b.t create"]);
});

test("a removed intent is narrower", () => {
  assert.deepEqual(diff({ "people.save": SAVE }, {}), { wider: [], narrower: ["No longer does people.save"] });
});

test("a tier that drops is wider, one that rises is narrower", () => {
  const signer = { ...SAVE, tier: "signer" };
  assert.deepEqual(diff({ i: signer }, { i: SAVE }), { wider: ["i is now open to all staff"], narrower: [] });
  assert.deepEqual(diff({ i: SAVE }, { i: signer }), { wider: [], narrower: ["i now needs a signer"] });
});

test("writes added are wider, writes removed narrower, per operation", () => {
  const more = { ...SAVE, writes: { [T]: ["create", "update", "remove"], "x.other": ["create"] } };
  assert.deepEqual(diff({ i: SAVE }, { i: more }), { wider: [`i now also removes ${T}`, "i now also creates x.other"], narrower: [] });
  assert.deepEqual(diff({ i: more }, { i: SAVE }), { wider: [], narrower: [`i no longer removes ${T}`, "i no longer creates x.other"] });
  const fewer = { ...SAVE, writes: { [T]: ["create"] } };
  assert.deepEqual(diff({ i: SAVE }, { i: fewer }), { wider: [], narrower: [`i no longer updates ${T}`] });
});

test("a label-only change says nothing", () => {
  assert.deepEqual(diff({ i: SAVE }, { i: { ...SAVE, label: "Saved the roster" } }), { wider: [], narrower: [] });
  assert.deepEqual(diff({ i: SAVE }, { i: { ...SAVE, label: undefined } }), { wider: [], narrower: [] });
});

test("an authority kept from before intents has none", () => {
  const { intents, ...kept } = authorityOf(BASE);
  assert.equal(authorityDiff(kept, authorityOf(withIntents({ i: SAVE }))).wider.length, 1);
  assert.deepEqual(authorityDiff(authorityOf(withIntents({ i: SAVE })), kept).narrower, ["No longer does i"]);
});
