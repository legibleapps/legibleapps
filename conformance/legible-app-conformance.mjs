#!/usr/bin/env node
// Runs the conformance cases against a runtime, through its adapter
// (README.md, An adapter):
//
//   legible-app-conformance ./my-adapter.mjs [node --test options]
//
// The report is TAP unless a --test-reporter option says otherwise; the exit
// code is node --test's.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [adapter, ...rest] = process.argv.slice(2);
if (!adapter || adapter.startsWith("-")) {
  console.error("usage: legible-app-conformance <adapter.mjs> [node --test options]");
  process.exit(2);
}
const reporter = rest.some((a) => a.startsWith("--test-reporter")) ? [] : ["--test-reporter=tap"];
const run = fileURLToPath(new URL("./run.test.mjs", import.meta.url));
const r = spawnSync(process.execPath, ["--test", ...reporter, ...rest, run], {
  stdio: "inherit",
  env: { ...process.env, CONFORMANCE_ADAPTER: resolve(adapter) },
});
process.exit(r.status ?? 1);
