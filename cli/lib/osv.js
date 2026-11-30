// Asks OSV (osv.dev) which of a release's npm packages have known advisories.
// It runs in the platform Worker and in Node, so it uses only web-standard
// APIs. What leaves is package URLs and advisory ids, nothing about the app,
// its publisher or the outpost.

const BATCH = 1000; // queries per querybatch request
const MAX_BATCHES = 5;
const MAX_DETAILS = 50; // advisories fetched in full; the rest are listed by id
const RANK = { critical: 0, high: 1, moderate: 2, low: 3, unknown: 4 };

// The package URLs worth asking about: npm, with a version, each once. An
// SBOM is the publisher's, so anything else in it is ignored, not an error.
function queryable(purls) {
  if (!Array.isArray(purls)) throw new Error("purls is not a list");
  const out = new Map();
  for (const purl of purls) {
    if (typeof purl !== "string" || !purl.startsWith("pkg:npm/")) continue;
    const at = purl.lastIndexOf("@");
    if (at <= "pkg:npm/".length) continue;
    const version = purl.slice(at + 1).split(/[?#]/)[0];
    let name;
    try { name = decodeURIComponent(purl.slice("pkg:npm/".length, at)); } catch { continue; }
    if (version && name) out.set(purl, { purl, name, version });
  }
  return [...out.values()];
}

async function getJson(res) {
  if (!res.ok) throw new Error(`OSV answered ${res.status}`);
  return res.json();
}

// The vulnerability ids for each package, in the order asked.
async function queryBatches(packages, { url, fetch, signal }) {
  const ids = [];
  for (let i = 0; i < packages.length; i += BATCH) {
    const chunk = packages.slice(i, i + BATCH);
    const res = await fetch(`${url}/v1/querybatch`, {
      method: "POST", headers: { "content-type": "application/json" }, signal,
      body: JSON.stringify({ queries: chunk.map((p) => ({ package: { purl: p.purl } })) }),
    });
    const { results } = await getJson(res);
    // A short answer would silently pair vulns with the wrong packages.
    if (!Array.isArray(results) || results.length !== chunk.length) throw new Error("OSV answered the wrong number of results");
    for (const r of results) ids.push((r?.vulns ?? []).map((v) => String(v.id)));
  }
  return ids;
}

const fetchVuln = async (id, { url, fetch, signal }) =>
  getJson(await fetch(`${url}/v1/vulns/${encodeURIComponent(id)}`, { signal }));

// A version as [major, minor, patch, prerelease identifiers], or null.
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? m[4].split(".") : []] : null;
}

// Negative, zero or positive as a is before, the same as or after b: by
// major.minor.patch as numbers, and a prerelease before its release.
function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  const [pa, pb] = [a[3], b[3]];
  if (!pa.length || !pb.length) return pb.length - pa.length;
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const [x, y] = [pa[i], pb[i]];
    if (x === y) continue;
    const [nx, ny] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return pa.length - pb.length;
}

// The fix for the installed version: of this package's ranges, the one whose
// events say introduced <= installed < fixed ("0", or no introduced, is from
// the start). Null when no range with a fix holds the installed version, so a
// fix from another release line is never named.
function fixedFor(vuln, name, purl, version) {
  const installed = parseVersion(version);
  if (!installed) return null;
  const base = purl.slice(0, purl.lastIndexOf("@"));
  for (const a of vuln.affected ?? []) {
    const p = a.package ?? {};
    if (p.purl !== base && !(p.ecosystem === "npm" && p.name === name)) continue;
    for (const range of a.ranges ?? []) {
      if (range?.type !== "SEMVER" && range?.type !== "ECOSYSTEM") continue;
      let from = [0, 0, 0, []];
      for (const e of range.events ?? []) {
        if (typeof e?.introduced === "string") {
          from = e.introduced === "0" ? [0, 0, 0, []] : parseVersion(e.introduced);
        } else if (typeof e?.fixed === "string") {
          const to = parseVersion(e.fixed);
          if (from && to && compareVersions(from, installed) <= 0 && compareVersions(installed, to) < 0) return e.fixed;
          from = null;
        } else if (e?.last_affected !== undefined || e?.limit !== undefined) {
          from = null;
        }
      }
    }
  }
  return null;
}

export async function checkPackages(purls, { url = "https://api.osv.dev", fetch = globalThis.fetch, timeoutMs = 10000, now = () => new Date() } = {}) {
  const checkedAt = now().toISOString();
  try {
    const packages = queryable(purls);
    if (packages.length === 0) return { checkedAt, ok: true, advisories: [] };
    if (packages.length > BATCH * MAX_BATCHES) throw new Error("too many packages");
    // One clock for the whole check, however many requests it takes.
    const ctx = { url: url.replace(/\/+$/, ""), fetch, signal: AbortSignal.timeout(timeoutMs) };
    const found = await queryBatches(packages, ctx);
    const wanted = [...new Set(found.flat())];
    const details = new Map(await Promise.all(wanted.slice(0, MAX_DETAILS).map(async (id) => [id, await fetchVuln(id, ctx)])));
    const advisories = [];
    packages.forEach((p, i) => {
      for (const id of new Set(found[i])) {
        const v = details.get(id);
        advisories.push(v
          ? { id, aliases: (v.aliases ?? []).map(String), summary: typeof v.summary === "string" ? v.summary : null, severity: severityOf(v), package: p.name, version: p.version, fixed: fixedFor(v, p.name, p.purl, p.version), detail: true }
          : { id, aliases: [], summary: null, severity: "unknown", package: p.name, version: p.version, fixed: null, detail: false });
      }
    });
    advisories.sort((a, b) => RANK[a.severity] - RANK[b.severity] || (a.package < b.package ? -1 : a.package > b.package ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { checkedAt, ok: true, advisories };
  } catch {
    return { checkedAt, ok: false, advisories: [] };
  }
}

export function severityOf(vuln) {
  const word = String(vuln?.database_specific?.severity ?? "").toLowerCase();
  if (Object.hasOwn(RANK, word) && word !== "unknown") return word;
  const v3 = (vuln?.severity ?? []).find((s) => s?.type === "CVSS_V3");
  const score = v3 ? cvss3Score(v3.score) : null;
  if (score === null) return "unknown";
  return score >= 9 ? "critical" : score >= 7 ? "high" : score >= 4 ? "moderate" : score > 0 ? "low" : "unknown";
}

const AV = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 };
const AC = { L: 0.77, H: 0.44 };
const UI = { N: 0.85, R: 0.62 };
const CIA = { H: 0.56, L: 0.22, N: 0 };
const PR = { U: { N: 0.85, L: 0.62, H: 0.27 }, C: { N: 0.85, L: 0.68, H: 0.5 } };

// FIRST's Roundup: up to one decimal, immune to floating-point noise.
function roundUp(x) {
  const n = Math.round(x * 100000);
  return n % 10000 === 0 ? n / 100000 : (Math.floor(n / 10000) + 1) / 10;
}

// The CVSS v3.0/3.1 base score of a vector string, or null if it isn't one.
export function cvss3Score(vector) {
  const m = /^CVSS:3\.[01]\/(.+)$/.exec(String(vector));
  if (!m) return null;
  const metrics = Object.create(null);
  for (const part of m[1].split("/")) {
    const [k, v] = part.split(":");
    if (!k || !v || Object.hasOwn(metrics, k)) return null;
    metrics[k] = v;
  }
  const { AV: av, AC: ac, PR: pr, UI: ui, S: s, C: c, I: i, A: a } = metrics;
  const has = Object.hasOwn;
  if (!(has(AV, av) && has(AC, ac) && has(UI, ui) && has(PR, s) && has(PR[s], pr) && has(CIA, c) && has(CIA, i) && has(CIA, a))) return null;
  const iss = 1 - (1 - CIA[c]) * (1 - CIA[i]) * (1 - CIA[a]);
  const impact = s === "U" ? 6.42 * iss : 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15;
  if (impact <= 0) return 0;
  const exploitability = 8.22 * AV[av] * AC[ac] * PR[s][pr] * UI[ui];
  return roundUp(Math.min(s === "U" ? impact + exploitability : 1.08 * (impact + exploitability), 10));
}
