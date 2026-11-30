// Installed by scheduled-is-a-job, never at start: a schedule, and no
// default export with scheduled() to run on it, so a deploy refuses it.
import { LegibleApp } from "legible:app";

export class App extends LegibleApp {
  async fetch() { return new Response("app"); }
}
