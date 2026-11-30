// What a bundle is: an app's code and its static files, under one hash.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { assetPathError, bundleHashOf, contentTypeOf } from "../cli/lib/bundle.js";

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
