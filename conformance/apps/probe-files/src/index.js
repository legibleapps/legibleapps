// The conformance probe for an app with static files: its pages come from
// web/; its API is here.
import { LegibleApp } from "legible:app";

export class App extends LegibleApp {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/hello") return Response.json({ hello: true });
    // Script from fetch, which the runtime must refuse: the usual type, an
    // old alias, and one with parameters in odd case.
    const scriptTypes = {
      "/api/script": "text/javascript",
      "/api/script-old": "application/x-javascript",
      "/api/script-params": "Text/JavaScript; charset=utf-8",
    };
    if (scriptTypes[url.pathname]) {
      return new Response("(window.ran = window.ran || []).push('served by fetch');", { headers: { "content-type": scriptTypes[url.pathname] } });
    }
    // Text that would run as script if a browser sniffed it.
    if (url.pathname === "/api/plain") return new Response("(window.ran = window.ran || []).push('sniffed from fetch');", { headers: { "content-type": "text/plain" } });
    // Signs with whatever token it is given: a case gives it another app's.
    if (url.pathname === "/api/emit-with" && request.method === "POST") {
      try {
        await this.env.RECORDS.emit(await request.text(), "example.probe.note", { note: "with another app's token" });
        return new Response("emitted");
      } catch (e) {
        return new Response(`refused: ${e.message}`, { status: 403 });
      }
    }
    return new Response(`nothing at ${request.method} ${url.pathname}`, { status: 404 });
  }
}
