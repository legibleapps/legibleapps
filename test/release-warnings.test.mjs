// `legible-app install` prints the host's icon warnings (upload() hands them to printWarnings), each once.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { install } from "../cli/release.mjs";

test("install prints the warnings the host answers with", async () => {
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ publisher: "example.test", product: "hello", sequence: 1, url: "/releases/1", warnings: ["icon: x.svg is not in files", "icon: x.svg is not in files"] }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "install-warn-"));
  const file = join(dir, "r.zip");
  writeFileSync(file, "zip");
  const errs = [];
  const { error, log } = { error: console.error, log: console.log };
  console.error = (...a) => errs.push(a.join(" "));
  console.log = () => {};
  try {
    await install({ _: ["install", file] }, { url: `http://127.0.0.1:${server.address().port}`, token: "t" });
  } finally {
    console.error = error;
    console.log = log;
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(errs, ["warning: icon: x.svg is not in files"]);
});
