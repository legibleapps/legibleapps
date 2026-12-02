// Installed by the emit-reserved-types case, never at start: it declares
// org.legibleapps.publisher-trust at version 3, a type the runtime keeps for itself at every version
// (a signer's trust in a catalog's publisher), so a deploy refuses it.
import { LegibleApp } from "legible:app";

export class App extends LegibleApp {
  async fetch() { return new Response("probe-emits-trust"); }
}
