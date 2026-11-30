import { LegibleApp } from "legible:app";

export class App extends LegibleApp {
  async fetch() {
    return new Response("ok");
  }
}
