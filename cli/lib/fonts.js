// The fonts among an app's Typst files (app contract § Rendering): which
// files are fonts, the licence file each must have beside it, and whether
// its licence lets a PDF embed it (OpenType's OS/2 fsType). Pure, with no
// dependency: the build refuses what fails here.

export const FONT_FILE = /\.(ttf|otf|ttc)$/i;

// A licence file's name: LICENSE, LICENCE, COPYING or OFL, in any case, alone
// or with a suffix (LICENSE.txt, OFL-Inter.txt).
const LICENCE_FILE = /^(licen[cs]e|copying|ofl)([-_.].*)?$/i;

const dirOf = (path) => path.slice(0, path.lastIndexOf("/") + 1);
const nameOf = (path) => path.slice(path.lastIndexOf("/") + 1);

// The licence file in the font's own folder (the first by path), or null.
export function licenceBeside(path, paths) {
  const dir = dirOf(path);
  return [...paths].sort().find((p) => p !== path && dirOf(p) === dir && LICENCE_FILE.test(nameOf(p))) ?? null;
}

const tag = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

// The fsType of each font in the file (one, or each in a collection), or
// throws for bytes that aren't an OpenType or TrueType font. A font with no
// OS/2 table has 0: installable, no restriction.
export function fsTypesOf(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const need = (end) => { if (end > b.length) throw new Error("not a font file: it ends too soon"); };
  need(12);
  let starts = [0];
  if (tag(b, 0) === "ttcf") {
    const n = view.getUint32(8);
    need(12 + 4 * n);
    starts = Array.from({ length: n }, (_, i) => view.getUint32(12 + 4 * i));
  }
  return starts.map((at) => {
    need(at + 12);
    const version = view.getUint32(at);
    if (![0x00010000, 0x4f54544f, 0x74727565].includes(version)) throw new Error("not a font file: no OpenType or TrueType header");
    const tables = view.getUint16(at + 4);
    need(at + 12 + 16 * tables);
    for (let i = 0; i < tables; i++) {
      const rec = at + 12 + 16 * i;
      if (tag(b, rec) !== "OS/2") continue;
      const os2 = view.getUint32(rec + 8);
      need(os2 + 10);
      return view.getUint16(os2 + 8);
    }
    return 0;
  });
}

// Why a PDF may not embed this font, or null if it may. Restricted licence
// embedding (bit 1, with neither of the looser bits 2 and 3, as OpenType
// says the least restrictive set bit applies), and bitmap embedding only
// (bit 9), forbid embedding its outlines, which a PDF needs. Preview & print
// (bit 2) and editable (bit 3) allow it.
export function embeddingError(bytes) {
  let types;
  try { types = fsTypesOf(bytes); } catch (e) { return e.message; }
  for (const t of types) {
    if ((t & 0x000e) === 0x0002) return `its licence forbids embedding it (OS/2 fsType ${hex(t)}: restricted)`;
    if (t & 0x0200) return `its licence allows embedding only its bitmaps (OS/2 fsType ${hex(t)})`;
  }
  return null;
}

const hex = (n) => `0x${n.toString(16).padStart(4, "0")}`;
