// Imports packages written into node_modules by tests/sbom.test.mjs. unused is
// imported for its (tree-shaken) export, so it must not be in the SBOM.
import { LegibleApp } from "legible:app";
import { html } from "@legibleapps/sdk";
import plain from "plain";
import twice from "twice";
import { pkg } from "@scope/pkg";
import nested from "nested/esm/index.js";
import { unused } from "unused";

export class App extends LegibleApp {
  async fetch() {
    return new Response(html`<p>${plain()} ${twice} ${pkg} ${nested}</p>`.toString());
  }
}
void unused;
