// What an app bundle is: an app's code, its static files and its Typst files,
// under one hash.
// (Nothing to do with a Legible Records bundle, which is a signed set of records.)
// Pure, and used by the platform and by the CLI that builds bundles, so both
// compute the same hash.

async function sha256hex(data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// files, typst: { path: the SHA-256 of that file's bytes, in hex }, the
// static files and the Typst files (app contract § The bundle and its hash).
// Every file is named in the hash with its own hash, in path order, so no
// file can change, move or be added unnoticed; a Typst file's path is
// prefixed `typst:`, which no static file's path can be. A bundle with no
// files hashes as its code alone, as bundles did before files, and one with
// no Typst files as it did before them.
export async function bundleHashOf(code, files, typst) {
  const paths = Object.keys(files ?? {}).sort();
  const typstPaths = Object.keys(typst ?? {}).sort();
  const codeHash = await sha256hex(code);
  if (!paths.length && !typstPaths.length) return codeHash;
  const lines = [`legible-app-bundle/v1 ${codeHash}`];
  for (const path of paths) lines.push(`${files[path]} ${path}`);
  for (const path of typstPaths) lines.push(`${typst[path]} typst:${path}`);
  return sha256hex(lines.join("\n") + "\n");
}

export { sha256hex as fileHashOf };

// Paths the platform or the app answers itself, so a file there would never be served.
const RESERVED = ["api", "auth", "_legible"];
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

// Why a path can't be an asset's, or null if it can. A path is as it appears
// in a URL after the first slash: segments of letters, digits, ".", "_" and
// "-", none starting with a dot.
export function assetPathError(path) {
  if (typeof path !== "string" || !path) return "empty path";
  if (path.length > 255) return "path longer than 255 characters";
  const segments = path.split("/");
  for (const s of segments) if (!SEGMENT.test(s)) return `"${s}" is not a plain file or folder name`;
  if (RESERVED.includes(segments[0])) return `/${segments[0]}/ is not served from files`;
  return null;
}

// Why a path can't be a Typst file's, or null if it can: a static file's
// rules, but for the reserved first segments, since it is never served;
// and not under call/, where a render puts the call's own files.
export function typstPathError(path) {
  if (typeof path !== "string" || !path) return "empty path";
  if (path.length > 255) return "path longer than 255 characters";
  const segments = path.split("/");
  for (const s of segments) if (!SEGMENT.test(s)) return `"${s}" is not a plain file or folder name`;
  if (segments[0] === "call") return "/call/ is where a render puts the call's own files";
  return null;
}

// manifest.typst.profile: a rendering profile, typst/<version>.
export const TYPST_PROFILE = /^typst\/[1-9][0-9]*$/;

// A manifest's nativeApps (app contract § Native apps): why it isn't one, or
// null. The runtime checks the same at deploy; the CLI checks it at build.
export const NATIVE_APPS_PROFILE = /^native-apps\/[1-9][0-9]*$/;
const NATIVE_PATH = /^(GET|HEAD|POST|PUT|PATCH|DELETE) (\/(?:[A-Za-z0-9._~-]+|\{[a-z][a-zA-Z0-9]*\}))+$/;
export const MAX_NATIVE_PATHS = 50;
export function nativeAppsError(n) {
  if (n === null || typeof n !== "object" || Array.isArray(n)) return "nativeApps is { profile, paths, enroll }";
  if (typeof n.profile !== "string" || !NATIVE_APPS_PROFILE.test(n.profile)) return "nativeApps.profile is a native apps profile, such as native-apps/1";
  if (!Array.isArray(n.paths) || n.paths.length === 0 || n.paths.length > MAX_NATIVE_PATHS) return `nativeApps.paths is a list of 1 to ${MAX_NATIVE_PATHS} paths`;
  for (const p of n.paths) {
    if (typeof p !== "string" || !NATIVE_PATH.test(p)) return `nativeApps.paths: ${JSON.stringify(p)} isn't METHOD /path, each segment plain or a {param}`;
    if (/^[A-Z]+ \/_legible(\/|$)/.test(p)) return `nativeApps.paths: ${p} is the runtime's`;
  }
  if (new Set(n.paths).size !== n.paths.length) return "nativeApps.paths has a path twice";
  const ways = ["person", "token"];
  if (!Array.isArray(n.enroll) || n.enroll.length === 0 || !n.enroll.every((w) => ways.includes(w)) || new Set(n.enroll).size !== n.enroll.length) {
    return "nativeApps.enroll is one or both of person and token";
  }
  return null;
}

const TYPES = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", json: "application/json", map: "application/json", txt: "text/plain; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  avif: "image/avif", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
  wasm: "application/wasm", webmanifest: "application/manifest+json",
};

export function contentTypeOf(path) {
  const dot = path.lastIndexOf(".");
  return (dot > path.lastIndexOf("/") && TYPES[path.slice(dot + 1).toLowerCase()]) || "application/octet-stream";
}

export const FILE_HASH = /^[0-9a-f]{64}$/;
// A file is uploaded on its own and held whole in memory once, to hash it.
// The same as celld's own limit for a static file.
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES = 2000;
