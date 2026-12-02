// Malformed releases, for the releases/1 cases (run.test.mjs) and a runtime's own tests; good ones come from the CLI's `release`.
//
//   node conformance/release-damage.mjs unsigned APP_DIR OUT.zip
//   node conformance/release-damage.mjs tamper|bad-sig|dup-manifest|dotdot|unlisted SIGNED.zip OUT.zip
//   node conformance/release-damage.mjs no-sbom|bad-record SIGNED.zip OUT.zip KEY.json
//   node conformance/release-damage.mjs substitute SIGNED.zip OUT.zip OTHER-BUNDLE.json
//
// unsigned packs the app with no signature (packRelease without a key).
// no-sbom repacks a release without its SBOM (the record's sbom and the
// attachment dropped) and signs it again with the key: signed, so the only
// thing wrong with it is the missing SBOM. bad-record does the same with a
// record whose release is longer than the type allows (65 characters).
// tamper changes one byte of the bundle.json attachment after signing and
// writes the zip again with the same names; substitute puts another build's
// bundle.json, whole and consistent, in place of the one signed; bad-sig puts `not json` in place
// of manifest.sig. The rest keep the signed entries and add one a reader
// must refuse: a second manifest.json (one that says less), an entry named
// `../escape.txt`, or a file the manifest doesn't list.
import { readFileSync, writeFileSync } from "node:fs";
import { crc32 } from "node:zlib";
import { Bundle, BundleBuilder, signBundle } from "@legiblerecords/legible";
import { SCHEMA, packRelease } from "../cli/release.mjs";

const [mode, input, out, other] = process.argv.slice(2);
const MODES = ["unsigned", "tamper", "substitute", "bad-sig", "dup-manifest", "dotdot", "unlisted", "no-sbom", "bad-record"];
if (!out || !MODES.includes(mode)) throw new Error(`usage: release-damage.mjs ${MODES.join("|")} INPUT OUT.zip`);

if (mode === "unsigned") {
  writeFileSync(out, await packRelease({ appDir: input, sequence: 1, release: "unsigned" }));
} else if (mode === "no-sbom") {
  writeFileSync(out, resigned(readFileSync(input), readFileSync(other), ({ sbom, ...record }) => [record, [`files/${sbom.sha256}`]]));
} else if (mode === "bad-record") {
  writeFileSync(out, resigned(readFileSync(input), readFileSync(other), (record) => [{ ...record, release: "x".repeat(65) }, []]));
} else {
  const bytes = readFileSync(input);
  if (mode === "bad-sig") writeFileSync(out, tamper(bytes, null, new TextEncoder().encode("not json")));
  else if (mode === "dup-manifest") writeFileSync(out, tamper(bytes, null, null, [["manifest.json", Buffer.from("{}")]]));
  else if (mode === "dotdot") writeFileSync(out, tamper(bytes, null, null, [["../escape.txt", Buffer.from("out")]]));
  else if (mode === "unlisted") {
    const b = Bundle.open(bytes);
    const dir = b.paths()[0].replace(/[^/]*$/, "");
    b.free();
    writeFileSync(out, tamper(bytes, null, null, [[`${dir}unlisted.txt`, Buffer.from("not in the manifest")]]));
  } else {
    const b = Bundle.open(bytes);
    const record = JSON.parse(Buffer.from(b.file(b.paths().find((p) => p.startsWith("records/software-release/")))));
    b.free();
    const replacement = mode === "substitute" ? readFileSync(other) : null;
    writeFileSync(out, tamper(bytes, `files/${record.artifact.sha256}`, null, [], replacement));
  }
}

// The release repacked with its record changed by change(record), which
// returns the new record and the paths to leave out, and signed again.
function resigned(bytes, secretKey, change) {
  const bundle = Bundle.open(bytes);
  const recordPath = bundle.paths().find((p) => p.startsWith("records/software-release/"));
  const [record, drop] = change(JSON.parse(Buffer.from(bundle.file(recordPath))));
  const b = new BundleBuilder();
  b.add(`${record.product}.json`, new TextEncoder().encode(JSON.stringify(record)));
  for (const p of bundle.paths()) if (p !== recordPath && !drop.includes(p)) b.add(p.replace(/^files\//, ""), Buffer.from(bundle.file(p)));
  bundle.free();
  return signBundle(b.finish([SCHEMA]).zip(), secretKey);
}

// The same entries in the same order, stored uncompressed, with one byte of
// `path` changed, or all of it replaced by `replacement` (and its CRC made
// right, so it is the content that is wrong),
// manifest.sig replaced by `sig` if given, and the entries in `extra` added
// before manifest.sig.
function tamper(bytes, path, sig = null, extra = [], replacement = null) {
  const bundle = Bundle.open(bytes);
  const entries = [["manifest.json", bundle.manifestBytes()]];
  for (const p of bundle.paths()) {
    const data = p === path && replacement ? Buffer.from(replacement) : Buffer.from(bundle.file(p));
    if (p === path && !replacement) data[0] ^= 1;
    entries.push([p, data]);
  }
  entries.push(...extra);
  if (sig || bundle.signature()) entries.push(["manifest.sig", sig ?? bundle.signature()]);
  bundle.free();
  return storedZip(entries);
}

function storedZip(entries) {
  const locals = [];
  const central = [];
  let at = 0;
  for (const [name, data] of entries) {
    const n = Buffer.from(name);
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(n.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(n.length, 28);
    cen.writeUInt32LE(at, 42);
    locals.push(head, n, Buffer.from(data));
    central.push(cen, n);
    at += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, cd, end]);
}
