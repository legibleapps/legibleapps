// The SBOM of what `legible-app build` ships: a CycloneDX 1.6 document listing the
// npm packages whose code is in the bundle, and this repository's own code
// (the SDK) as one component. It has no serial number and no timestamp, so the
// same source gives the same bytes wherever it was built, and it is not part of
// the bundle hash. Nothing here may fail a build: what can't be read is
// "unknown" or left out.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";


// The package a real path is inside: the last node_modules/<name> or
// node_modules/@scope/<name>, and that package's folder. Null for anything else.
export function packageOf(realPath) {
  const parts = realPath.split(/[\\/]/);
  const at = parts.lastIndexOf("node_modules");
  if (at === -1) return null;
  const first = parts[at + 1];
  if (!first) return null;
  const scoped = first.startsWith("@");
  const name = scoped ? `${first}/${parts[at + 2]}` : first;
  if (scoped && !parts[at + 2]) return null;
  const root = parts.slice(0, at + (scoped ? 3 : 2)).join("/");
  return { name, root };
}

function npmComponent(name, version) {
  const scoped = name.startsWith("@");
  const [group, bare] = scoped ? name.split("/") : [undefined, name];
  const purlName = scoped ? `${encodeURIComponent(group)}/${bare}` : bare;
  const purl = version === "unknown" ? `pkg:npm/${purlName}` : `pkg:npm/${purlName}@${version}`;
  return { type: "library", ...(scoped ? { group } : {}), name: bare, version, purl, "bom-ref": purl };
}

// The licence a package folder's package.json declares, as CycloneDX writes
// one: an SPDX id, or an expression (with AND, OR or WITH), or none.
export function licensesIn(root) {
  let l;
  try {
    l = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).license;
  } catch {
    return undefined;
  }
  if (typeof l !== "string" || !l.trim()) return undefined;
  l = l.trim();
  return /\s(AND|OR|WITH)\s|[()]/.test(l) ? [{ expression: l }] : [{ license: { id: l } }];
}

// The text of a package's licence file (LICENSE, LICENCE or COPYING, with
// any extension, the first by name), or null: what its notice is.
export function noticeIn(root) {
  let names;
  try {
    names = readdirSync(root).filter((n) => /^(licen[cs]e|copying)(\.[a-z]+)?$/i.test(n)).sort();
  } catch {
    return null;
  }
  for (const n of names) {
    try {
      return readFileSync(join(root, n), "utf8");
    } catch { /* not a file */ }
  }
  return null;
}

// The version in a package folder's package.json, or "unknown".
export function versionIn(root) {
  try {
    const v = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
    return typeof v === "string" && v ? v : "unknown";
  } catch {
    return "unknown";
  }
}

// The label of an input as the fixed-paths plugin gave it ("legible-app:" is
// esbuild's namespace prefix in the metafile).
const labelOf = (input) => input.replace(/^legible-app:/, "");

// A package's label: node_modules/..., maybe after the tree it came from
// (source/, or app/ and a ^/ per folder above the app). Anything else under
// source/ is code built from the checkout the CLI is in.
const isPackageLabel = (label) => /^(?:source\/|app\/(?:\^\/)*)?node_modules\//.test(label);

export const byPurl = (a, b) => (a.purl < b.purl ? -1 : a.purl > b.purl ? 1 : 0);

// The packages whose code is in the output, one component per name and version,
// and the labels of this repository's own files (not its node_modules) that are in it.
export function codeComponents(metafile, realOf) {
  const byRef = new Map();
  const notices = new Map();
  const source = [];
  for (const output of Object.values(metafile.outputs)) {
    for (const [input, info] of Object.entries(output.inputs)) {
      if (!(info.bytesInOutput > 0)) continue;
      const label = labelOf(input);
      const pkgLabel = isPackageLabel(label);
      if (!pkgLabel && label.startsWith("source/")) source.push(label);
      if (!pkgLabel || !realOf.has(label)) continue;
      const pkg = packageOf(realOf.get(label));
      if (!pkg) continue;
      const c = npmComponent(pkg.name, versionIn(pkg.root));
      const licenses = licensesIn(pkg.root);
      if (licenses) c.licenses = licenses;
      if (!byRef.has(c.purl)) notices.set(c.purl, { name: pkg.name, version: c.version, licenses, text: noticeIn(pkg.root) });
      byRef.set(c.purl, c);
    }
  }
  return {
    components: [...byRef.values()].sort(byPurl),
    source: [...new Set(source)].sort(),
    notices: [...notices.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, n]) => n),
  };
}

function git(repoDir, ...args) {
  return execFileSync("git", ["-C", repoDir, ...args], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }).trim();
}


// Code built from a checkout rather than installed (the SDK beside the CLI)
// as one component: the package its files belong to, by the package.json
// nearest above them, with a hash of the shipped files that says exactly
// which code it was, wherever the build ran. Each label and each file's bytes
// go in preceded by its byte length in decimal and a NUL, so no two lists of
// files hash the same bytes.
export function sourceComponent(labels, realOf) {
  const hash = createHash("sha256");
  const part = (bytes) => {
    hash.update(`${bytes.length}\0`);
    hash.update(bytes);
  };
  for (const label of labels) {
    part(Buffer.from(label, "utf8"));
    part(readFileSync(realOf.get(label)));
  }
  const pkg = nearestPackage(realOf.get(labels[0]));
  const base = pkg ? npmComponent(pkg.name, pkg.version) : { type: "library", name: "source", version: "unknown", "bom-ref": "source" };
  return {
    ...base,
    properties: [{ name: "legibleapps:built-from", value: "source" }, { name: "legibleapps:sha256", value: hash.digest("hex") }],
  };
}

// The name and version in the package.json nearest above a file, or null.
function nearestPackage(file) {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    try {
      const { name, version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      if (typeof name === "string" && name) return { name, version: typeof version === "string" && version ? version : "unknown" };
    } catch { /* none here */ }
    if (dirname(dir) === dir) return null;
  }
}

// The packages a source map names: its sources, relative to the map file (and
// its sourceRoot), found from the real path with packageOf.
function mapComponents(mapReal, text) {
  const map = JSON.parse(text);
  if (!Array.isArray(map?.sources)) throw new Error("not a source map");
  const found = new Map();
  const base = dirname(mapReal);
  const root = typeof map.sourceRoot === "string" ? map.sourceRoot : "";
  for (const source of map.sources) {
    if (typeof source !== "string") continue;
    let real = resolve(base, root, source);
    try {
      real = realpathSync(real);
    } catch {}
    const pkg = packageOf(real);
    if (!pkg) continue;
    // A source whose package isn't installed here has no package.json: version "unknown".
    const c = npmComponent(pkg.name, versionIn(pkg.root));
    found.set(c.purl, c);
  }
  return [...found.values()];
}

// The workspaces the package.json in dir declares (npm's array, or yarn's
// { packages }), or null when it declares none.
function workspacesOf(dir) {
  try {
    const ws = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))?.workspaces;
    if (ws === undefined) return null;
    return Array.isArray(ws) ? ws : Array.isArray(ws?.packages) ? ws.packages : [];
  } catch {
    return null;
  }
}

// Whether rel ("/"-separated, from the workspace root) is one of its
// workspaces: each pattern's * matches within one folder name, ** any folders.
function isWorkspace(rel, patterns) {
  const re = (p) => new RegExp(`^${p.replace(/^\.\//, "").replace(/\/+$/, "").split("/").map((seg) =>
    seg === "**" ? ".*" : seg.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]")).join("/")}$`);
  return patterns.some((p) => typeof p === "string" && re(p).test(rel));
}

// The app's package-lock.json: the one in its folder, else the one at the
// nearest workspace root above it (a package.json that declares workspaces),
// if the app is one of its workspaces. Never one above the git checkout the
// app is in, nor above that first workspace root: anything else's lockfile
// says nothing about this app.
function lockfileOf(appDir) {
  const app = realpathSync(appDir);
  let at = app;
  let top = null;
  try {
    top = realpathSync(git(at, "rev-parse", "--show-toplevel"));
  } catch {}
  if (existsSync(join(at, "package-lock.json"))) return join(at, "package-lock.json");
  while (at !== top) {
    const up = dirname(at);
    if (up === at) return null;
    at = up;
    const ws = workspacesOf(at);
    if (ws === null) continue;
    const rel = relative(at, app).split(sep).join("/");
    return isWorkspace(rel, ws) && existsSync(join(at, "package-lock.json")) ? join(at, "package-lock.json") : null;
  }
  return null;
}

// The non-dev packages of the app's package-lock.json (lockfileOf).
function lockfileComponents(appDir) {
  const file = lockfileOf(appDir);
  if (!file) return null;
  const lock = JSON.parse(readFileSync(file, "utf8"));
  const found = [];
  const add = (name, version) =>
    found.push({ ...npmComponent(name, version), properties: [{ name: "legibleapps:found-by", value: "lockfile" }] });
  for (const [key, info] of Object.entries(lock.packages ?? {})) {
    // No version: the root, or a workspace link. Skipped.
    if (!key.includes("node_modules/") || info?.dev === true || typeof info?.version !== "string") continue;
    const pkg = packageOf(`/${key}`);
    if (pkg) add(pkg.name, info.version);
  }
  // lockfileVersion 1: packages under dependencies, nested copies inside.
  const walk = (deps) => {
    for (const [name, info] of Object.entries(deps ?? {})) {
      if (info?.dev === true) continue;
      if (typeof info?.version === "string") add(name, info.version);
      walk(info?.dependencies);
    }
  };
  if (!lock.packages) walk(lock.dependencies);
  // A lockfile that names nothing accounts for nothing.
  return found.length ? found : null;
}

// What the static files add to the SBOM: the packages their source maps name,
// else the packages in the app's lockfile, else nothing ("unaccounted"). Never
// throws: what can't be read is skipped.
export function staticComponents(appDir, assetsDir, files) {
  const comps = new Map();
  let maps = 0;
  for (const [path, bytes] of Object.entries(files)) {
    if (!path.endsWith(".map")) continue;
    try {
      for (const c of mapComponents(join(assetsDir, path), bytes.toString("utf8"))) comps.set(c.purl, c);
      maps++;
    } catch {}
  }
  if (maps) return { components: [...comps.values()].sort(byPurl), staticFiles: "source-maps" };
  try {
    const locked = lockfileComponents(appDir);
    if (locked) return { components: locked.sort(byPurl), staticFiles: "lockfile" };
  } catch {}
  return { components: [], staticFiles: "unaccounted" };
}

// staticFiles: "none" | "source-maps" | "lockfile" | "unaccounted".
// fonts: [{ path, sha256, licence }], the fonts among an app's Typst files,
// each a file component after the packages, named typst:<path>.
export function makeSbom({ app, components, staticFiles, fonts = [], tool }) {
  const byRef = new Map(components.map((c) => [c.purl, c]));
  const sorted = [...byRef.values()].sort(byPurl).map((c) => ({
    ...c,
    ...(c.properties ? { properties: [...c.properties].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) } : {}),
  }));
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    version: 1,
    metadata: {
      tools: { components: [{ type: "application", name: "@legibleapps/cli", version: tool.version }] },
      component: { type: "application", name: app.id, version: String(app.version), "bom-ref": "app" },
      properties: [{ name: "legibleapps:static-files", value: staticFiles }],
    },
    components: [...sorted, ...[...fonts].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(fontComponent)],
  };
}

function fontComponent(f) {
  return {
    type: "file",
    "bom-ref": `typst:${f.path}`,
    name: f.path,
    hashes: [{ alg: "SHA-256", content: f.sha256 }],
    properties: [
      { name: "legibleapps:licence-file", value: f.licence },
      { name: "legibleapps:typst-font", value: "true" },
    ],
  };
}

export function sbomText(sbom) {
  return `${JSON.stringify(sbom, null, 2)}\n`;
}
