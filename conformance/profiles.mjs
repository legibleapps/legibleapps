// The profiles docs/runtime-profiles.md defines, read from the page itself so
// the runner and test/contract.test.mjs can't disagree with it: each
// `## <name>/<version>` section, its parameters, and its guarantees with the
// cases each names.
import { readFileSync } from "node:fs";

export const PROFILES_DOC = new URL("../spec/runtime-profiles.md", import.meta.url);

// The rows of the first table under `### <heading>` in a section, each as its
// cells, header and rule left out.
function tableRows(section, heading) {
  const body = section.split(new RegExp(`^### ${heading}$`, "m"))[1]?.split(/^##+ /m)[0] ?? "";
  return body.split("\n").filter((l) => l.startsWith("|") && !/^\|\s*-/.test(l)).slice(1)
    .map((l) => l.slice(1, -1).split(" | ").map((c) => c.trim()));
}

export const namedCases = (cell) => [...cell.matchAll(/\(\.\.\/conformance\/cases\/([a-z0-9-]+)\.json\)/g)].map((m) => m[1]);

// Map of name ("memory-limit/1") to { params: [names], min: { name: least
// value }, guarantees: [{ text, cases, cell }], with: [profiles it is claimed
// only with] }. A parameter's least value is the N of "a whole number from N"
// in its meaning (1 if it doesn't say). A profile names
// those in a sentence of its own section: "Claimed only with `a/1`[, `b/1`]".
export function readProfiles(text = readFileSync(PROFILES_DOC, "utf8")) {
  const profiles = new Map();
  for (const section of text.split(/^## /m).slice(1)) {
    const name = section.split("\n")[0].trim();
    if (!/^[a-z][a-z0-9-]*\/[1-9][0-9]*$/.test(name)) continue;
    const only = /Claimed only with ((?:`[^`]+`(?:,? (?:and )?)?)+)/.exec(section);
    const paramRows = tableRows(section, "Parameters");
    profiles.set(name, {
      with: only ? [...only[1].matchAll(/`([^`]+)`/g)].map((m) => m[1]) : [],
      params: paramRows.map((r) => r[0].replace(/`/g, "")),
      min: Object.fromEntries(paramRows.map((r) => [r[0].replace(/`/g, ""), Number(/whole number from ([0-9]+)/i.exec(r.at(-1))?.[1] ?? 1)])),
      guarantees: tableRows(section, "Guarantees").map((r) => ({ text: r[0], cell: r.at(-1), cases: namedCases(r.at(-1)) })),
    });
  }
  return profiles;
}
