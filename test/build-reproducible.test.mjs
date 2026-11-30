// legible-app build gives the same bundle, and so the same bundleHash, wherever
// it runs: the same source built in two folders, from two working
// directories, is the same bytes (cli/build.mjs, fixedPaths).
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildApp, sourceRootOf } from "../cli/build.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// The handbook app (the SDK and marked), the fetcher (several of its own
// modules), and the egress probe (a stream schema) and the files probe
// (static files).
const APPS = ["test/apps/handbook", "test/apps/fetcher", "conformance/apps/probe-egress", "conformance/apps/probe-files"];

for (const app of APPS) {
  test(`${app} builds to the same bundle in two places`, async () => {
    const work = mkdtempSync(join(tmpdir(), "reproducible-"));
    const cwd = process.cwd();
    try {
      const name = app.split("/").at(-1);
      const one = join(work, "one", name);
      const two = join(work, "two", "deeper", "still", name);
      mkdirSync(join(work, "two", "deeper", "still"), { recursive: true });
      cpSync(join(ROOT, app), one, { recursive: true });
      cpSync(join(ROOT, app), two, { recursive: true });
      const a = await buildApp(one);
      process.chdir(work);
      const b = await buildApp(two);
      assert.equal(a.manifest.bundleHash, b.manifest.bundleHash);
      assert.equal(a.code, b.code);
      assert.deepEqual(a.assets, b.assets);
      assert.equal(readFileSync(a.dir + "/sbom.cdx.json", "utf8"), readFileSync(b.dir + "/sbom.cdx.json", "utf8"));
      assert.ok(!a.code.includes(work) && !a.code.includes(ROOT), "no machine path in the code");
    } finally {
      process.chdir(cwd);
      rmSync(work, { recursive: true, force: true });
    }
  });
}

// Packages reached through a symlink (a worktree, pnpm, a hoisted monorepo)
// resolve outside the repository; the build names them by their path from
// node_modules, so it still works and still gives the same bundle.
test("an app builds the same with this repository's packages behind a symlink", async () => {
  const work = mkdtempSync(join(tmpdir(), "reproducible-link-"));
  try {
    // A copy of the checkout, laid out as it is (this repository, or the one
    // that takes it as a subfolder), with its node_modules a link to the real one.
    const source = sourceRootOf(join(ROOT, "sdk"));
    const copy = join(work, "checkout");
    const here = join(copy, relative(source, ROOT));
    for (const d of ["cli", "sdk", "test/apps"]) cpSync(join(ROOT, d), join(here, d), { recursive: true });
    cpSync(join(ROOT, "package.json"), join(here, "package.json"));
    symlinkSync(join(source, "node_modules"), join(copy, "node_modules"));
    const linked = await import(join(here, "cli/build.mjs"));
    const a = await linked.buildApp(join(here, "test/apps/handbook"));
    const own = join(work, "own", "handbook");
    cpSync(join(ROOT, "test/apps/handbook"), own, { recursive: true });
    const b = await buildApp(own);
    assert.equal(a.manifest.bundleHash, b.manifest.bundleHash);
    // The SBOMs name the CLI and the SDK by their packages' versions, not a
    // commit, so a copy with no .git gives the same SBOM as the checkout.
    const sbomA = JSON.parse(readFileSync(a.dir + "/sbom.cdx.json", "utf8"));
    const sbomB = JSON.parse(readFileSync(b.dir + "/sbom.cdx.json", "utf8"));
    assert.ok(sbomA.components.some((c) => c.purl?.startsWith("pkg:npm/%40legibleapps/sdk@")), "the SDK, by its package");
    assert.deepEqual(sbomA, sbomB);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// The SDK's own packages are labelled by the checkout they come from
// (source/): the nearest folder above the SDK with a node_modules, as Node
// finds them. This repository, or one that takes it as a subfolder and
// installs its packages. Installed from npm, there is none.
test("the checkout is the nearest folder above the SDK with a node_modules", () => {
  const work = mkdtempSync(join(tmpdir(), "source-root-"));
  try {
    const outer = join(work, "outer");
    mkdirSync(join(outer, "legibleapps", "sdk"), { recursive: true });
    mkdirSync(join(outer, "node_modules"));
    assert.equal(sourceRootOf(join(outer, "legibleapps", "sdk")), outer);
    mkdirSync(join(outer, "legibleapps", "node_modules"));
    assert.equal(sourceRootOf(join(outer, "legibleapps", "sdk")), join(outer, "legibleapps"));
    assert.equal(sourceRootOf(join(outer, "app", "node_modules", "@legibleapps", "sdk")), null);
    // Here: this repository, or the one that takes it as a subfolder.
    const here = sourceRootOf(join(ROOT, "sdk"));
    assert.ok(ROOT.startsWith(here) && existsSync(join(here, "node_modules")), here);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
