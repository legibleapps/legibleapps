// Installed by the feed-ids-at-deploy case, never at start: clash-one's
// stream and clash-two's would both be the feed stream clash-a-b.
import { LegibleApp } from "legible:app";

export class App extends LegibleApp {
  async fetch() { return new Response("clash"); }
}
