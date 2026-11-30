// What bench/run.mjs and bench/node.mjs share: the workloads' sizes, the
// check values they must give, the summary of a set of timings, and the
// table that compares runs.
import { cpu, json, pull } from "./apps/bench/src/work.js";

// Sized so the work outweighs reaching it (several times a request that does
// nothing, on celld), yet takes well under a second there and fits the app's
// 5,000 ms CPU limit.
export const SIZES = {
  cpu: { path: "/cpu", n: 20_000_000, unit: "iterations" },
  json: { path: "/json", n: 100_000, unit: "items" },
  sql: { path: "/sql", n: 2_000, unit: "inserts" },
  kv: { path: "/kv", n: 2_000, unit: "puts+gets" },
  pull: { path: "/pull", n: 5_000, unit: "issues" },
  // One record: shown as the request's time, since its work is too close to
  // a request that does nothing for the difference to mean much.
  emit: { path: "/emit", n: 1, method: "POST", unit: "ms", perRequest: true },
};

// The check each workload must answer with.
export function expected() {
  const { cpu: c, json: j, sql: s, kv: k, emit: e, pull: p } = Object.fromEntries(Object.entries(SIZES).map(([name, v]) => [name, v.n]));
  return {
    cpu: cpu(c).check,
    json: json(j).check,
    sql: s + (s * (s - 1)) / 2,
    kv: (k * (k - 1)) / 2,
    emit: e,
    pull: pull(p).check,
  };
}

// Median and fastest of a set of timings (ms), and the rate of `per` units
// a second at the median. `less`: a request that does nothing, taken off the
// median first, so the rate is of the work, not of reaching it.
export function summarize(times, { per, unit, less = 0 } = {}) {
  const sorted = [...times].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const work = Math.max(median - less, 0.001);
  return {
    median: +median.toFixed(2),
    min: +sorted[0].toFixed(2),
    runs: times.length,
    ...(per ? { rate: Math.round(per / (work / 1000)), unit } : { unit }),
  };
}

// A table of results, one column per run, and how each compares to the first.
export function compare(reports) {
  const order = ["first", "hello", "parallel", ...Object.keys(SIZES)];
  const names = [...new Set([...order, ...reports.flatMap((r) => Object.keys(r.results))])]
    .filter((name) => reports.some((r) => r.results[name]));
  const head = ["", ...reports.map((r) => r.runtime)];
  const rows = [head];
  for (const name of names) {
    const first = reports[0].results[name];
    rows.push([name, ...reports.map((r, i) => {
      const x = r.results[name];
      if (!x) return "-";
      const shown = x.rate !== undefined ? `${fmt(x.rate)} ${x.unit}/s` : `${x.median} ms`;
      if (i === 0 || !first) return shown;
      const ratio = x.rate !== undefined && first.rate ? x.rate / first.rate : first.median / x.median;
      return `${shown} (${ratio >= 1 ? `${ratio.toFixed(1)}x` : `1/${(1 / ratio).toFixed(1)}x`})`;
    })]);
  }
  rows.push(["start", ...reports.map((r) => (r.startMs !== undefined ? `${fmt(r.startMs)} ms` : "-"))]);
  const widths = head.map((_, c) => Math.max(...rows.map((r) => String(r[c]).length)));
  const lines = rows.map((r) => r.map((cell, c) => String(cell).padEnd(widths[c])).join("  ").trimEnd());
  const machines = reports.map((r) => `${r.runtime}: ${r.machine?.cpus ?? "?"} x ${r.machine?.cpu ?? "?"}, ${r.at?.slice(0, 10) ?? ""}`);
  return [...lines, "", "Rates are of the work alone (a request that does nothing is taken off); first, hello and parallel are per request.", ...machines].join("\n");
}

const fmt = (n) => Number(n).toLocaleString("en-US");
