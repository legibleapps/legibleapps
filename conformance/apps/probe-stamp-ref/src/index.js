// Installed by the records-deploy-refused case, never at start: its type stamps
// a ref(person) field, which a runtime can't fill, so a deploy refuses it.
import { LegibleApp } from "legible:app";

export class App extends LegibleApp {
  async fetch() {
    return new Response("installed");
  }
}
