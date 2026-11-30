// A vendor's issue as an org.example.vendor.alert v1.
const SEVERITIES = new Map([[1, "low"], [2, "medium"], [3, "high"], [4, "critical"]]);

export function toAlert(issue) {
  const severity = SEVERITIES.get(issue.level);
  if (!severity) throw new Error(`issue ${issue.id}: no severity for level ${issue.level}`);
  return { id: String(issue.id), severity, title: String(issue.summary ?? "").slice(0, 200) };
}
