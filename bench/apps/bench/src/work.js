// The benchmark's workloads: fixed amounts of work, each returning a check
// value that depends on all of it, so a runtime that skipped or changed some
// of it is caught. Nothing here reads a clock: a Workers runtime's clock
// doesn't move while code runs, so the runner times each request from outside.
// Shared by the bench app (src/index.js) and the Node baseline (node.mjs).

// Integer arithmetic in a loop: the engine's speed.
export function cpu(iterations) {
  let x = 0;
  for (let i = 0; i < iterations; i++) x = (x + (i % 7) * (i & 15)) | 0;
  return { iterations, check: x };
}

// JSON.stringify and JSON.parse of a list of small objects.
export function json(items) {
  const payload = { items: Array.from({ length: items }, (_, i) => ({ i, s: `item-${i}`, v: i * 1.5, ok: i % 3 === 0 })) };
  const text = JSON.stringify(payload);
  const back = JSON.parse(text);
  let sum = 0;
  for (const it of back.items) sum += it.i;
  return { items, bytes: text.length, check: sum };
}

// SQL: n single-row inserts (each its own statement, as apps write), then
// an aggregate over them.
export function sql(storage, n) {
  const sql = storage.sql;
  sql.exec("CREATE TABLE IF NOT EXISTS bench (k INTEGER PRIMARY KEY, v TEXT)");
  sql.exec("DELETE FROM bench");
  for (let i = 0; i < n; i++) sql.exec("INSERT INTO bench VALUES (?, ?)", i, `value-${i}`);
  const row = sql.exec("SELECT COUNT(*) AS c, SUM(k) AS s FROM bench").one();
  return { n, check: row.c + row.s };
}

// Key-value: n puts of a small object, then n gets.
export function kv(storage, n) {
  const kv = storage.kv;
  for (let i = 0; i < n; i++) kv.put(`bench/${i}`, { i, v: "x".repeat(50) });
  let acc = 0;
  for (let i = 0; i < n; i++) acc += kv.get(`bench/${i}`).i;
  return { n, check: acc };
}

// A fetcher's pull, less the network: a vendor's JSON text parsed, mapped to
// alerts, and the alerts serialized, as they cross to STREAMS.replace. The
// vendor, its issues and the mapping are all invented, shaped like what a
// security scanner exports and what a fetcher does with it: skip what is
// closed or ignored, check and normalise fields, turn epoch seconds into
// dates, build a nested alert, keep one per key, and sort. The text is made
// once per size.
const exports = new Map();
const KINDS = ["dependency", "code", "secret", "cloud", "container", "license"];
const STATUSES = ["open", "closed", "ignored", "snoozed"];
const SEVERITIES = ["critical", "high", "medium", "low", "info"];
function vendorExport(n) {
  if (!exports.has(n)) {
    const issues = Array.from({ length: n }, (_, k) => ({
      id: 1_000_000_000 + k, group: 6_100_000 + (k % 997), kind: KINDS[k % KINDS.length],
      rule: { id: `rule-${k % 211}`, title: `Example rule ${k % 211}` }, surface: "backend",
      score: k % 100, base_score: (k % 100) / 10, severity: SEVERITIES[k % 5], status: STATUSES[k % STATUSES.length],
      ignored_by: k % 8 === 2 ? "auto" : null,
      location: { package: `example-package-${k % 389}`, file: "package-lock.json", line: k % 400 },
      advisory: `CVE-2099-${10000 + (k % 5000)}`, weaknesses: ["CWE-1321", "NVD-CWE-noinfo"],
      first_seen: 1_794_124_800 + k * 60, closed: k % 4 === 1 ? 1_795_124_800 + k : null,
      repo: { id: 2_000_000 + (k % 53), name: `acme/repo-${k % 53}`, branch: "main" },
      due: 1_796_716_800, versions: { installed: "1.2.0", fixed: ["1.2.4", "2.0.1"] },
    }));
    exports.set(n, JSON.stringify(issues));
  }
  return exports.get(n);
}

const iso = (seconds) => (typeof seconds === "number" ? new Date(seconds * 1000).toISOString() : null);

function mapIssues(issues, { asOf, producedBy }) {
  const byKey = new Map();
  let skipped = 0;
  for (const i of issues) {
    if (i.status === "closed" || i.status === "ignored" || i.ignored_by) { skipped++; continue; }
    if (!SEVERITIES.includes(i.severity) || typeof i.id !== "number") { skipped++; continue; }
    const weaknesses = (i.weaknesses ?? []).filter((w) => /^CWE-[0-9]+$/.test(w));
    const key = `${i.repo.name}:${i.rule.id}:${i.location.package}`.toLowerCase();
    const alert = {
      id: `vendor-${i.id}`, key, as_of: asOf, produced_by: producedBy,
      severity: i.severity, score: Math.round(i.base_score * 10) / 10, kind: i.kind,
      title: i.rule.title.trim(), advisory: /^CVE-\d{4}-\d+$/.test(i.advisory) ? i.advisory : null, weaknesses,
      location: { repository: i.repo.name, branch: i.repo.branch, path: i.location.file, line: i.location.line, package: i.location.package },
      versions: { installed: i.versions.installed, fixed: [...i.versions.fixed].sort() },
      first_seen: iso(i.first_seen), due: iso(i.due), snoozed: i.status === "snoozed",
    };
    const had = byKey.get(key);
    if (!had || had.score < alert.score) byKey.set(key, alert);
  }
  const records = [...byKey.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { records, skipped };
}

export function pull(n) {
  const issues = JSON.parse(vendorExport(n));
  const { records, skipped } = mapIssues(issues, { asOf: "2026-11-29T00:00:00Z", producedBy: { system: "bench", id: "bench" } });
  const out = JSON.stringify(records);
  return { n, check: records.length * 1_000_000 + skipped * 1000 + (out.length % 1000), bytes: out.length };
}
