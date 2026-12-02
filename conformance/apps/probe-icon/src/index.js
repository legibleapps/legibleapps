// The conformance probe for icons: its pages and icon files come from web/;
// each case installs it with an icon of its own. It has no API.
import { LegibleApp } from "legible:app";

export class App extends LegibleApp {
  async fetch(request) {
    return new Response(`nothing at ${request.method} ${new URL(request.url).pathname}`, { status: 404 });
  }
}
