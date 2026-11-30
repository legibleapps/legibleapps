// The lines legible-app release and legible-app install print about known vulnerabilities.
// packages: how many npm packages the release has; check: lib/osv.js's Check, or null (an old release).
// Values come from OSV or a publisher's SBOM and reach a terminal: no control characters.
const safe = (v) => String(v).replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");

export function formatAdvisories(packages, check) {
  if (!check) return [];
  const head = `  ${packages} ${packages === 1 ? "package" : "packages"}; `;
  if (!check.ok) return [`${head}couldn't check for known vulnerabilities`];
  const n = check.advisories.length;
  if (n === 0) return [`${head}no known vulnerabilities`];
  return [
    `${head}${n} known ${n === 1 ? "vulnerability" : "vulnerabilities"}:`,
    ...check.advisories.map((a) =>
      `    ${safe(a.package)} ${safe(a.version)}  ${safe(a.id)}${a.aliases?.length ? ` (${a.aliases.map(safe).join(", ")})` : ""}  ${safe(a.severity)}${a.fixed ? `  fixed in ${safe(a.fixed)}` : ""}`),
  ];
}
