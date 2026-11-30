// The CPU and JSON workloads in plain Node, with no runtime around them: what
// the engine alone does on this machine, to compare runtimes against.
//   node bench/node.mjs [--out node.json]
import { cpus } from "node:os";
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { cpu, json, pull } from "./apps/bench/src/work.js";
import { SIZES, compare, expected, summarize } from "./lib.mjs";

const { values: o } = parseArgs({ options: { out: { type: "string" }, runs: { type: "string", default: "7" } } });
const want = expected();
const results = {};
for (const [name, f] of Object.entries({ cpu, json, pull })) {
  const { n, unit } = SIZES[name];
  f(n);
  const times = [];
  for (let i = 0; i < Number(o.runs); i++) {
    const t = performance.now();
    const r = f(n);
    times.push(performance.now() - t);
    if (r.check !== want[name]) throw new Error(`${name}: check ${r.check}, not ${want[name]}`);
  }
  results[name] = summarize(times, { per: n, unit });
}
const report = { runtime: "node", at: new Date().toISOString(), machine: { cpu: cpus()[0]?.model, cpus: cpus().length, node: process.version }, results };
console.log(compare([report]));
if (o.out) writeFileSync(o.out, JSON.stringify(report, null, 2) + "\n");
