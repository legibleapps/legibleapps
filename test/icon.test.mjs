// The icon field's rules: one emoji, or an .svg or .png in the app's files.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ICON_MAX_BYTES, ICON_TYPES, isIconEmoji, resolveIcon, squareWarning } from "../cli/lib/icon.js";

const utf8 = (s) => new TextEncoder().encode(s);
// An 8-byte signature and an IHDR chunk with that width and height.
const png = (w, h) => {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const v = new DataView(b.buffer);
  v.setUint32(8, 13);
  b.set(utf8("IHDR"), 12);
  v.setUint32(16, w);
  v.setUint32(20, h);
  return b;
};

const files = { "icon.svg": { hash: "a".repeat(64), size: 900 }, "big.png": { hash: "b".repeat(64), size: 65537 }, "x.gif": { hash: "c".repeat(64), size: 10 } };
const fileOf = async (p) => files[p] ?? null;
const r = (icon) => resolveIcon({ id: "x", icon }, fileOf);

test("the limits", () => {
  assert.equal(ICON_MAX_BYTES, 65536);
  assert.deepEqual(ICON_TYPES, { svg: "image/svg+xml", png: "image/png" });
  assert.equal(isIconEmoji("💡"), true);
  assert.equal(isIconEmoji(7), false);
});
test("one RGI emoji is an emoji", async () => {
  assert.deepEqual(await r("💡"), { kind: "emoji", emoji: "💡" });
  assert.deepEqual(await r("👍🏽"), { kind: "emoji", emoji: "👍🏽" });
});
test("no icon is none", async () => assert.deepEqual(await resolveIcon({ id: "x" }, fileOf), { kind: "none" }));
test("an svg or png in files is a file", async () =>
  assert.deepEqual(await r("icon.svg"), { kind: "file", path: "icon.svg", hash: "a".repeat(64), size: 900, type: "image/svg+xml" }));
test("what is ignored, and why", async () => {
  assert.equal((await r("🛡")).warning, 'icon: "🛡" is not one emoji: add U+FE0F after it');
  for (const v of ["💡💡", "💡​", "hello", "1"]) assert.equal((await r(v)).warning, `icon: ${JSON.stringify(v)} is neither one emoji nor an .svg or .png in files`);
  assert.equal((await r("x.gif")).warning, `icon: "x.gif" is neither one emoji nor an .svg or .png in files`);
  assert.equal((await r("missing.svg")).warning, "icon: missing.svg is not in files");
  assert.equal((await r("big.png")).warning, "icon: big.png is over 64 KiB");
  assert.equal((await r(7)).warning, "icon must be a string: one emoji, or an .svg or .png in files");
  assert.equal((await r("🛡")).kind, "ignored");
});
test("squareWarning reads a PNG's header and an SVG's viewBox", () => {
  assert.equal(squareWarning("i.png", png(32, 32)), null);
  assert.equal(squareWarning("i.png", png(32, 16)), "icon: i.png is not square (32×16)");
  assert.equal(squareWarning("i.svg", utf8('<svg viewBox="0 0 24 24">')), null);
  assert.equal(squareWarning("i.svg", utf8('<svg viewBox="0 0 40 20">')), "icon: i.svg is not square (40×20)");
  assert.equal(squareWarning("i.svg", utf8("<svg>")), null); // no size to read: no warning
});
test("squareWarning falls back to width and height, numbers only", () => {
  assert.equal(squareWarning("i.svg", utf8('<svg width="30" height="10">')), "icon: i.svg is not square (30×10)");
  assert.equal(squareWarning("i.svg", utf8('<svg width="10" height="10">')), null);
  assert.equal(squareWarning("i.svg", utf8('<svg width="100%" height="10">')), null);
  assert.equal(squareWarning("i.png", utf8("not a png")), null);
});
