// Where the runtime that `legible-app dev` and `legible-app check` start is: the
// reference runtime's checkout (celld, the platform, the signer and the egress
// proxy), Monorail's outposts repository.
// Found at run time, never imported, so this package holds nothing of it.
// Until the reference runtime (outpostd) has a --dev of its own.
//
// OUTPOST_RUNTIME_DIR, else the first folder above this package, or above
// the current one, that holds one.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const isRuntime = (dir) =>
  ["platform/adapter.mjs", "scripts/build-platform.mjs", "signer/server.mjs", "egress/server.mjs"].every((f) => existsSync(join(dir, f)));

function above(start) {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    if (isRuntime(dir)) return dir;
    if (dirname(dir) === dir) return null;
  }
}

export function runtimeDir() {
  const given = process.env.OUTPOST_RUNTIME_DIR;
  if (given) {
    if (!isRuntime(given)) throw new Error(`OUTPOST_RUNTIME_DIR=${given} isn't an outposts checkout (no platform/adapter.mjs, signer/ or egress/)`);
    return resolve(given);
  }
  const found = above(dirname(fileURLToPath(import.meta.url))) ?? above(process.cwd());
  if (!found) throw new Error("legible-app dev and legible-app check need a runtime to start: an outposts checkout, found above this CLI or the current folder, or named by OUTPOST_RUNTIME_DIR");
  return found;
}

// The runtime's conformance adapter (conformance/README.md says what one provides).
export const runtimeAdapter = () => import(pathToFileURL(join(runtimeDir(), "platform/adapter.mjs")).href);
