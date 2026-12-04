// Records packed as a Legible Records bundle, and a bundle read back out.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { Bundle, BundleBuilder } from "@legiblerecords/legible";

// records → { zip, files }: each record is <$type>/<id>.json, with no sets.
// The builder's refusal (a reference to a record that isn't there, a schema
// the record breaks) is thrown with its own message. Records are added in
// path order, so the same records give the same bytes in any order.
export function packRecords(records, schemas) {
  const enc = new TextEncoder();
  const files = new Map([...records]
    .map((r) => [`${r.$type}/${r.id}.json`, enc.encode(JSON.stringify(r))])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const b = new BundleBuilder();
  try {
    for (const [path, bytes] of files) b.add(path, bytes);
    b.noSets();
    const packed = b.finish(schemas);
    let zip;
    try { zip = packed.zip(); } finally { packed.free?.(); }
    // finish() refuses a record that breaks its schema; a reference to a record
    // that isn't in the bundle is found only on opening it.
    const opened = Bundle.open(zip);
    try {
      const { problems } = opened.verify(schemas);
      if (problems.length) throw new Error(problems.join("\n"));
    } finally {
      opened.free();
    }
    return { zip, files };
  } finally {
    b.free?.();
  }
}

// Every DIR/<type>/v<n>.json, as schema objects.
export function readSchemas(dirs) {
  const out = [];
  for (const dir of dirs) {
    for (const type of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
      for (const f of readdirSync(join(dir, type)).filter((n) => /^v\d+\.json$/.test(n)).sort()) {
        out.push(JSON.parse(readFileSync(join(dir, type, f), "utf8")));
      }
    }
  }
  return out;
}

// Writes the bundle's files under dir, which is new or empty.
export function unpackBundle(zip, dir) {
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} is not empty`);
  const root = resolve(dir);
  const b = Bundle.open(zip);
  try {
    for (const path of b.paths()) {
      const to = resolve(root, path);
      if (!to.startsWith(root + sep)) throw new Error(`the bundle holds a path outside the directory: ${path}`);
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, b.file(path));
    }
  } finally {
    b.free();
  }
}
