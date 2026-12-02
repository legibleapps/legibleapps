// The fonts among an app's Typst files (app contract § Rendering): each
// needs a licence file beside it and an fsType that lets a PDF embed it,
// and the SBOM lists each.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildApp } from "../cli/build.mjs";
import { embeddingError, fsTypesOf, licenceBeside } from "../cli/lib/fonts.js";

const PROBE = new URL("../conformance/apps/probe-typst/", import.meta.url).pathname;
const FONT = readFileSync(join(PROBE, "typst/fonts/AtkinsonHyperlegible-Regular.ttf"));

// A font as small as the checks need: an sfnt header, one table record and
// an OS/2 table whose fsType is `fsType` (no OS/2 table for null).
function sfnt(fsType) {
  const tables = fsType === null ? 0 : 1;
  const b = new Uint8Array(12 + 16 * tables + (tables ? 10 : 0));
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x00010000);
  v.setUint16(4, tables);
  if (tables) {
    b.set([0x4f, 0x53, 0x2f, 0x32], 12); // "OS/2"
    v.setUint32(12 + 8, 28);
    v.setUint32(12 + 12, 10);
    v.setUint16(28 + 8, fsType);
  }
  return b;
}

// A collection of the fonts given.
function ttc(...fonts) {
  const head = 12 + 4 * fonts.length;
  const b = new Uint8Array(head + fonts.reduce((n, f) => n + f.length, 0));
  const v = new DataView(b.buffer);
  b.set([0x74, 0x74, 0x63, 0x66]); // "ttcf"
  v.setUint32(4, 0x00010000);
  v.setUint32(8, fonts.length);
  let at = head;
  fonts.forEach((f, i) => {
    // Offsets in a collection are from its start: move each font's OS/2 offset.
    const copy = f.slice();
    const cv = new DataView(copy.buffer);
    if (cv.getUint16(4)) cv.setUint32(12 + 8, cv.getUint32(12 + 8) + at);
    v.setUint32(12 + 4 * i, at);
    b.set(copy, at);
    at += f.length;
  });
  return b;
}

test("a real font and the synthetic ones read as fonts", () => {
  assert.deepEqual(fsTypesOf(FONT), [0]);
  assert.deepEqual(fsTypesOf(sfnt(8)), [8]);
  assert.deepEqual(fsTypesOf(sfnt(null)), [0], "no OS/2 table: no restriction");
  assert.deepEqual(fsTypesOf(ttc(sfnt(0), sfnt(4))), [0, 4]);
});

test("a font may be embedded unless its licence restricts it or allows only bitmaps", () => {
  for (const ok of [0, 0x0004, 0x0008, 0x0006, 0x0100]) assert.equal(embeddingError(sfnt(ok)), null, `fsType ${ok}`);
  assert.match(embeddingError(sfnt(0x0002)), /forbids embedding/);
  assert.match(embeddingError(sfnt(0x0204)), /only its bitmaps/);
  assert.match(embeddingError(ttc(sfnt(0), sfnt(0x0002))), /forbids embedding/, "any font in a collection");
  assert.match(embeddingError(new Uint8Array(40)), /not a font file/);
  assert.match(embeddingError(new TextEncoder().encode("#lorem(5)")), /not a font file/);
});

test("a licence file beside a font is one named for a licence, in its own folder", () => {
  const paths = ["a.ttf", "fonts/b.otf", "fonts/OFL-B.txt", "fonts/sub/c.ttf", "LICENSE", "x/d.ttf", "x/licence.md", "y/e.ttf", "y/readme.txt", "y/z/COPYING"];
  assert.equal(licenceBeside("a.ttf", paths), "LICENSE");
  assert.equal(licenceBeside("fonts/b.otf", paths), "fonts/OFL-B.txt");
  assert.equal(licenceBeside("fonts/sub/c.ttf", paths), null, "not from the folder above");
  assert.equal(licenceBeside("x/d.ttf", paths), "x/licence.md");
  assert.equal(licenceBeside("y/e.ttf", paths), null, "not from a folder below, nor a readme");
});

// A copy of the rendering probe to build, changed by `change(dir)`.
async function buildProbe(change) {
  const dir = mkdtempSync(join(tmpdir(), "probe-typst-"));
  try {
    cpSync(PROBE, dir, { recursive: true, filter: (p) => !p.includes(".legible-app") });
    change?.(dir);
    return await buildApp(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the build lists each font in the SBOM, with its hash and licence file", async () => {
  const built = await buildProbe();
  const fonts = built.sbom.components.filter((c) => c.type === "file");
  assert.equal(fonts.length, 1);
  assert.equal(fonts[0]["bom-ref"], "typst:fonts/AtkinsonHyperlegible-Regular.ttf");
  assert.equal(fonts[0].hashes[0].content, built.typst["fonts/AtkinsonHyperlegible-Regular.ttf"]);
  assert.deepEqual(fonts[0].properties.find((p) => p.name === "legibleapps:licence-file"), { name: "legibleapps:licence-file", value: "fonts/OFL-AtkinsonHyperlegible.txt" });
});

test("the build refuses a font with no licence beside it", async () => {
  await assert.rejects(buildProbe((dir) => rmSync(join(dir, "typst/fonts/OFL-AtkinsonHyperlegible.txt"))), /fonts\/AtkinsonHyperlegible-Regular\.ttf: a font needs its licence beside it/);
});

test("the build refuses a Typst file under call/", async () => {
  await assert.rejects(buildProbe((dir) => { mkdirSync(join(dir, "typst/call"), { recursive: true }); writeFileSync(join(dir, "typst/call/main.typ"), "x"); }), /typst\/call\/main\.typ: \/call\/ is where a render puts the call's own files/);
});

test("the build refuses a font whose licence forbids embedding it", async () => {
  await assert.rejects(buildProbe((dir) => writeFileSync(join(dir, "typst/fonts/Restricted.otf"), sfnt(0x0002))), /fonts\/Restricted\.otf: its licence forbids embedding it/);
});
