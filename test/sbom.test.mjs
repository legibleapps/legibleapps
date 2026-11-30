// legible-app build lists the code that ships in an SBOM (cli/sbom.mjs).
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildApp, makeTreeOf, noticesComment } from "../cli/build.mjs";
import { codeComponents, packageOf, sbomText, sourceComponent } from "../cli/sbom.mjs";
import { bundleHashOf } from "../cli/lib/bundle.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
// A copy of the handbook test app, made once for this file: built in place,
// its .legible-app/ would be shared with other test files building it.
const handbookWork = mkdtempSync(join(tmpdir(), "sbom-handbook-"));
after(() => rmSync(handbookWork, { recursive: true, force: true }));
cpSync(join(ROOT, "test/apps/handbook"), join(handbookWork, "handbook"), { recursive: true });
const handbook = () => join(handbookWork, "handbook");
// The SDK's marked, wherever Node finds it: this repository's node_modules,
// or that of a repository that takes this one as a subfolder.
const MARKED = dirname(createRequire(join(ROOT, "sdk/index.js")).resolve("marked/package.json"));
const SDK_VERSION = JSON.parse(readFileSync(join(ROOT, "sdk/package.json"), "utf8")).version;

function pkg(app, name, version, files, extra = {}) {
  const dir = join(app, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version, ...extra }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

// node_modules is not in git, so the deps app gets its packages here.
function depsApp(work) {
  const app = join(work, "deps");
  cpSync(join(ROOT, "test/sbom-apps/deps"), app, { recursive: true });
  pkg(app, "plain", "1.2.3", { "index.js": 'import twice from "twice"; export default () => "plain" + twice;' });
  pkg(app, "plain/node_modules/twice", "2.0.0", { "index.js": 'export default "two";' });
  pkg(app, "twice", "1.0.0", { "index.js": 'export default "one";' });
  pkg(app, "@scope/pkg", "2.0.0", { "index.js": 'import twice from "twice"; export const pkg = "scoped" + twice;' });
  pkg(app, "@scope/pkg/node_modules/twice", "3.0.0", { "index.js": 'export default "three";' });
  pkg(app, "nested", "3.1.0", { "esm/index.js": 'export default "nested";', "esm/package.json": '{"type":"module"}' });
  pkg(app, "unused", "9.9.9", { "index.js": 'export const unused = 1; export const other = 2;' }, { sideEffects: false });
  return app;
}

// A pnpm layout: every package in node_modules/.pnpm/<name>@<version>/node_modules/<name>,
// its dependencies symlinked beside it, and the app's own dependencies
// symlinked at the top. Two versions of twice ship: the app's 1.0.0, and
// 2.0.0 for @s/p.
function pnpmApp(work) {
  const app = join(work, "pnpm");
  mkdirSync(join(app, "src"), { recursive: true });
  writeFileSync(join(app, "legible-app.json"), JSON.stringify({
    id: "sbom-pnpm", title: "SBOM pnpm", version: 1, compatibilityDate: "2026-01-01", audience: "staff", limits: { cpuMs: 1000 },
  }));
  writeFileSync(join(app, "src/index.js"), [
    'import { LegibleApp } from "legible:app";',
    'import twice from "twice";',
    'import { p } from "@s/p";',
    "export class App extends LegibleApp {",
    "  async fetch() { return new Response(twice + p); }",
    "}",
    "",
  ].join("\n"));
  const store = join(app, "node_modules/.pnpm");
  const put = (dir, name, version, text) => {
    const at = join(store, dir, "node_modules", name);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "package.json"), JSON.stringify({ name, version }));
    writeFileSync(join(at, "index.js"), text);
    return at;
  };
  const one = put("twice@1.0.0", "twice", "1.0.0", 'export default "one";');
  const two = put("twice@2.0.0", "twice", "2.0.0", 'export default "two";');
  const sp = put("@s+p@1.0.0", "@s/p", "1.0.0", 'import twice from "twice"; export const p = "scoped" + twice;');
  symlinkSync(two, join(store, "@s+p@1.0.0/node_modules/twice"));
  mkdirSync(join(app, "node_modules/@s"), { recursive: true });
  symlinkSync(one, join(app, "node_modules/twice"));
  symlinkSync(sp, join(app, "node_modules/@s/p"));
  return app;
}

// An app at work/<name> whose src/index.js imports a and b, and returns what they export.
function abApp(work, name) {
  const app = join(work, name);
  mkdirSync(join(app, "src"), { recursive: true });
  writeFileSync(join(app, "legible-app.json"), JSON.stringify({
    id: `sbom-${name}`, title: "SBOM copies", version: 1, compatibilityDate: "2026-01-01", audience: "staff", limits: { cpuMs: 1000 },
  }));
  writeFileSync(join(app, "src/index.js"), [
    'import { LegibleApp } from "legible:app";',
    'import a from "a";',
    'import b from "b";',
    "export class App extends LegibleApp {",
    "  async fetch() { return new Response(a + b); }",
    "}",
    "",
  ].join("\n"));
  return app;
}

// npm: a and b each have their own foo@1.0.0, and each foo the react beside
// it: 17.0.0 under a, 18.0.0 under b. The same foo, resolving two reacts.
function npmCopiesApp(work) {
  const app = abApp(work, "npm-copies");
  const foo = { "index.js": 'import react from "react"; export default "foo:" + react;' };
  pkg(app, "a", "1.0.0", { "index.js": 'import foo from "foo"; export default "a" + foo;' });
  pkg(app, "a/node_modules/foo", "1.0.0", foo);
  pkg(app, "a/node_modules/react", "17.0.0", { "index.js": 'export default "react17";' });
  pkg(app, "b", "1.0.0", { "index.js": 'import foo from "foo"; export default "b" + foo;' });
  pkg(app, "b/node_modules/foo", "1.0.0", foo);
  pkg(app, "b/node_modules/react", "18.0.0", { "index.js": 'export default "react18";' });
  return app;
}

// pnpm: foo@1.0.0 twice in the store, one copy per react peer
// (foo@1.0.0_react@17.0.0 and _react@18.0.0), reached from a and b.
function pnpmPeersApp(work) {
  const app = abApp(work, "pnpm-peers");
  const store = join(app, "node_modules/.pnpm");
  const put = (dir, name, version, text) => {
    const at = join(store, dir, "node_modules", name);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "package.json"), JSON.stringify({ name, version }));
    writeFileSync(join(at, "index.js"), text);
    return at;
  };
  const r17 = put("react@17.0.0", "react", "17.0.0", 'export default "react17";');
  const r18 = put("react@18.0.0", "react", "18.0.0", 'export default "react18";');
  const fooText = 'import react from "react"; export default "foo:" + react;';
  const foo17 = put("foo@1.0.0_react@17.0.0", "foo", "1.0.0", fooText);
  const foo18 = put("foo@1.0.0_react@18.0.0", "foo", "1.0.0", fooText);
  symlinkSync(r17, join(store, "foo@1.0.0_react@17.0.0/node_modules/react"));
  symlinkSync(r18, join(store, "foo@1.0.0_react@18.0.0/node_modules/react"));
  const a = put("a@1.0.0", "a", "1.0.0", 'import foo from "foo"; export default "a" + foo;');
  const b = put("b@1.0.0", "b", "1.0.0", 'import foo from "foo"; export default "b" + foo;');
  symlinkSync(foo17, join(store, "a@1.0.0/node_modules/foo"));
  symlinkSync(foo18, join(store, "b@1.0.0/node_modules/foo"));
  symlinkSync(a, join(app, "node_modules/a"));
  symlinkSync(b, join(app, "node_modules/b"));
  return app;
}

test("packageOf finds the last package in a path", () => {
  assert.deepEqual(packageOf("/x/node_modules/a/node_modules/@s/b/lib/i.js"), { name: "@s/b", root: "/x/node_modules/a/node_modules/@s/b" });
  assert.deepEqual(packageOf("/x/node_modules/plain/i.js"), { name: "plain", root: "/x/node_modules/plain" });
  assert.equal(packageOf("/x/app/src/i.js"), null);
});

test("the deps app lists the packages that ship, once per version", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-"));
  try {
    const r = await buildApp(depsApp(work));
    // marked comes with the SDK; the rest are the app's own.
    const purls = r.sbom.components.map((c) => c.purl);
    assert.deepEqual(purls.filter((p) => p.startsWith("pkg:npm/") && !p.includes("marked")), [
      `pkg:npm/%40legibleapps/sdk@${SDK_VERSION}`, "pkg:npm/%40scope/pkg@2.0.0", "pkg:npm/nested@3.1.0", "pkg:npm/plain@1.2.3", "pkg:npm/twice@1.0.0", "pkg:npm/twice@2.0.0", "pkg:npm/twice@3.0.0",
    ]);
    for (const text of ['"one"', '"two"', '"three"']) assert.ok(r.code.includes(text), `the bundle holds the twice that exports ${text}`);
    assert.ok(!purls.some((p) => p.includes("unused")));
    assert.deepEqual(purls, [...purls].sort());
    const scoped = r.sbom.components.find((c) => c.name === "pkg");
    assert.equal(scoped.group, "@scope");
    assert.ok(r.sbom.components.some((c) => c.purl?.startsWith("pkg:npm/%40legibleapps/sdk@")), "the SDK is imported");
    assert.equal(r.sbom.metadata.properties[0].value, "none");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("a pnpm layout ships and lists both versions of a package, and a scoped one", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-pnpm-"));
  try {
    const r = await buildApp(pnpmApp(work));
    for (const text of ['"one"', '"two"', '"scoped"']) assert.ok(r.code.includes(text), `the bundle holds ${text}`);
    const purls = r.sbom.components.map((c) => c.purl);
    assert.deepEqual(purls.filter((p) => p.startsWith("pkg:npm/")), ["pkg:npm/%40s/p@1.0.0", "pkg:npm/twice@1.0.0", "pkg:npm/twice@2.0.0"]);
    // Labelled by the store folder that holds each copy, never by a machine path.
    assert.ok(r.code.includes("app/node_modules/.pnpm/twice@1.0.0/twice@1.0.0/index.js"));
    assert.ok(r.code.includes("app/node_modules/.pnpm/twice@2.0.0/twice@2.0.0/index.js"));
    assert.ok(r.code.includes("app/node_modules/.pnpm/@s+p@1.0.0/@s/p@1.0.0/index.js"));
    assert.ok(!r.code.includes(work), "no machine path in the code");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("two npm copies of one version that resolve different dependencies both ship", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-npm-copies-"));
  try {
    const r = await buildApp(npmCopiesApp(work));
    for (const text of ['"react17"', '"react18"']) assert.ok(r.code.includes(text), `the bundle holds ${text}`);
    const purls = r.sbom.components.map((c) => c.purl).filter((p) => p.startsWith("pkg:npm/"));
    assert.deepEqual(purls, ["pkg:npm/a@1.0.0", "pkg:npm/b@1.0.0", "pkg:npm/foo@1.0.0", "pkg:npm/react@17.0.0", "pkg:npm/react@18.0.0"]);
    assert.ok(r.code.includes("app/node_modules/a@1.0.0/node_modules/foo@1.0.0/index.js"));
    assert.ok(r.code.includes("app/node_modules/b@1.0.0/node_modules/foo@1.0.0/index.js"));
    assert.ok(r.code.includes("app/node_modules/a@1.0.0/index.js"), "a top-level package is just name@version");
    assert.ok(!r.code.includes(work), "no machine path in the code");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("two pnpm peer variants of one version both ship, each with its own peer", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-pnpm-peers-"));
  try {
    const r = await buildApp(pnpmPeersApp(work));
    for (const text of ['"react17"', '"react18"']) assert.ok(r.code.includes(text), `the bundle holds ${text}`);
    const purls = r.sbom.components.map((c) => c.purl).filter((p) => p.startsWith("pkg:npm/"));
    assert.deepEqual(purls, ["pkg:npm/a@1.0.0", "pkg:npm/b@1.0.0", "pkg:npm/foo@1.0.0", "pkg:npm/react@17.0.0", "pkg:npm/react@18.0.0"]);
    assert.ok(r.code.includes("app/node_modules/.pnpm/foo@1.0.0_react@17.0.0/foo@1.0.0/index.js"));
    assert.ok(r.code.includes("app/node_modules/.pnpm/foo@1.0.0_react@18.0.0/foo@1.0.0/index.js"));
    assert.ok(!r.code.includes(work), "no machine path in the code");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// The app's own copy of marked, at the version this repository's SDK uses,
// is a different folder from the SDK's: each tree's packages are labelled by
// the tree (app/node_modules/..., source/node_modules/...), so both ship.
test("an app with its own copy of the SDK's marked builds, both copies ship, and marked is listed once", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-own-marked-"));
  try {
    const app = abApp(work, "own-marked");
    writeFileSync(join(app, "src/index.js"), [
      'import { LegibleApp } from "legible:app";',
      'import { markdown } from "@legibleapps/sdk";',
      'import { marked } from "marked";',
      "export class App extends LegibleApp {",
      '  async fetch() { return new Response(markdown("*a*") + marked.parse("*b*")); }',
      "}",
      "",
    ].join("\n"));
    cpSync(MARKED, join(app, "node_modules/marked"), { recursive: true });
    const version = JSON.parse(readFileSync(join(MARKED, "package.json"), "utf8")).version;
    const r = await buildApp(app);
    assert.ok(r.code.includes(`app/node_modules/marked@${version}/lib/marked.esm.js`), "the app's copy ships");
    assert.ok(r.code.includes(`source/node_modules/marked@${version}/lib/marked.esm.js`), "the SDK's copy ships");
    const purls = r.sbom.components.map((c) => c.purl);
    assert.deepEqual(purls.filter((p) => p.startsWith("pkg:npm/")), [`pkg:npm/%40legibleapps/sdk@${SDK_VERSION}`, `pkg:npm/marked@${version}`]);
    assert.ok(!r.code.includes(work) && !r.code.includes(ROOT), "no machine path in the code");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("a package in this repository's node_modules is a package, not SDK code", () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-tree-"));
  try {
    const root = join(work, "node_modules/marked");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "marked", version: "1.2.3" }));
    writeFileSync(join(root, "m.js"), "x");
    writeFileSync(join(work, "sdk.js"), "y");
    const realOf = new Map([
      ["source/node_modules/marked@1.2.3/m.js", join(root, "m.js")],
      ["source/sdk/index.js", join(work, "sdk.js")],
    ]);
    const inputs = {};
    for (const label of realOf.keys()) inputs[`legible-app:${label}`] = { bytesInOutput: 1 };
    const { components, source } = codeComponents({ outputs: { "out.js": { inputs } } }, realOf);
    assert.deepEqual(components.map((c) => c.purl), ["pkg:npm/marked@1.2.3"]);
    assert.deepEqual(source, ["source/sdk/index.js"], "legibleapps:sha256 covers only the SDK's own files");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// A workspace: foo is hoisted to the root's node_modules. The app's own
// folder getting a node_modules (here only an empty .cache) changes nothing.
test("a workspace app's hoisted packages keep their labels when the app gets a node_modules of its own", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-hoisted-"));
  try {
    const root = join(work, "root");
    mkdirSync(join(root, "packages"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "root", workspaces: ["packages/*"] }));
    pkg(root, "foo", "1.0.0", { "index.js": 'export default "foo";' });
    const app = abApp(join(root, "packages"), "app");
    writeFileSync(join(app, "src/index.js"), [
      'import { LegibleApp } from "legible:app";',
      'import foo from "foo";',
      "export class App extends LegibleApp {",
      "  async fetch() { return new Response(foo); }",
      "}",
      "",
    ].join("\n"));
    const before = await buildApp(app);
    assert.ok(before.code.includes("app/^/^/node_modules/foo@1.0.0/index.js"), "the hoisted foo is the app's, two folders up");
    mkdirSync(join(app, "node_modules/.cache"), { recursive: true });
    const after = await buildApp(app);
    assert.equal(after.manifest.bundleHash, before.manifest.bundleHash);
    assert.equal(after.code, before.code);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// A workspace where the app's folder and the root each have foo@1.0.0: the
// app's own for the app, the root's for bar, hoisted beside it. Both ship.
test("a workspace app's own copy and the root's copy of one version both ship", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-nested-ws-"));
  try {
    const root = join(work, "root");
    mkdirSync(join(root, "packages"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "root", workspaces: ["packages/*"] }));
    pkg(root, "foo", "1.0.0", { "index.js": 'export default "rootfoo";' });
    pkg(root, "bar", "2.0.0", { "index.js": 'import foo from "foo"; export default "bar" + foo;' });
    const app = abApp(join(root, "packages"), "app");
    pkg(app, "foo", "1.0.0", { "index.js": 'export default "appfoo";' });
    writeFileSync(join(app, "src/index.js"), [
      'import { LegibleApp } from "legible:app";',
      'import foo from "foo";',
      'import bar from "bar";',
      "export class App extends LegibleApp {",
      "  async fetch() { return new Response(foo + bar); }",
      "}",
      "",
    ].join("\n"));
    const r = await buildApp(app);
    for (const text of ['"appfoo"', '"rootfoo"']) assert.ok(r.code.includes(text), `the bundle holds ${text}`);
    assert.ok(r.code.includes("app/node_modules/foo@1.0.0/index.js"));
    assert.ok(r.code.includes("app/^/^/node_modules/foo@1.0.0/index.js"));
    const purls = r.sbom.components.map((c) => c.purl).filter((p) => p.startsWith("pkg:npm/"));
    assert.deepEqual(purls, ["pkg:npm/bar@2.0.0", "pkg:npm/foo@1.0.0"]);
    assert.ok(!r.code.includes(work), "no machine path in the code");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// A worktree or CI checkout often shares an install: the app's node_modules
// is a symlink to it. That is still the app's own tree.
test("an app whose node_modules is a symlink builds as with a real one", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-linked-nm-"));
  try {
    const build = async (name, linked) => {
      const app = abApp(work, name);
      writeFileSync(join(app, "src/index.js"), [
        'import { LegibleApp } from "legible:app";',
        'import foo from "foo";',
        "export class App extends LegibleApp {",
        "  async fetch() { return new Response(foo); }",
        "}",
        "",
      ].join("\n"));
      writeFileSync(join(app, "legible-app.json"), JSON.stringify({
        id: "sbom-linked", title: "SBOM linked", version: 1, compatibilityDate: "2026-01-01", audience: "staff", limits: { cpuMs: 1000 },
      }));
      const into = linked ? join(work, "cache/x") : app;
      pkg(into, "foo", "1.0.0", { "index.js": 'export default "foo";' });
      if (linked) symlinkSync(join(into, "node_modules"), join(app, "node_modules"));
      return buildApp(app);
    };
    const real = await build("real", false);
    const linked = await build("linked", true);
    assert.ok(real.code.includes("app/node_modules/foo@1.0.0/index.js"));
    assert.ok(linked.code.includes("app/node_modules/foo@1.0.0/index.js"));
    assert.equal(linked.manifest.bundleHash, real.manifest.bundleHash);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// treeOf with made-up folders: nothing is written above the temp dirs.
test("a package's tree: the repository's, each level of the app's, never above the checkout", () => {
  const nms = {
    "/home/u/repo": "/home/u/repo/node_modules",
    "/home/u": "/home/u/node_modules",
    "/home/u/repo/apps/a": "/cache/shared/node_modules",
    "/w/ws": "/w/ws/node_modules",
  };
  const nmRealOf = (dir) => nms[dir] ?? null;
  const inRepo = makeTreeOf("/home/u/repo/apps/a", "/home/u/repo", nmRealOf);
  assert.equal(inRepo("/home/u/repo/node_modules"), "source/");
  assert.equal(inRepo("/cache/shared/node_modules"), "app/", "the app's symlinked node_modules is its own");
  assert.equal(inRepo("/home/u/repo/apps/node_modules"), "app/^/");
  assert.equal(inRepo("/home/u/node_modules"), "", "above the checkout is not the app's");
  assert.equal(inRepo("/node_modules"), "");
  const outside = makeTreeOf("/w/ws/packages/app", "/home/u/repo", nmRealOf);
  assert.equal(outside("/w/ws/node_modules"), "app/^/^/");
  assert.equal(outside("/w/ws/packages/app/node_modules"), "app/");
  assert.equal(outside("/home/u/repo/node_modules"), "source/");
  assert.equal(outside("/elsewhere/node_modules"), "");
});

// a/lib/node_modules/foo and a/node_modules/foo are two folders the scheme
// labels alike (a's chain, then foo@1.0.0): the build must fail, not ship one.
test("two package folders with one label fail the build, naming both", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-guard-"));
  try {
    const app = abApp(work, "guard");
    writeFileSync(join(app, "src/index.js"), [
      'import { LegibleApp } from "legible:app";',
      'import a from "a";',
      "export class App extends LegibleApp {",
      "  async fetch() { return new Response(a); }",
      "}",
      "",
    ].join("\n"));
    pkg(app, "a", "1.0.0", {
      "index.js": 'import foo from "foo"; import lib from "./lib/index.js"; export default foo + lib;',
      "lib/index.js": 'import foo from "foo"; export default foo;',
    });
    pkg(app, "a/node_modules/foo", "1.0.0", { "index.js": 'export default "outer";' });
    pkg(app, "a/lib/node_modules/foo", "1.0.0", { "index.js": 'export default "inner";' });
    await assert.rejects(buildApp(app), (e) => {
      assert.match(e.message, /app\/node_modules\/a@1\.0\.0\/node_modules\/foo@1\.0\.0: two copies of this package/);
      assert.ok(e.message.includes(join(app, "node_modules/a/node_modules/foo")), "names a/node_modules/foo");
      assert.ok(e.message.includes(join(app, "node_modules/a/lib/node_modules/foo")), "names a/lib/node_modules/foo");
      return true;
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("legibleapps:sha256 length-prefixes each label and its bytes", () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-hash-"));
  try {
    const sha = (files) => {
      const realOf = new Map();
      for (const [label, text] of Object.entries(files)) {
        const real = join(work, String(realOf.size));
        writeFileSync(real, text);
        realOf.set(label, real);
      }
      return sourceComponent(Object.keys(files), realOf).properties.find((p) => p.name === "legibleapps:sha256").value;
    };
    // Without a length on each part these two would hash the same bytes.
    assert.notEqual(sha({ "source/ab": "c" }), sha({ "source/a": "bc" }));
    const want = createHash("sha256").update("8\0source/a2\0bc").digest("hex");
    assert.equal(sha({ "source/a": "bc" }), want);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("the handbook app lists marked and the SDK, and nothing of the runtime", async () => {
  const r = await buildApp(handbook());
  const version = JSON.parse(readFileSync(join(MARKED, "package.json"), "utf8")).version;
  assert.ok(r.sbom.components.some((c) => c.purl === `pkg:npm/marked@${version}`));
  const own = r.sbom.components.find((c) => c.purl?.startsWith("pkg:npm/%40legibleapps/sdk@"));
  assert.match(own.properties.find((p) => p.name === "legibleapps:sha256").value, /^[0-9a-f]{64}$/);
  assert.deepEqual(own.properties.find((p) => p.name === "legibleapps:built-from"), { name: "legibleapps:built-from", value: "source" });
  assert.ok(!JSON.stringify(r.sbom).includes("cloudflare"));
});

test("the SBOM has no serial number or timestamp, and is written beside the bundle", async () => {
  const r = await buildApp(handbook());
  assert.equal(r.sbom.bomFormat, "CycloneDX");
  assert.equal(r.sbom.specVersion, "1.6");
  assert.equal(r.sbom.serialNumber, undefined);
  assert.equal(r.sbom.metadata.timestamp, undefined);
  assert.equal(readFileSync(join(r.dir, "sbom.cdx.json"), "utf8"), sbomText(r.sbom));
});

test("the SBOM is not part of the bundle hash", async () => {
  const r = await buildApp(handbook());
  assert.equal(r.manifest.bundleHash, await bundleHashOf(r.code, r.assets));
  assert.ok(!readFileSync(join(r.dir, "bundle.json"), "utf8").includes("CycloneDX"));
  assert.ok(existsSync(join(r.dir, "sbom.cdx.json")));
});

// Fixture apps are built in a temp copy outside the repository.
function copyApp(work, from) {
  const app = join(work, from.split("/").at(-1));
  cpSync(join(ROOT, from), app, { recursive: true });
  return app;
}
const staticFilesOf = (sbom) => sbom.metadata.properties.find((p) => p.name === "legibleapps:static-files").value;

test("source maps name the packages in the static files", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-maps-"));
  try {
    const app = copyApp(work, "test/sbom-apps/maps");
    pkg(app, "plain", "1.2.3", { "index.js": "export default 1;" });
    const r = await buildApp(app);
    assert.equal(staticFilesOf(r.sbom), "source-maps");
    assert.ok(r.sbom.components.some((c) => c.purl === "pkg:npm/plain@1.2.3"));
    assert.ok(!JSON.stringify(r.sbom).includes(work), "no machine path");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("without a map, the lockfile's non-dev packages are listed", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-lock-"));
  try {
    const r = await buildApp(copyApp(work, "test/sbom-apps/lock"));
    assert.equal(staticFilesOf(r.sbom), "lockfile");
    const purls = r.sbom.components.map((c) => c.purl);
    for (const p of ["pkg:npm/%40scope/shipped@4.0.1", "pkg:npm/shipped@1.0.0", "pkg:npm/inner@0.2.0"]) assert.ok(purls.includes(p), p);
    assert.ok(!purls.some((p) => p.includes("tooling")));
    const shipped = r.sbom.components.find((c) => c.purl === "pkg:npm/shipped@1.0.0");
    assert.deepEqual(shipped.properties, [{ name: "legibleapps:found-by", value: "lockfile" }]);
    assert.deepEqual(purls, [...purls].sort());
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("static files with no map or lockfile are unaccounted, and the build still works", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-probe-"));
  try {
    const r = await buildApp(copyApp(work, "conformance/apps/probe-files"));
    assert.equal(staticFilesOf(r.sbom), "unaccounted");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("built in place, the repository's own lockfile is not the app's: unaccounted", async () => {
  // This repository's package.json declares workspaces (sdk, cli and
  // conformance), not the apps in it, so its package-lock.json says nothing about them.
  const r = await buildApp(join(ROOT, "conformance/apps/probe-files"));
  rmSync(r.dir, { recursive: true, force: true });
  assert.equal(staticFilesOf(r.sbom), "unaccounted");
});

test("a workspace root's lockfile above the app is used; a plain ancestor's is not", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-ws-"));
  try {
    const root = join(work, "root");
    mkdirSync(join(root, "apps"), { recursive: true });
    const app = join(root, "apps/lock");
    cpSync(join(ROOT, "test/sbom-apps/lock"), app, { recursive: true });
    cpSync(join(app, "package-lock.json"), join(root, "package-lock.json"));
    rmSync(join(app, "package-lock.json"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "root", workspaces: ["apps/*"] }));
    const r = await buildApp(app);
    assert.equal(staticFilesOf(r.sbom), "lockfile");
    assert.ok(r.sbom.components.some((c) => c.purl === "pkg:npm/shipped@1.0.0"));

    // Not a workspace root: its lockfile isn't the app's.
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "root" }));
    assert.equal(staticFilesOf((await buildApp(app)).sbom), "unaccounted");

    // A workspace root that doesn't list the app: its lockfile isn't the app's either.
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "root", workspaces: ["packages/*"] }));
    assert.equal(staticFilesOf((await buildApp(app)).sbom), "unaccounted");

    // The walk stops at the first workspace root, even one with no lockfile.
    const inner = join(root, "apps/inner");
    mkdirSync(inner);
    cpSync(app, join(inner, "lock"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "root", workspaces: ["apps/*"] }));
    writeFileSync(join(inner, "package.json"), JSON.stringify({ name: "inner", workspaces: ["*"] }));
    assert.equal(staticFilesOf((await buildApp(join(inner, "lock"))).sbom), "unaccounted");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("an app without assets says none", async () => {
  const r = await buildApp(handbook());
  assert.equal(staticFilesOf(r.sbom), "none");
});

// A copy of the lock app with its package-lock.json replaced by `lock`.
async function lockWith(lock) {
  const work = mkdtempSync(join(tmpdir(), "sbom-lockv-"));
  try {
    const app = copyApp(work, "test/sbom-apps/lock");
    writeFileSync(join(app, "package-lock.json"), typeof lock === "string" ? lock : JSON.stringify(lock));
    return (await buildApp(app)).sbom;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test("a lockfileVersion 1 lockfile lists its non-dev packages, nested ones too", async () => {
  const sbom = await lockWith({
    lockfileVersion: 1,
    dependencies: {
      shipped: { version: "1.0.0", dependencies: { inner: { version: "0.2.0" }, devinner: { version: "1.1.1", dev: true } } },
      tooling: { version: "7.7.7", dev: true },
    },
  });
  assert.equal(staticFilesOf(sbom), "lockfile");
  const purls = sbom.components.map((c) => c.purl);
  assert.ok(purls.includes("pkg:npm/shipped@1.0.0") && purls.includes("pkg:npm/inner@0.2.0"));
  assert.ok(!purls.some((p) => p.includes("tooling") || p.includes("devinner")));
});

test("a lockfile with only dev packages, or one that is not JSON, is unaccounted", async () => {
  const dev = await lockWith({ lockfileVersion: 3, packages: { "": {}, "node_modules/tooling": { version: "1.0.0", dev: true } } });
  assert.equal(staticFilesOf(dev), "unaccounted");
  assert.ok(!dev.components.some((c) => c.purl.includes("tooling")));
  assert.equal(staticFilesOf(await lockWith("{ not json")), "unaccounted");
});

test("a bundle carries the licence notices of the packages in it, and the SBOM their licences", async () => {
  const work = mkdtempSync(join(tmpdir(), "sbom-notice-"));
  try {
    const r = await buildApp(copyApp(work, "test/apps/handbook"));
    assert.ok(r.code.startsWith("/*!\n * Licences of the packages bundled here"), "the notices lead the code");
    assert.match(r.code, /\* marked \d+\.\d+\.\d+ \(MIT\)/);
    assert.match(r.code, /Copyright \(c\) 2011-\d{4}, Christopher Jeffrey/, "marked's own notice, from its licence file");
    const marked = r.sbom.components.find((c) => c.name === "marked");
    assert.deepEqual(marked.licenses, [{ license: { id: "MIT" } }]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("a notice can't end the comment it is in, and a bundle with no packages has none", () => {
  const c = noticesComment([{ name: "evil", version: "1.0.0", licenses: [{ expression: "MIT OR Apache-2.0" }], text: "end */ here" }]);
  assert.equal(c.match(/\*\//g).length, 1, "only the comment's own end");
  assert.match(c, /evil 1\.0\.0 \(MIT OR Apache-2\.0\)/);
  assert.equal(noticesComment([]), "");
});
