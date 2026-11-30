// Writes conformance/guarantees.json from the spec: what the conformance
// runner needs from spec/app-contract.md and spec/runtime-profiles.md
// (conformance/profiles.mjs). Run it after changing either page:
//   npm run guarantees
import { readFileSync, writeFileSync } from "node:fs";
import { GUARANTEES, guaranteesOf } from "../conformance/profiles.mjs";

const spec = (page) => readFileSync(new URL(`../spec/${page}`, import.meta.url), "utf8");
writeFileSync(GUARANTEES, `${JSON.stringify(guaranteesOf(spec("app-contract.md"), spec("runtime-profiles.md")), null, 2)}\n`);
