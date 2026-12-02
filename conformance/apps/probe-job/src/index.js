// The conformance probe for a scheduled job: its default export's
// scheduled() runs apart from App, with no ctx, and keeps what it saw in
// STATE, which App reads back. App also exercises STATE itself. It uses only
// the app contract (docs/app-contract.md).
import { LegibleApp } from "legible:app";
// A namespace import, as a bundle may keep one: a runtime resolves it as it
// resolves named ones.
import * as time from "legible:time";

const json = (v) => Response.json(v);
const outcome = async (f) => {
  try {
    const value = await f();
    return { ok: true, value: value instanceof Map ? [...value] : value === undefined ? "<undefined>" : value };
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 200) };
  }
};

export class App extends LegibleApp {
  // Kept in memory only: if the instance is replaced, it starts again at 0.
  count = 0;

  async fetch(request) {
    const url = new URL(request.url);
    const q = (k) => url.searchParams.get(k);
    const S = this.env.STATE;
    switch (url.pathname) {
      case "/bindings":
        return json(Object.keys(this.env).sort());
      // A count held in this instance's memory.
      case "/count":
        return json({ count: ++this.count });
      case "/ping":
        return new Response("pong");
      // What the last job saw, as it kept it in STATE.
      case "/job":
        return json(await S.get("job"));
      // What legible:time answered the last job.
      case "/time/job":
        return json(await S.get("time"));
      // The platform's record of the schedule, as SCHEDULE gives it.
      case "/schedule":
        return json(await this.env.SCHEDULE.status());
      // Whether the next job throws.
      case "/fail":
        await S.put("fail", q("set") === "1");
        return json({ fail: q("set") === "1" });
      // How long the next job spins without awaiting, in loop iterations.
      case "/spin":
        await S.put("spin", Number(q("n")));
        return json({ spin: Number(q("n")) });
      // STATE, one operation a request.
      case "/state": {
        const key = q("key");
        switch (q("op")) {
          case "put": return json(await outcome(() => S.put(key, JSON.parse(q("value")))));
          case "put-undefined": return json(await outcome(() => S.put(key, undefined)));
          case "put-bytes": return json(await outcome(() => S.put(key, "x".repeat(Number(q("n"))))));
          case "get": return json(await outcome(() => S.get(key)));
          case "delete": return json(await outcome(() => S.delete(key)));
          case "list": return json(await outcome(() => S.list({ prefix: q("prefix") ?? "" })));
        }
        return new Response("op?", { status: 400 });
      }
    }
    return new Response("Not found", { status: 404 });
  }
}

export default {
  // A job: called with the run's times and the env, and nothing else.
  async scheduled(info, env) {
    const seen = { args: arguments.length, info: Object.keys(info).sort(), env: Object.keys(env).sort(), started: true };
    await env.STATE.put("job", seen);
    await env.STATE.put("time", { offset: time.utcOffset("America/New_York", 1793512800) });
    // Run code without awaiting, so a request answered meanwhile shows the
    // job isn't in the app's instance.
    const n = (await env.STATE.get("spin")) ?? 0;
    let x = 0;
    for (let i = 0; i < n; i++) x = (x * 31 + i) | 0;
    await env.STATE.put("job", { ...seen, done: true, x });
    if (await env.STATE.get("fail")) throw new Error("probe-job told to fail");
  },
};
