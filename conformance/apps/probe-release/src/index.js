// Never installed at start: the releases/1 cases pack it as a signed
// release, each under an id and version of their own, and it says which one
// runs.
import { LegibleApp } from "legible:app";

export class App extends LegibleApp {
  async fetch() { return new Response(`${this.env.APP.id} v${this.env.APP.version}`); }
}
