// Build an app into the bundle the platform loads: its code as one ES module,
// its static files if it has any, and the manifest with the hash of both.
//
//   <app>/.legible-app/bundle.json    { manifest, code, assets: { path: file hash }, typst? }
//   <app>/.legible-app/files/<hash>   each static file, once, named by its SHA-256
//
// A deploy uploads the files the host doesn't have, then sends bundle.json.
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { assetPathError, bundleHashOf, MAX_FILE_BYTES, MAX_FILES, nativeAppsError, TYPST_PROFILE, typstPathError } from "./lib/bundle.js";
import { resolveIcon, squareWarning } from "./lib/icon.js";
import { embeddingError, FONT_FILE, licenceBeside } from "./lib/fonts.js";
import { codeComponents, makeSbom, packageOf, sourceComponent, sbomText, staticComponents, versionIn } from "./sbom.mjs";

// The SDK (@legibleapps/sdk, a dependency of this package) is bundled into each
// app that imports it, so an app needn't install it. In a checkout it is the
// one beside this folder, never a workspace link that may lead to another
// checkout (a worktree sharing node_modules); installed, it is the dependency.
const BESIDE = fileURLToPath(new URL("../sdk/index.js", import.meta.url));
const SDK = existsSync(BESIDE) ? BESIDE : realpathSync(createRequire(import.meta.url).resolve("@legibleapps/sdk"));
export const SDK_DIR = dirname(SDK);
// This CLI's version, as the SBOM names the tool that built a bundle.
const CLI_VERSION = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
const REPO = fileURLToPath(new URL("../..", import.meta.url));

// esbuild names each module in the bundle in a comment, by its path from the
// folder the build ran in, so the same source built in two places would get
// two bundle hashes. This names every module by where it is relative to
// something fixed instead: a package's files by the package and where it
// resolves its own imports from (packageLabel), wherever packages are
// installed and however linked (a symlinked node_modules, a worktree, pnpm's
// store); the app's own files as app/<path>; and this repository's (the SDK)
// as source/<path>. So a build is the same wherever it runs, as long as the
// source and the versions of esbuild and the packages are the same (apps from
// catalogs § Reproducible builds).
//
// esbuild loads one module per label, so two copies of a package must never
// share one, or every importer gets the first copy and its dependencies. Two
// copies can be the same name@version and still resolve differently (each
// with its own react beside it, or pnpm's peer variants), so a package's label
// says where it sits, not only what it is:
//   app/node_modules/foo@1.0.0/index.js  (the app's foo)
//   app/node_modules/a@1.0.0/node_modules/foo@1.0.0/index.js  (nested in a)
//   app/node_modules/.pnpm/foo@1.0.0_react@17.0.2/foo@1.0.0/index.js  (pnpm)
//   source/node_modules/marked@15.0.12/lib/marked.esm.js  (the SDK's)
// It starts with the tree the package came from, by its outermost
// node_modules folder (makeTreeOf): this checkout's is source/; the app's
// own is app/; one in a folder above the app's (a workspace's hoisted one) is
// app/ with a ^/ for each folder up, app/^/^/node_modules/... two folders up,
// so copies at different levels never share a label; and any other is plain
// node_modules/. A node_modules in the app's folder or above it is that
// level's tree wherever it really is (a symlink to a shared install), and a
// package is found in it by its real path, so a symlinked package (pnpm's, a
// linked node_modules) is labelled the same as a copy in place. An app folder
// with or without a node_modules of its own labels the hoisted packages the
// same, and for an app inside this repository nothing above the checkout is
// the app's. Within the tree: npm's are the chain of packages enclosing it,
// each as name@version; pnpm's are the store folder that holds it (pnpm names
// it from the lockfile, peers included), then that chain from inside it. No
// label holds a machine path. Two copies with one label would be a bug in
// this scheme, so the build fails on one rather than ship one copy.
const LOADERS = { ".js": "js", ".mjs": "js", ".cjs": "js", ".jsx": "jsx", ".ts": "ts", ".tsx": "tsx", ".json": "json", ".css": "css", ".txt": "text" };
// The packages a real path is inside, outermost first, as { name, root }; the
// pnpm store folder before them, if the path is in one; and the outermost
// node_modules folder (outer). Null outside node_modules.
function packageChain(real) {
  const parts = real.split(/[\\/]/);
  const first = parts.indexOf("node_modules");
  if (first === -1) return null;
  const outer = parts.slice(0, first + 1).join("/");
  let from = 0;
  let store = null;
  for (let i = parts.length - 2; i > 0; i--) {
    if (parts[i] === ".pnpm" && parts[i - 1] === "node_modules") {
      store = parts[i + 1];
      from = i + 2;
      break;
    }
  }
  // Each node_modules/<name> or node_modules/@scope/<name>, with more path
  // after it.
  const chain = [];
  for (let i = from; i < parts.length - 2; i++) {
    if (parts[i] !== "node_modules" || !parts[i + 1]) continue;
    const scoped = parts[i + 1].startsWith("@");
    const end = i + (scoped ? 3 : 2);
    if (end >= parts.length || (scoped && !parts[i + 2])) continue;
    chain.push({ name: parts.slice(i + 1, end).join("/"), root: parts.slice(0, end).join("/") });
    i = end - 1;
  }
  return chain.length ? { outer, store, chain } : null;
}

// The tree a package came from, as its label's start, from the real path of
// its outermost node_modules folder (outer, "/"-separated):
//   - the node_modules of the checkout the CLI is in: source/
//   - the node_modules in the app's folder or k folders above it, by where
//     it really is (nmRealOf: a folder's node_modules as a real path, or
//     null): app/ and k of ^/
//   - else one whose parent folder is k folders above the app's: the same
//   - else "" (plain node_modules/).
// For an app inside this repository, the app's levels stop at the
// repository's folder.
export function makeTreeOf(appReal, repoReal, nmRealOf) {
  const partsOf = (path) => path.split(/[\\/]/);
  const appParts = partsOf(appReal);
  const repoParts = partsOf(repoReal);
  const startsWith = (parts, prefix) => prefix.length <= parts.length && prefix.every((p, i) => p === parts[i]);
  // The fewest parts a level of the app's may have: the repository's
  // folder's, or the root's.
  const top = startsWith(appParts, repoParts) ? repoParts.length : 1;
  const repoNm = nmRealOf(repoReal);
  const levels = new Map();
  for (let k = 0; appParts.length - k >= top; k++) {
    const nm = nmRealOf(appParts.slice(0, appParts.length - k).join("/") || "/");
    if (nm !== null && !levels.has(nm)) levels.set(nm, k);
  }
  const app = (k) => `app/${"^/".repeat(k)}`;
  return (outer) => {
    if (outer === repoNm) return "source/";
    if (levels.has(outer)) return app(levels.get(outer));
    const parent = partsOf(outer).slice(0, -1);
    return parent.length >= top && startsWith(appParts, parent) ? app(appParts.length - parent.length) : "";
  };
}

// realOf is filled with each label's real path, for the SBOM to find a
// package's package.json without depending on where the build ran.
function fixedPaths(appDir, realOf) {
  const appReal = realpathSync(appDir);
  const repoReal = realpathSync(REPO);
  // A folder's node_modules, as a real path in packageChain's form, or null.
  const nmRealOf = (dir) => {
    const nm = join(dir, "node_modules");
    return existsSync(nm) ? realpathSync(nm).split(/[\\/]/).join("/") : null;
  };
  const treeOf = makeTreeOf(appReal, repoReal, nmRealOf);
  const versions = new Map();
  const versionOf = (root) => {
    if (!versions.has(root)) versions.set(root, versionIn(root));
    return versions.get(root);
  };
  // Each package label (without the path inside) and the package folder it
  // names.
  const rootOf = new Map();
  const label = (path) => {
    const real = realpathSync(path);
    const found = packageChain(real);
    if (found) {
      const { outer, store, chain } = found;
      const pkg = chain.at(-1);
      const named = chain.map((p) => `${p.name}@${versionOf(p.root)}`).join("/node_modules/");
      const pkgLabel = `${treeOf(outer)}node_modules/${store === null ? "" : `.pnpm/${store}/`}${named}`;
      const had = rootOf.get(pkgLabel);
      if (had === undefined) rootOf.set(pkgLabel, pkg.root);
      else if (had !== pkg.root) {
        throw new Error(`${pkgLabel}: two copies of this package (${had} and ${pkg.root}) got the same label, so only one would ship`);
      }
      const inside = relative(pkg.root, real).split(sep).join("/");
      return `${pkgLabel}/${inside}`;
    }
    const under = (root) => {
      const rel = relative(root, real);
      return rel && !rel.startsWith("..") && !rel.startsWith(sep) ? rel.split(sep).join("/") : null;
    };
    const app = under(appReal);
    if (app !== null) return `app/${app}`;
    const repo = under(repoReal);
    if (repo !== null) return `source/${repo}`;
    throw new Error(`${real}: outside the app and this repository, so the build would depend on where it ran`);
  };
  return {
    name: "legible-app-fixed-paths",
    setup(b) {
      b.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData?.real) return undefined;
        const importer = args.namespace === "legible-app" ? args.pluginData?.importer : args.importer;
        const r = await b.resolve(args.path, {
          kind: args.kind, resolveDir: args.resolveDir, importer, pluginData: { real: true },
        });
        if (r.errors.length) return { errors: r.errors };
        if (r.external || r.namespace !== "file") return r;
        const named = label(r.path);
        realOf.set(named, realpathSync(r.path));
        return { path: named, namespace: "legible-app", pluginData: { real: r.path }, sideEffects: r.sideEffects };
      });
      b.onLoad({ filter: /.*/, namespace: "legible-app" }, (args) => {
        const real = args.pluginData.real;
        return {
          contents: readFileSync(real),
          loader: LOADERS[extname(real)] ?? "js",
          resolveDir: dirname(real),
          pluginData: { importer: real },
        };
      });
    },
  };
}

// Every file under dir, as { "path/from/dir": Buffer }.
function readFiles(dir) {
  const out = {};
  const visit = (at, prefix) => {
    for (const name of readdirSync(at).sort()) {
      const full = join(at, name);
      if (statSync(full).isDirectory()) visit(full, `${prefix}${name}/`);
      else out[`${prefix}${name}`] = readFileSync(full);
    }
  };
  visit(dir, "");
  return out;
}

// manifest.assets: { dir, build?, fallback? }. Runs the build command, if
// there is one, in the app's folder, then reads everything under dir.
function buildAssets(dir, assets) {
  if (!assets) return {};
  if (typeof assets.dir !== "string" || !assets.dir) throw new Error("legible-app.json: assets needs a dir");
  if (assets.build) {
    try {
      execSync(assets.build, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      throw new Error(`assets build failed (${assets.build}):\n${e.stdout ?? ""}${e.stderr ?? ""}`.trimEnd());
    }
  }
  const from = join(dir, assets.dir);
  if (!existsSync(from)) throw new Error(`legible-app.json: assets.dir ${assets.dir} does not exist${assets.build ? " after the build" : ""}`);
  const files = readFiles(from);
  for (const path of Object.keys(files)) {
    const why = assetPathError(path);
    if (why) throw new Error(`${assets.dir}/${path}: ${why}`);
    if (files[path].length > MAX_FILE_BYTES) throw new Error(`${assets.dir}/${path}: larger than ${MAX_FILE_BYTES} bytes`);
  }
  return files;
}

// manifest.typst: { profile, dir }. Reads everything under dir: the app's
// Typst files, built into the bundle and never served (app contract
// § Rendering).
function buildTypst(dir, typst) {
  if (typst === undefined) return null;
  if (typeof typst !== "object" || typst === null) throw new Error("legible-app.json: typst is { profile, dir }");
  if (typeof typst.profile !== "string" || !TYPST_PROFILE.test(typst.profile)) throw new Error("legible-app.json: typst.profile is a rendering profile, such as typst/1");
  if (typeof typst.dir !== "string" || !typst.dir) throw new Error("legible-app.json: typst needs a dir");
  const from = join(dir, typst.dir);
  if (!existsSync(from)) throw new Error(`legible-app.json: typst.dir ${typst.dir} does not exist`);
  const files = readFiles(from);
  if (Object.keys(files).length > MAX_FILES) throw new Error(`${typst.dir}: more than ${MAX_FILES} files`);
  for (const path of Object.keys(files)) {
    const why = typstPathError(path);
    if (why) throw new Error(`${typst.dir}/${path}: ${why}`);
    if (files[path].length > MAX_FILE_BYTES) throw new Error(`${typst.dir}/${path}: larger than ${MAX_FILE_BYTES} bytes`);
  }
  // A font goes into every PDF that uses it, so it needs a licence that
  // says so: a licence file beside it, and an fsType that allows embedding.
  const paths = Object.keys(files);
  for (const path of paths.filter((p) => FONT_FILE.test(p))) {
    if (!licenceBeside(path, paths)) throw new Error(`${typst.dir}/${path}: a font needs its licence beside it (a file named LICENSE, LICENCE, COPYING or OFL, such as OFL.txt)`);
    const why = embeddingError(files[path]);
    if (why) throw new Error(`${typst.dir}/${path}: ${why}`);
  }
  return files;
}

// manifest.streams[].schema: a stream of the app's own type names its
// schema's file, schemas/<type>/v<version>.json in the app's folder; the
// bundle carries the schema itself in its place. (tech.monorail.* types
// use the platform's own: a deploy refuses one that lists a schema.)
// The same for manifest.records.emit[] and .read[] (contract § Records).
function streamSchemas(dir, streams, what = (s) => `stream ${s.name}`) {
  if (!Array.isArray(streams)) return streams;
  return streams.map((s) => {
    if (typeof s?.schema !== "string") return s;
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s.type ?? "") || !Number.isInteger(s.version) || s.version < 1) {
      throw new Error(`legible-app.json: ${what(s)}: a schema needs a type identifier and a positive version`);
    }
    const want = `schemas/${s.type}/v${s.version}.json`;
    if (s.schema !== want) throw new Error(`legible-app.json: ${what(s)}: schema must be ${want}`);
    const file = join(dir, want);
    if (!existsSync(file)) throw new Error(`legible-app.json: ${what(s)}: ${want} does not exist`);
    let schema;
    try {
      schema = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      throw new Error(`${want}: not JSON: ${e.message}`);
    }
    return { ...s, schema };
  });
}

// The SBOM of what shipped: the code's packages and, for an app with static
// files, what its source maps or lockfile say about them. A code component wins
// over a static one with the same purl.
// The fonts among the Typst files, for the SBOM: each with its path, hash and
// the licence file beside it.
function fontFiles(typstFiles) {
  if (!typstFiles) return [];
  const paths = Object.keys(typstFiles);
  return paths.filter((p) => FONT_FILE.test(p)).sort().map((path) => ({
    path, sha256: createHash("sha256").update(typstFiles[path]).digest("hex"), licence: licenceBeside(path, paths),
  }));
}

function codeSbom(dir, manifest, metafile, realOf, files, typstFiles) {
  const { components, source } = codeComponents(metafile, realOf);
  if (source.length) components.push(sourceComponent(source, realOf));
  let staticFiles = "none";
  if (manifest.assets) {
    const found = staticComponents(dir, join(realpathSync(dir), manifest.assets.dir), files);
    staticFiles = found.staticFiles;
    const have = new Set(components.map((c) => c.purl));
    components.push(...found.components.filter((c) => !have.has(c.purl)));
  }
  return makeSbom({
    app: { id: manifest.id, version: manifest.version },
    components,
    staticFiles,
    fonts: fontFiles(typstFiles),
    tool: { version: CLI_VERSION },
  });
}

// The licence notices of the packages in a bundle, as a comment kept by
// anything that strips the others (/*!), or "" for a bundle with none.
export function noticesComment(notices) {
  if (!notices.length) return "";
  const lines = ["Licences of the packages bundled here, as each ships them."];
  for (const n of notices) {
    const licence = n.licenses?.[0]?.license?.id ?? n.licenses?.[0]?.expression ?? "licence not declared";
    lines.push("", `${n.name} ${n.version} (${licence})`, "");
    lines.push(...(n.text ?? "(no licence file in the package)").replace(/\r\n?/g, "\n").trimEnd().split("\n"));
  }
  return `/*!\n${lines.map((l) => ` * ${l}`.trimEnd().replaceAll("*/", "* /")).join("\n")}\n */\n`;
}

// What is wrong with the app's icon, if anything: the platform ignores it
// (cli/lib/icon.js has the rules), and the build says why. files are the
// static files' bytes and assets their hashes, both by path under assets.dir.
async function iconWarnings(manifest, files, assets) {
  const icon = await resolveIcon(manifest, async (path) => (Object.hasOwn(assets, path) ? { hash: assets[path], size: files[path].length } : null));
  if (icon.kind === "ignored") return [icon.warning];
  const shape = icon.kind === "file" ? squareWarning(icon.path, files[icon.path]) : null;
  return shape ? [shape] : [];
}

// Prints each distinct warning once on stderr, in order: the build's, then the
// host's (a host that doesn't know icons sends none).
export function printWarnings(...lists) {
  for (const w of new Set(lists.flatMap((l) => l ?? []))) console.error(`warning: ${w}`);
}

// Builds into <app>/.legible-app and returns { dir: that folder, manifest, code, assets, sbom, warnings }.
export async function buildApp(appDir) {
  const dir = resolve(appDir);
  const manifest = JSON.parse(readFileSync(join(dir, "legible-app.json"), "utf8"));
  if (manifest.streams !== undefined) manifest.streams = streamSchemas(dir, manifest.streams);
  for (const list of ["emit", "read"]) {
    if (manifest.records?.[list] !== undefined) manifest.records[list] = streamSchemas(dir, manifest.records[list], (r) => `records.${list} ${r.type}`);
  }
  const files = buildAssets(dir, manifest.assets);
  if (manifest.nativeApps !== undefined) {
    const why = nativeAppsError(manifest.nativeApps);
    if (why) throw new Error(`legible-app.json: ${why}`);
  }
  const typstFiles = buildTypst(dir, manifest.typst);
  const realOf = new Map();
  const result = await build({
    entryPoints: [join(dir, "src/index.js")],
    bundle: true, format: "esm", platform: "neutral", target: "es2022",
    alias: { "@legibleapps/sdk": SDK },
    external: ["legible:*"], write: false, minify: false, legalComments: "none", metafile: true,
    plugins: [fixedPaths(dir, realOf)],
  });
  // Each bundled package's licence goes with its code: one leading comment
  // of their licence files (esbuild drops a package's own comments). It is
  // part of the code, so the bundle's hash covers it.
  const code = noticesComment(codeComponents(result.metafile, realOf).notices) + result.outputFiles[0].text;

  const outDir = join(dir, ".legible-app");
  rmSync(join(outDir, "files"), { recursive: true, force: true });
  mkdirSync(join(outDir, "files"), { recursive: true });
  // Each file under its hash, static and Typst files alike.
  const hashed = (from) => {
    const out = {};
    for (const [path, bytes] of Object.entries(from)) {
      out[path] = createHash("sha256").update(bytes).digest("hex");
      writeFileSync(join(outDir, "files", out[path]), bytes);
    }
    return out;
  };
  const assets = hashed(files);
  const typst = typstFiles ? hashed(typstFiles) : null;
  const warnings = await iconWarnings(manifest, files, assets);
  const bundle = {
    manifest: { ...manifest, bundleHash: await bundleHashOf(code, assets, typst ?? {}) },
    code, assets, ...(typst ? { typst } : {}),
  };
  writeFileSync(join(outDir, "bundle.json"), JSON.stringify(bundle));
  const sbom = codeSbom(dir, manifest, result.metafile, realOf, files, typstFiles);
  writeFileSync(join(outDir, "sbom.cdx.json"), sbomText(sbom));
  return { dir: outDir, ...bundle, sbom, warnings };
}
