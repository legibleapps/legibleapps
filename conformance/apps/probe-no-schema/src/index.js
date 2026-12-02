// Installed by the records-deploy-refused case, never at start: it declares a
// type that isn't tech.monorail.* with no schema, so a deploy refuses it.
import { LegibleApp } from "legible:app";

export class App extends LegibleApp {
  async fetch() {
    return new Response("installed");
  }
}
