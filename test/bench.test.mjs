// The benchmark's own logic (bench/lib.mjs): the check values a runtime must
// give, and the summary and table. Running the benchmark itself is
// `npm run bench`, which needs a runtime.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cpu, json, kv, pull, sql } from "../bench/apps/bench/src/work.js";
import { SIZES, compare, expected, summarize } from "../bench/lib.mjs";

test("the expected checks are what the workloads give", () => {
  const want = expected();
  assert.equal(cpu(SIZES.cpu.n).check, want.cpu);
  assert.equal(json(SIZES.json.n).check, want.json);
  assert.equal(pull(SIZES.pull.n).check, want.pull);
  // SQL and key-value against stand-ins that do what the contract says.
  const rows = new Map();
  const storage = {
    sql: {
      exec(q, ...b) {
        if (q.startsWith("INSERT")) rows.set(b[0], b[1]);
        if (q.startsWith("DELETE")) rows.clear();
        const keys = [...rows.keys()];
        return { one: () => ({ c: keys.length, s: keys.reduce((a, k) => a + k, 0) }) };
      },
    },
    kv: new Map(),
  };
  storage.kv.put = storage.kv.set;
  assert.equal(sql(storage, SIZES.sql.n).check, want.sql);
  assert.equal(kv(storage, SIZES.kv.n).check, want.kv);
});

test("a workload done differently gives a different check", () => {
  assert.notEqual(cpu(SIZES.cpu.n - 1).check, cpu(SIZES.cpu.n).check);
  assert.notEqual(json(SIZES.json.n - 1).check, json(SIZES.json.n).check);
  assert.notEqual(pull(SIZES.pull.n - 1).check, pull(SIZES.pull.n).check);
});

test("a summary is the median, the fastest, and the rate of the work alone", () => {
  const s = summarize([30, 10, 20], { per: 1000, unit: "things", less: 10 });
  assert.deepEqual(s, { median: 20, min: 10, runs: 3, rate: 100000, unit: "things" });
});

test("the table compares each run to the first", () => {
  const a = { runtime: "a", results: { cpu: { rate: 100, unit: "iterations" }, first: { median: 10, unit: "ms" } } };
  const b = { runtime: "b", results: { cpu: { rate: 200, unit: "iterations" }, first: { median: 20, unit: "ms" } } };
  const table = compare([a, b]);
  assert.match(table, /cpu\s+100 iterations\/s\s+200 iterations\/s \(2\.0x\)/);
  assert.match(table, /first\s+10 ms\s+20 ms \(1\/2\.0x\)/);
  assert.ok(table.indexOf("first") < table.indexOf("cpu"), "rows in a fixed order");
});
