import test from "node:test";
import assert from "node:assert/strict";
import { formatAdvisories } from "../cli/advisories.mjs";

const adv = (o) => ({ id: "GHSA-x", aliases: [], summary: "s", severity: "high", package: "marked", version: "1.0.0", fixed: null, detail: true, ...o });

test("no check: nothing to print", () => assert.deepEqual(formatAdvisories(3, null), []));
test("a clean check", () => {
  assert.deepEqual(formatAdvisories(12, { checkedAt: "t", ok: true, advisories: [] }), ["  12 packages; no known vulnerabilities"]);
  assert.deepEqual(formatAdvisories(1, { checkedAt: "t", ok: true, advisories: [] }), ["  1 package; no known vulnerabilities"]);
});
test("advisories, with aliases and a fix when there are some", () => {
  const check = { checkedAt: "t", ok: true, advisories: [
    adv({ id: "GHSA-a", aliases: ["CVE-1", "CVE-2"], fixed: "15.0.7", summary: "<b>x</b>" }),
    adv({ id: "GHSA-b", package: "left-pad", version: "2.0.0", severity: "low" }),
  ] };
  assert.deepEqual(formatAdvisories(5, check), [
    "  5 packages; 2 known vulnerabilities:",
    "    marked 1.0.0  GHSA-a (CVE-1, CVE-2)  high  fixed in 15.0.7",
    "    left-pad 2.0.0  GHSA-b  low",
  ]);
  assert.deepEqual(formatAdvisories(1, { checkedAt: "t", ok: true, advisories: [adv({})] }), [
    "  1 package; 1 known vulnerability:", "    marked 1.0.0  GHSA-x  high",
  ]);
});
test("a check that failed", () => {
  assert.deepEqual(formatAdvisories(4, { checkedAt: "t", ok: false, advisories: [] }), ["  4 packages; couldn't check for known vulnerabilities"]);
});
test("control characters in an advisory never reach the terminal", () => {
  const bad = "\x1b[31mx\ny\x9b\x7f";
  const lines = formatAdvisories(1, { checkedAt: "t", ok: true, advisories: [adv({ id: bad, package: bad, version: bad, severity: bad, fixed: bad, aliases: [bad] })] });
  assert.equal(lines.length, 2);
  for (const l of lines) assert.doesNotMatch(l, /[\u0000-\u001f\u007f-\u009f]/);
});
