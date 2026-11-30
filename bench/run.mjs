// The benchmark: the same fixed workloads (apps/bench/src/work.js) on any
// runtime with a conformance adapter, timed from outside, so runtimes can be
// compared. bench/README.md says what each workload measures.
//
//   node bench/run.mjs --adapter ./adapter.mjs --out run.json
//   node bench/run.mjs --adapter ./my-adapter.mjs --out mine.json
//   node bench/run.mjs --compare a.json b.json      # side by side
//   node bench/node.mjs --out node.json             # plain Node, for reference
import { cpus, tmpdir } from "node:os";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { buildApp } from "../cli/build.mjs";
import { SIZES, compare, expected, summarize } from "./lib.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    adapter: { type: "string" },
    out: { type: "string" },
    compare: { type: "boolean" },
    runs: { type: "string", default: "7" },
  },
});

if (o.compare) {
  if (positionals.length < 2) throw new Error("--compare takes two or more result files");
  console.log(compare(positionals.map((f) => JSON.parse(readFileSync(f, "utf8")))));
  process.exit(0);
}

const runs = Number(o.runs);
if (!o.adapter && !o.compare) throw new Error("--adapter: the runtime's conformance adapter (conformance/README.md)");
const adapterPath = o.adapter && pathToFileURL(resolve(process.cwd(), o.adapter)).href;
const adapter = await import(adapterPath);

// The app built as the contract defines a bundle, from a copy, so nothing is
// written into the repository.
const appDir = join(HERE, "apps", "bench");
const work = mkdtempSync(join(tmpdir(), "bench-build-"));
cpSync(appDir, join(work, "bench"), { recursive: true });
const bundle = await buildApp(join(work, "bench"));

const started = performance.now();
const runtime = await adapter.start({ apps: [join(work, "bench")], bundles: [bundle] });
const startMs = performance.now() - started;
const results = {};
try {
  const cookie = await runtime.session({ sub: "bench", name: "Bench", tier: "staff" }, "bench");
  const origin = runtime.url("bench");
  const call = async (path, method = "GET") => {
    const t = performance.now();
    const r = await runtime.request(origin + path, { method, headers: { cookie, ...(method === "GET" ? {} : { origin }) } });
    const ms = performance.now() - t;
    if (r.status !== 200) throw new Error(`${method} ${path}: ${r.status} ${String(r.body).slice(0, 200)}`);
    return { ms, body: r.body };
  };

  // The first request: loading the app.
  results.first = summarize([(await call("/hello")).ms], { unit: "ms" });

  // Latency of a request that does nothing, one at a time and sixteen at once.
  const hello = [];
  for (let i = 0; i < 200; i++) hello.push((await call("/hello")).ms);
  results.hello = summarize(hello, { per: 1, unit: "requests" });
  const t = performance.now();
  await Promise.all(Array.from({ length: 16 }, async () => { for (let i = 0; i < 20; i++) await call("/hello"); }));
  const wall = performance.now() - t;
  results.parallel = { median: wall / 320, min: wall / 320, runs: 1, rate: Math.round(320 / (wall / 1000)), unit: "requests" };

  // The workloads: one warm-up, then `runs` timed, each checked.
  const want = expected();
  for (const [name, { path, n, method, unit, perRequest }] of Object.entries(SIZES)) {
    await call(`${path}?n=${n}`, method);
    const times = [];
    for (let i = 0; i < runs; i++) {
      const { ms, body } = await call(`${path}?n=${n}`, method);
      const got = JSON.parse(body).check;
      if (got !== want[name]) throw new Error(`${name}: check ${got}, not ${want[name]}: the runtime didn't do the same work`);
      times.push(ms);
    }
    results[name] = perRequest ? summarize(times, { unit }) : summarize(times, { per: n, unit, less: results.hello.median });
  }
} finally {
  await runtime.stop();
  rmSync(work, { recursive: true, force: true });
}

const report = {
  runtime: runtime.name ?? adapterPath,
  at: new Date().toISOString(),
  machine: { cpu: cpus()[0]?.model, cpus: cpus().length, node: process.version },
  startMs: Math.round(startMs),
  results,
};
console.log(compare([report]));
if (o.out) writeFileSync(o.out, JSON.stringify(report, null, 2) + "\n");
