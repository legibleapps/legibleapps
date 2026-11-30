// Installed by the reserved-app-ids case, never at start: its id is host,
// which the runtime keeps for itself, so a deploy refuses it.
import { LegibleApp } from "legible:app";

export class App extends LegibleApp {
  async fetch() { return new Response("outpost"); }
}
