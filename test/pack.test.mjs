// The packages under legibleapps/ are what will be published (ADR 0001,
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
    "lib/bundle.js", "lib/records-bundle.js", "lib/icon.js", "lib/release.js", "lib/schemas/org.legiblerecords.common/v1.json", "lib/schemas/org.legiblerecords.software.release/v1.json", "lib/osv.js", "lib/fonts.js", "lib/native.js", "lib/signature.js",
  ],
};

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
    assert.deepEqual(packed(dir), [...allowed].sort());
  });

  test(`${dir} imports nothing outside itself but its dependencies`, () => {
    const pkg = JSON.parse(readFileSync(`${ROOT}/${dir}/package.json`, "utf8"));
    const deps = new Set([pkg.name, ...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})]);
    const files = new Set(packed(dir));
    const wrong = [];
    for (const file of files) {
      if (!/\.(m?js|cjs)$/.test(file)) continue;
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
