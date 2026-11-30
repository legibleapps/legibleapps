// A test app, made up for this repository's tests of the CLI: an app that
// calls out with a credential, publishes a stream, runs a scheduled job with
// a CPU limit of its own, and is built from several modules of its own.
//
// Once an hour its job pulls a vendor's issues through EGRESS, maps them to
// alerts (map.js) and publishes them as the "alerts" stream. Its page shows
// how the last pull went.
import { LegibleApp } from "legible:app";
import { html } from "@legibleapps/sdk";
import { toAlert } from "./map.js";

const CREDENTIAL = "vendor";
const STREAM = "alerts";

export default {
  async scheduled(info, env) {
    const writer = await env.STREAMS.begin(STREAM, { asOf: new Date(info.scheduledTime ?? Date.now()).toISOString() });
    try {
      const response = await env.EGRESS.fetch(CREDENTIAL, { method: "GET", path: "/issues" });
      if (!response.ok) throw new Error(`the vendor answered ${response.status}`);
      const alerts = (await response.json()).map(toAlert);
      if (alerts.length) await writer.append(alerts);
      await writer.commit();
      await env.STATE.put("last_pull", { at: Date.now(), alerts: alerts.length });
    } catch (e) {
      // A writer that isn't committed publishes nothing: the stream stays as it was.
      await env.STATE.put("last_pull", { at: Date.now(), error: String(e.message).slice(0, 300) });
    }
  },
};

export class App extends LegibleApp {
  async fetch() {
    const last = await this.env.STATE.get("last_pull");
    const said = !last ? "No pull yet." : last.error ? `The last pull failed: ${last.error}` : `The last pull found ${last.alerts} alerts.`;
    return new Response(String(html`<!doctype html><title>Fetcher</title><p>${said}</p>`), { headers: { "content-type": "text/html; charset=utf-8" } });
  }
}
