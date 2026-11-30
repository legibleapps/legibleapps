// Installed by scheduled-is-a-job, never at start: App.scheduled(), which
// is never called (a scheduled run is a job), so a deploy refuses it.
import { LegibleApp } from "legible:app";

export class App extends LegibleApp {
  async fetch() { return new Response("app"); }
  async scheduled() {}
}
