// The packages here are what is published (ADR 0001,
// § Implementing the move): each packs exactly the files listed here, and
// every import in a packed file is another packed file, a Node built-in or a
// declared dependency. So nothing private (Monorail's commands, the platform,
// the signer, the egress proxy) goes in a package, and a package works apart
// from this repository. A new file in a package is added here on purpose.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { posix } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const PACKAGES = {
  sdk: ["package.json", "LICENSE", "index.js", "html.js", "markdown.js"],
  cli: [
    "package.json", "LICENSE",
    "legible-app.mjs", "build.mjs", "sbom.mjs", "release.mjs", "advisories.mjs", "deploy.mjs", "dev.mjs", "check.mjs",
    "runtime.mjs", "login.mjs", "access-log.mjs",
    "lib/bundle.js", "lib/release.js", "lib/osv.js",
  ],
  conformance: [
    "package.json", "LICENSE", "README.md",
    "legible-app-conformance.mjs", "run.test.mjs", "profiles.mjs", "release-damage.mjs", "guarantees.json",
    // Every case, and every probe app's files: the apps are what the cases
    // install, so their own imports are the app contract's, not Node's.
    "cases/", "apps/",
  ],
};
// A folder in a list ("cases/") stands for every file git has under it.
const expand = (dir, list) => list.flatMap((f) => (f.endsWith("/")
  ? execFileSync("git", ["ls-files", f], { cwd: `${ROOT}/${dir}`, encoding: "utf8" }).trim().split("\n")
  : [f]));
const inFolder = (allowed, file) => allowed.some((f) => f.endsWith("/") && file.startsWith(f));

const packed = (dir) => {
  const [{ files }] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: `${ROOT}/${dir}`, encoding: "utf8" }));
  return files.map((f) => f.path).sort();
};

// Static imports, re-exports and dynamic imports with a string literal.
const importsOf = (src) => [
  ...src.matchAll(/^\s*(?:import|export)\s[^;]*?\sfrom\s*["']([^"']+)["']/gm),
  ...src.matchAll(/^\s*import\s*["']([^"']+)["']/gm),
  ...src.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
].map((m) => m[1]);

const isBuiltin = (s) => s.startsWith("node:") || builtinModules.includes(s);
const packageName = (s) => (s.startsWith("@") ? s.split("/").slice(0, 2) : s.split("/").slice(0, 1)).join("/");

for (const [dir, allowed] of Object.entries(PACKAGES)) {
  test(`${dir} packs only its allow-list`, () => {
    assert.deepEqual(packed(dir), expand(dir, allowed).sort());
  });

  test(`${dir} imports nothing outside itself but its dependencies`, () => {
    const pkg = JSON.parse(readFileSync(`${ROOT}/${dir}/package.json`, "utf8"));
    const deps = new Set([pkg.name, ...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})]);
    const files = new Set(packed(dir));
    const wrong = [];
    for (const file of files) {
      if (!/\.(m?js|cjs)$/.test(file) || inFolder(allowed, file)) continue;
      for (const spec of importsOf(readFileSync(`${ROOT}/${dir}/${file}`, "utf8"))) {
        if (spec.startsWith(".")) {
          const target = posix.normalize(posix.join(posix.dirname(file), spec));
          if (!files.has(target)) wrong.push(`${file}: ${spec} (not in the package)`);
        } else if (!isBuiltin(spec) && !deps.has(packageName(spec))) {
          wrong.push(`${file}: ${spec} (not a dependency)`);
        }
      }
    }
    assert.deepEqual(wrong, []);
  });
}

// The packages are released together, at one version, each depending on the
// others at exactly that version (.github/workflows/release.yml).
test("the packages share one version and depend on each other at it", () => {
  const pkgs = Object.keys(PACKAGES).map((dir) => JSON.parse(readFileSync(`${ROOT}/${dir}/package.json`, "utf8")));
  const version = pkgs[0].version;
  assert.match(version, /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
  const names = new Set(pkgs.map((p) => p.name));
  for (const p of pkgs) {
    assert.equal(p.version, version, `${p.name} is at ${p.version}, not ${version}`);
    assert.equal(p.private, undefined, `${p.name} is private`);
    for (const [dep, range] of Object.entries(p.dependencies ?? {})) {
      if (names.has(dep)) assert.equal(range, version, `${p.name} takes ${dep}@${range}, not ${version}`);
    }
  }
});
