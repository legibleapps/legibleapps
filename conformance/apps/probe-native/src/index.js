// Never installed at start: the native-apps/1 cases install it, each under
// an id of their own, and a runtime that doesn't claim the profile refuses it
// (native-apps-unavailable). Native apps may call the paths its manifest
// declares; people may call any. It reports what reached it, remembers each
// path it was asked for, and reads and revokes its native apps.
import { LegibleApp } from "legible:app";

const text = (body, status = 200) => new Response(body, { status });
const json = (value, headers = {}) => Response.json(value, { headers });

export class App extends LegibleApp {
  async fetch(request) {
    const url = new URL(request.url);
    const h = request.headers;
    const native = h.get("legible-native-app");
    // Every path that woke the app, so a case can see one never did.
    this.ctx.storage.kv.put(`seen:${url.pathname}`, true);

    switch (url.pathname) {
      // What reached the app, and from whom. It also tries to set a cookie,
      // which the runtime drops.
      case "/whoami":
        return json({
          nativeApp: native === null ? null : JSON.parse(native),
          user: JSON.parse(h.get("legible-user") ?? "null"),
          actor: h.has("legible-actor"),
          cookie: h.has("cookie"),
          authorization: h.has("authorization"),
          signature: h.has("signature") || h.has("signature-input"),
          planted: h.get("legible-planted"),
        }, { "set-cookie": "probe=1; Path=/" });

      case "/report":
        return json({ got: await request.text() });

      // Only a native app may call this one's path, whatever the id.
      case "/emit":
        try {
          await this.env.RECORDS.emit(h.get("legible-actor"), "example.probe.note", { note: "from a native app" });
          return text("emitted");
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }

      // The app's own answer for a path that is also one of its files: a
      // native app gets this, never the file.
      case "/hello.txt":
        return text("from the app\n");

      // For people: whether a path ever woke the app.
      case "/seen":
        return json({ seen: this.ctx.storage.kv.get(`seen:${url.searchParams.get("path")}`) === true });

      case "/list":
        return json({ nativeApps: await this.env.NATIVE_APPS.list() });

      case "/get":
        return json({ nativeApp: await this.env.NATIVE_APPS.get(url.searchParams.get("id")) });

      case "/revoke":
        if (request.method !== "POST") return text("POST", 405);
        try {
          return json({ revoked: await this.env.NATIVE_APPS.revoke(url.searchParams.get("id")) });
        } catch (e) {
          return text(`refused: ${e.message}`, 400);
        }

      case "/bindings":
        return json(Object.keys(this.env).sort());
    }
    if (url.pathname.startsWith("/items/")) return json({ item: url.pathname.slice("/items/".length) });
    return text("not found", 404);
  }
}
