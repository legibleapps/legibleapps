// The conformance probe for EGRESS and STREAMS. It declares three
// credentials: probe-vendor, which egress-rules and egress-rate-waits set
// through the adapter, and probe-oauth and probe-github, which
// egress-minted-tokens does, and fifteen streams of two types of its own, with their schemas:
// observations and copies, which several cases share, and results, untouched,
// pages, drafts, written, w-refused, w-twice, w-clash, w-separate, w-held, w-later,
// w-limits and durable, each used by one case only. Each path is one probe;
// conformance/cases/ says what the runtime has to answer.
import { LegibleApp } from "legible:app";

const AS_OF = "2026-11-28T12:00:00Z";
const text = (body, status = 200) => new Response(body, { status });
const refused = (e) => text(`refused: ${e.message}`, 403);
const observation = (id, value) => ({ $type: "example.probe.observation", version: 1, id, value });
const result = (id, value) => ({ $type: "example.probe.result", version: 1, id, value });

export class App extends LegibleApp {
  async fetch(request) {
    const url = new URL(request.url);
    const actor = request.headers.get("legible-actor");
    const { EGRESS, STREAMS } = this.env;

    switch (url.pathname) {
      // What this app was given: it declares egress and streams, and no schedule.
      case "/bindings":
        return Response.json(Object.keys(this.env).sort());

      // Declaring egress gives EGRESS, not fetch.
      case "/network":
        try { await fetch(new URL("/", url.origin)); return text("reached"); } catch { return text("no network"); }

      // A call through a declared credential (probe-vendor unless `credential`
      // names another): what came back, and whether the proxy or the vendor
      // answered.
      case "/egress/call": {
        const r = await EGRESS.fetch(url.searchParams.get("credential") ?? "probe-vendor", {
          method: url.searchParams.get("method") ?? "GET", path: url.searchParams.get("path") ?? "/",
          ...(url.searchParams.has("query") ? { query: url.searchParams.get("query") } : {}),
          // withQuery: a query the probe makes, so it is in no request a
          // case sends: what a log holds of it, the call out put there.
          ...(url.searchParams.has("withQuery") ? { query: `q=${["sealed", "query", "value"].join("-")}` } : {}),
        });
        return text(`status ${r.status}, x-egress-error: ${r.headers.get("x-egress-error")}, body: ${await r.text()}`);
      }

      // A call's status, and two of the vendor's headers as they came back:
      // its content-type, which does, and its set-cookie, which mustn't.
      case "/egress/headers": {
        const r = await EGRESS.fetch("probe-vendor", { path: url.searchParams.get("path") ?? "/cookie" });
        await r.text();
        return Response.json({ status: r.status, contentType: r.headers.get("content-type"), setCookie: r.headers.get("set-cookie") });
      }

      case "/egress/undeclared":
        try { await EGRESS.fetch("not-declared", { path: "/" }); return text("called"); } catch (e) { return refused(e); }

      // Declared, but no signer has set it: the runtime answers for the vendor.
      case "/egress/unset": {
        const r = await EGRESS.fetch("probe-vendor", { path: "/" });
        return text(`status ${r.status}, x-egress-error: ${r.headers.get("x-egress-error")}`);
      }

      // What EGRESS.settings gives the app of its credential: never the secret.
      case "/egress/settings":
        try { return Response.json(await EGRESS.settings("probe-vendor")); } catch (e) { return refused(e); }

      case "/streams/undeclared":
        try { await STREAMS.replace("not-declared", [], { asOf: AS_OF }); return text("replaced"); } catch (e) { return refused(e); }

      case "/streams/wrong":
        try {
          await STREAMS.replace("observations", [observation("a", "not a number")], { asOf: AS_OF });
          return text("replaced");
        } catch (e) { return refused(e); }

      // replace's whole answer, as JSON.
      case "/streams/right":
        return Response.json(await STREAMS.replace("observations", [observation("a", 1), observation("b", 2)], { asOf: AS_OF }));

      // Half the set, with minRatio 0.75: held for a signer, not published.
      case "/streams/shrink":
        return Response.json(await STREAMS.replace("observations", [observation("a", 1)], { asOf: AS_OF, minRatio: 0.75 }));

      case "/streams/status":
        return Response.json(await STREAMS.status(url.searchParams.get("stream") ?? "observations"));

      // A stream only streams-replace-result publishes to, so its first set is
      // new whatever ran before. (untouched is never published to.)
      case "/streams/results":
        return Response.json(await STREAMS.replace("results", [result("a", 1), result("b", 2)], { asOf: AS_OF }));

      // A set for streams-read, with ids whose UTF-8 byte order isn't
      // JavaScript's < order: é (U+00E9), U+E000, and 😀 (U+1F600, which
      // JavaScript's < puts before U+E000).
      case "/streams/pages":
        return Response.json(await STREAMS.replace("pages",
          ["p-b", "p-a", "p-\u{1F600}", "p-\uE000", "p-\u00E9"].map((id, k) => result(id, k)), { asOf: AS_OF }));
      // drafts, for streams-read-held: a set of five, then a pull of two,
      // under half of it, which is held.
      case "/streams/drafts":
        return Response.json(await STREAMS.replace("drafts", [1, 2, 3, 4, 5].map((k) => result(`d-${k}`, k)), { asOf: AS_OF }));
      case "/streams/drafts-held":
        return Response.json(await STREAMS.replace("drafts", [result("d-held-b", 1), result("d-held-a", 0)], { asOf: AS_OF, minRatio: 0.5 }));
      case "/streams/read":
      case "/streams/read-held": {
        const q = url.searchParams;
        const read = url.pathname === "/streams/read" ? "read" : "readHeld";
        try {
          return Response.json(await STREAMS[read](q.get("stream") ?? "pages", {
            after: q.has("after") ? q.get("after") : null, ...(q.has("limit") ? { limit: Number(q.get("limit")) } : {}),
          }));
        } catch (e) {
          return refused(e);
        }
      }

      // A signer's release of the held set, by the hash status shows, as a
      // fetcher's status page does it.
      case "/streams/release-held":
        try {
          const { held } = await STREAMS.status("observations");
          return Response.json(await STREAMS.release(actor, "observations", { sha256: held?.sha256 ?? "0".repeat(64) }));
        } catch (e) { return refused(e); }

      // Another stream of the same type: its ids may not be another stream's.
      case "/streams/copy":
        try {
          const r = await STREAMS.replace("copies", [observation(url.searchParams.get("id"), 3)], { asOf: AS_OF });
          return text(`replaced ${r.count}`);
        } catch (e) { return refused(e); }

      // A set through a writer (STREAMS.begin): ?parts=[[[id, value], ...], ...],
      // one append a part, in the order given; ?commit=no leaves it
      // uncommitted. Reports each append, the status before commit (nothing
      // shows yet), commit's answer, whether the writer takes more after it,
      // and the status after.
      case "/streams/write": {
        const q = url.searchParams;
        const stream = q.get("stream");
        const out = { appended: [] };
        const writer = await STREAMS.begin(stream, { asOf: AS_OF, ...(q.has("minRatio") ? { minRatio: Number(q.get("minRatio")) } : {}) });
        for (const part of JSON.parse(q.get("parts"))) {
          try {
            await writer.append(part.map(([id, value]) => result(id, value)));
            out.appended.push("ok");
          } catch (e) { out.appended.push(`refused: ${e.message}`); }
        }
        out.before = await STREAMS.status(stream);
        if (q.get("commit") !== "no") {
          try { out.result = await writer.commit(); } catch (e) { out.result = `refused: ${e.message}`; }
          try { await writer.append([result(`${stream}-late`, 0)]); out.after = "appended"; } catch { out.after = "refused"; }
          try { await writer.commit(); out.again = "committed"; } catch { out.again = "refused"; }
        }
        out.status = await STREAMS.status(stream);
        return Response.json(out);
      }
      // The same records, sorted, in one replace: ?records=[[id, value], ...].
      // A refusal is the probe's 403, with the runtime's message.
      case "/streams/replace":
        try {
          return Response.json(await STREAMS.replace(url.searchParams.get("stream"),
            JSON.parse(url.searchParams.get("records")).map(([id, value]) => result(id, value)), { asOf: AS_OF }));
        } catch (e) { return refused(e); }
      // Writers are separate: one never committed, and two committed in turn.
      case "/streams/write-separate": {
        const s = "w-separate";
        const abandoned = await STREAMS.begin(s, { asOf: AS_OF });
        await abandoned.append([result("ws-abandoned", 0)]);
        const first = await STREAMS.begin(s, { asOf: AS_OF });
        const second = await STREAMS.begin(s, { asOf: AS_OF });
        await first.append([result("ws-first-a", 1), result("ws-first-b", 2)]);
        await second.append([result("ws-second", 3)]);
        await first.append([result("ws-first-c", 4)]);
        const one = await first.commit();
        const two = await second.commit();
        const { records } = await STREAMS.read(s);
        return Response.json({ first: one.count, second: two.count, ids: records.map((r) => r.id) });
      }

      // A writer kept on the instance from one request to the next:
      // ?step=begin begins it and appends one record; ?step=finish appends
      // another and commits.
      case "/streams/write-later": {
        const s = "w-later";
        if (url.searchParams.get("step") === "begin") {
          this.later = await STREAMS.begin(s, { asOf: AS_OF });
          await this.later.append([result("wl-a", 1)]);
          return Response.json({ begun: true, status: await STREAMS.status(s) });
        }
        if (!this.later) return text("no writer kept", 409);
        await this.later.append([result("wl-b", 2)]);
        return Response.json({ result: await this.later.commit(), status: await STREAMS.status(s) });
      }

      // A writer's limits: more than 10,000 records in one append; a set
      // that crosses 16 MiB over several appends (about 1.05 MiB each, so the
      // 16th crosses); and begin's options.
      case "/streams/write-limits": {
        const s = "w-limits";
        const out = {};
        const tooMany = await STREAMS.begin(s, { asOf: AS_OF });
        try {
          await tooMany.append(Array.from({ length: 10001 }, (_, k) => result(`wm-${k}`, k)));
          out.tooMany = "appended";
        } catch (e) { out.tooMany = `refused: ${e.message}`; }
        try { await tooMany.commit(); out.tooManyAfter = "committed"; } catch { out.tooManyAfter = "refused"; }
        const pad = "x".repeat(1100000);
        const big = await STREAMS.begin(s, { asOf: AS_OF });
        out.bigAppended = 0;
        for (let k = 0; k < 20; k++) {
          try {
            await big.append([{ ...result(`wb-${String(k).padStart(2, "0")}`, k), pad }]);
            out.bigAppended++;
          } catch (e) { out.bigRefused = `refused: ${e.message}`; break; }
        }
        try { await big.commit(); out.bigAfter = "committed"; } catch { out.bigAfter = "refused"; }
        for (const [name, options] of [["badAsOf", { asOf: "not a time" }], ["badMinRatio", { asOf: AS_OF, minRatio: 2 }]]) {
          try { await STREAMS.begin(s, options); out[name] = "begun"; } catch (e) { out[name] = `refused: ${e.message}`; }
        }
        out.status = await STREAMS.status(s);
        return Response.json(out);
      }

      case "/streams/release":
        try {
          await STREAMS.release(actor, "observations", { sha256: "0".repeat(64) });
          return text("released");
        } catch (e) { return refused(e); }
    }
    return text(`nothing at ${request.method} ${url.pathname}`, 404);
  }
}
