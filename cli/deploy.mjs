// Deploy a built bundle (a folder `legible-app build` wrote) in one request:
// the bundle and every file it names, whole (cli-deploy/1 in
// spec/runtime-profiles.md). Apps are small, so nothing is uploaded apart and
// a deploy installs all of it or nothing.
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The request's body: { bundle, files: { <sha256>: <base64> } }, each static
// and Typst file once, under its hash.
export function deployBody(dir) {
  const bundle = JSON.parse(readFileSync(join(dir, "bundle.json"), "utf8"));
  const files = {};
  for (const hash of new Set([...Object.values(bundle.assets ?? {}), ...Object.values(bundle.typst ?? {})])) {
    files[hash] = readFileSync(join(dir, "files", hash)).toString("base64");
  }
  return { bundle, files };
}

// base: the host's URL. path: /api/apps, or /api/dev/apps for legible-app dev.
// Returns { id, version, bundleHash, warnings }: the app's id and version as
// its manifest gives them, the bundle hash and warnings as the host answered
// (the hash the build made, if the host gives none).
export async function sendDeploy(base, token, body, path) {
  const res = await fetch(`${base.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let answer = null;
  try {
    answer = JSON.parse(text);
  } catch {
    // a refusal may be plain text
  }
  if (!res.ok || answer?.installed === false) throw new Error(`${res.status} ${answer?.message ?? text}`);
  return {
    id: body.bundle.manifest.id,
    version: body.bundle.manifest.version,
    bundleHash: answer?.bundleHash ?? body.bundle.manifest.bundleHash,
    warnings: answer?.warnings ?? [],
  };
}

export async function deployBundle(base, token, dir, path = "/api/apps") {
  return sendDeploy(base, token, deployBody(dir), path);
}
