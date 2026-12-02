// Installed by the emit-reserved-types case, never at start: it declares
// org.legibleapps.app-approval at version 2, a type the runtime keeps for itself at every version, so a
// deploy refuses it.
import { LegibleApp } from "legible:app";

export class App extends LegibleApp {
  async fetch() { return new Response("probe-emits-approval"); }
}
