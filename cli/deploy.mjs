// Deploy a built bundle (a folder `legible-app build` wrote): upload the static
// and Typst files the host doesn't have yet, each under its hash, then the bundle.
import { readFileSync } from "node:fs";
import { join } from "node:path";

// base: the host's URL. path: /api/apps, or /api/dev/apps for legible-app dev.
// Returns what the host answered: { id, version, bundleHash, files }.
export async function deployBundle(base, token, dir, path = "/api/apps") {
  const at = base.replace(/\/$/, "");
  const auth = token ? { authorization: `Bearer ${token}` } : {};
  const text = readFileSync(join(dir, "bundle.json"), "utf8");
  const built = JSON.parse(text);
  for (const hash of new Set([...Object.values(built.assets ?? {}), ...Object.values(built.typst ?? {})])) {
    const url = `${at}/api/files/${hash}`;
    if ((await fetch(url, { method: "HEAD", headers: auth })).ok) continue;
    const res = await fetch(url, { method: "PUT", headers: auth, body: readFileSync(join(dir, "files", hash)) });
    if (!res.ok) throw new Error(`file ${hash.slice(0, 12)}: ${res.status} ${await res.text()}`);
  }
  const res = await fetch(`${at}${path}`, { method: "POST", headers: { "content-type": "application/json", ...auth }, body: text });
  const answer = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${answer}`);
  return JSON.parse(answer);
}
