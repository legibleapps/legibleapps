// What a bundle is: an app's code, its static files and its Typst files, under one hash.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildApp, printWarnings } from "../cli/build.mjs";
import { assetPathError, bundleHashOf, contentTypeOf, nativeAppsError, typstPathError } from "../cli/lib/bundle.js";

const sha = (s) => createHash("sha256").update(s).digest("hex");
// A file is named in a bundle by the SHA-256 of its bytes.
const bytes = (s) => sha(s);

test("a bundle with no files is hashed as its code alone, as before", async () => {
  assert.equal(await bundleHashOf("export default 1", {}), sha("export default 1"));
  assert.equal(await bundleHashOf("export default 1", undefined), sha("export default 1"));
});

test("files change the hash", async () => {
  const code = "export default 1";
  const plain = await bundleHashOf(code, {});
  const one = await bundleHashOf(code, { "index.html": bytes("<p>hi</p>") });
  assert.notEqual(one, plain);
  assert.notEqual(await bundleHashOf(code, { "index.html": bytes("<p>ho</p>") }), one, "a file's content");
  assert.notEqual(await bundleHashOf(code, { "other.html": bytes("<p>hi</p>") }), one, "a file's path");
  assert.notEqual(await bundleHashOf("export default 2", { "index.html": bytes("<p>hi</p>") }), one, "the code");
});

test("the order files are listed in does not change the hash", async () => {
  const a = await bundleHashOf("x", { "a.js": bytes("1"), "b.js": bytes("2") });
  const b = await bundleHashOf("x", { "b.js": bytes("2"), "a.js": bytes("1") });
  assert.equal(a, b);
});

test("content cannot be moved between files without changing the hash", async () => {
  const a = await bundleHashOf("x", { "a": bytes("1"), "b": bytes("2") });
  const b = await bundleHashOf("x", { "a": bytes("2"), "b": bytes("1") });
  assert.notEqual(a, b);
});

test("asset paths are plain relative paths", () => {
  for (const ok of ["index.html", "assets/app-3f2a.js", "a/b/c.d.css", "fonts/Inter_18pt-Regular.woff2"]) {
    assert.equal(assetPathError(ok), null, ok);
  }
  for (const bad of ["", "/index.html", "../x", "a/../b", "a//b", "a/./b", "a\\b", "a/", ".env", "a/.hidden", "a b.js", "x".repeat(300),
    "api/data.json", "_legible/session", "auth/logout"]) {
    assert.equal(typeof assetPathError(bad), "string", JSON.stringify(bad));
  }
});

test("content types by extension, with a safe default", () => {
  assert.equal(contentTypeOf("index.html"), "text/html; charset=utf-8");
  assert.equal(contentTypeOf("assets/app.js"), "text/javascript; charset=utf-8");
  assert.equal(contentTypeOf("a.mjs"), "text/javascript; charset=utf-8");
  assert.equal(contentTypeOf("a.css"), "text/css; charset=utf-8");
  assert.equal(contentTypeOf("a.json"), "application/json");
  assert.equal(contentTypeOf("a.svg"), "image/svg+xml");
  assert.equal(contentTypeOf("a.PNG"), "image/png");
  assert.equal(contentTypeOf("a.woff2"), "font/woff2");
  assert.equal(contentTypeOf("a.wasm"), "application/wasm");
  assert.equal(contentTypeOf("a.unknown"), "application/octet-stream");
  assert.equal(contentTypeOf("noextension"), "application/octet-stream");
});

// Typst files (app contract § Rendering): in the hash after the static
// files, each named typst:<path>.
test("a bundle with no Typst files hashes as it did before them", async () => {
  const files = { "index.html": bytes("<p>hi</p>") };
  assert.equal(await bundleHashOf("x", files, {}), await bundleHashOf("x", files));
  assert.equal(await bundleHashOf("x", {}, undefined), sha("x"));
});

test("Typst files are hashed as the contract says, after the static files", async () => {
  const code = "export default 1";
  const want = sha([
    `legible-app-bundle/v1 ${sha(code)}`,
    `${bytes("<p>hi</p>")} index.html`,
    `${bytes("#lorem(5)")} typst:a.typ`,
    `${bytes("#lorem(9)")} typst:b/c.typ`,
  ].join("\n") + "\n");
  const got = await bundleHashOf(code, { "index.html": bytes("<p>hi</p>") }, { "b/c.typ": bytes("#lorem(9)"), "a.typ": bytes("#lorem(5)") });
  assert.equal(got, want);
  // Only Typst files: the same lines, with no static ones.
  assert.equal(await bundleHashOf(code, {}, { "a.typ": bytes("#lorem(5)") }),
    sha(`legible-app-bundle/v1 ${sha(code)}\n${bytes("#lorem(5)")} typst:a.typ\n`));
});

test("a file can't move between the static files and the Typst files unnoticed", async () => {
  const f = { "a.typ": bytes("#lorem(5)") };
  assert.notEqual(await bundleHashOf("x", f, {}), await bundleHashOf("x", {}, f));
});

test("Typst paths are plain relative paths, and may start with a reserved segment", () => {
  for (const ok of ["letter.typ", "fonts/Inter-Regular.otf", "api/data.json", "auth/x.typ"]) assert.equal(typstPathError(ok), null, ok);
  for (const bad of ["", "/abs.typ", "../up.typ", "a/../b.typ", ".hidden", "a//b", "a:b.typ", "a b.typ"]) assert.notEqual(typstPathError(bad), null, bad);
});

test("no Typst file is under call/, where a render puts the call's own files", () => {
  for (const bad of ["call/main.typ", "call/data/x.json"]) assert.match(typstPathError(bad), /call's own files/, bad);
  for (const ok of ["calls/x.typ", "a/call/x.typ", "call.typ"]) assert.equal(typstPathError(ok), null, ok);
});

test("a manifest's nativeApps is checked as the contract says", () => {
  const good = { profile: "native-apps/1", paths: ["PUT /v1/report", "GET /items/{id}"], enroll: ["token"] };
  assert.equal(nativeAppsError(good), null);
  const bad = (over) => assert.ok(nativeAppsError({ ...good, ...over }), JSON.stringify(over));
  bad({ profile: "native-apps" });
  bad({ paths: [] });
  bad({ paths: Array.from({ length: 51 }, (_, i) => `GET /p${i}`) });
  bad({ paths: ["get /x"] });
  bad({ paths: ["GET x"] });
  bad({ paths: ["GET /a//b"] });
  bad({ paths: ["GET /a/{}"] });
  bad({ paths: ["GET /_legible/native/self"] });
  bad({ paths: ["GET /x", "GET /x"] });
  bad({ enroll: [] });
  bad({ enroll: ["mdm"] });
  bad({ enroll: ["token", "token"] });
  assert.ok(nativeAppsError(null));
});

// A throwaway app with static files under web/, built, then removed.
async function buildIcon(icon, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "icon-app-"));
  try {
    mkdirSync(join(dir, "src"));
    mkdirSync(join(dir, "web"));
    writeFileSync(join(dir, "src/index.js"), "export class App {}\n");
    writeFileSync(join(dir, "legible-app.json"), JSON.stringify({ id: "tech.example.icon", version: "1.0.0", assets: { dir: "web" }, icon }));
    for (const [path, bytes] of Object.entries(files)) writeFileSync(join(dir, "web", path), bytes);
    return await buildApp(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A PNG header saying width x height: all the size check reads.
function png(width, height) {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

test("a build warns about an icon that is not square", async () => {
  const built = await buildIcon("icon.png", { "icon.png": png(32, 16), "index.html": "<p>hi</p>" });
  assert.deepEqual(built.warnings, ["icon: icon.png is not square (32×16)"]);
});

test("a build warns about an icon it will ignore", async () => {
  assert.deepEqual((await buildIcon("missing.png")).warnings, ["icon: missing.png is not in files"]);
  assert.deepEqual((await buildIcon("nope")).warnings, ['icon: "nope" is neither one emoji nor an .svg or .png in files']);
});

test("a build with a square icon file, an emoji or no icon has no warnings", async () => {
  assert.deepEqual((await buildIcon("icon.png", { "icon.png": png(16, 16) })).warnings, []);
  assert.deepEqual((await buildIcon("💡")).warnings, []);
  assert.deepEqual((await buildIcon(undefined)).warnings, []);
});

test("printWarnings writes each distinct warning once to stderr, in order, local first", () => {
  const lines = [];
  const write = console.error;
  console.error = (line) => lines.push(line);
  try {
    printWarnings(["icon: a.png is not square (32×16)", "icon: b is not in files"], ["icon: b is not in files", "icon: host says"]);
    printWarnings([], undefined);
  } finally {
    console.error = write;
  }
  assert.deepEqual(lines, ["warning: icon: a.png is not square (32×16)", "warning: icon: b is not in files", "warning: icon: host says"]);
});
