// The conformance probe for memory: it holds as much as a case asks for, in
// JavaScript objects or in ArrayBuffers, and reports how much it held; and
// its job publishes a set of about 16 MiB through a stream writer while
// holding all but a little of its limit. The memory-limit/1 and
// streams-bounded/1 profiles (docs/runtime-profiles.md) say what a runtime
// that claims them must do; this app uses only the app contract.
import { LegibleApp } from "legible:app";

const MiB = 1 << 20;

// Holds `mb` MiB at once, one MiB at a time, every page written so nothing
// is left for the system to defer. "heap": arrays of doubles (8 bytes each,
// whatever the pointer size); "buffer": ArrayBuffers, which live outside the
// JavaScript heap, so a runtime that counts only the heap misses them.
function hold(mb, kind) {
  const held = [];
  for (let i = 0; i < mb; i++) {
    if (kind === "buffer") {
      held.push(new Uint8Array(MiB).fill((i % 251) + 1));
    } else {
      // fill() is the engine's own loop, so an interpreter holds memory
      // about as fast as a JIT does; a loop in JavaScript took 2 s for half
      // of 128 MiB in QuickJS, near the CPU limit a stop must not be.
      held.push(new Array(MiB / 8).fill(i + 0.5));
    }
  }
  return held.length;
}

// ?mb=<the limit>&times=<a share of it>&kind=heap|buffer, as a case passes them.
function amount(url) {
  const mb = Number(url.searchParams.get("mb"));
  const times = Number(url.searchParams.get("times") ?? 1);
  const kind = url.searchParams.get("kind") ?? "heap";
  if (!(mb > 0) || !(times > 0) || !["heap", "buffer"].includes(kind)) throw new Error("mb, times or kind?");
  return { mb: Math.ceil(mb * times), kind };
}

export class App extends LegibleApp {
  async fetch(request) {
    const url = new URL(request.url);
    const kv = this.ctx.storage.kv;
    const S = this.env.STATE;
    switch (url.pathname) {
      case "/ping":
        return new Response("pong");

      // Holds the amount asked for, then lets it go: answered only if the
      // runtime let it.
      case "/hold": {
        const { mb, kind } = amount(url);
        return Response.json({ held: hold(mb, kind), kind });
      }

      // A write inside transactionSync, then the amount asked for, in the
      // same transaction: a stop in between must keep nothing.
      case "/tx/reset":
        kv.put("tx/n", 0);
        return Response.json({ n: 0 });
      case "/tx/hold": {
        const { mb, kind } = amount(url);
        return Response.json(this.ctx.storage.transactionSync(() => {
          kv.put("tx/n", (kv.get("tx/n") ?? 0) + 1);
          return { held: hold(mb, kind) };
        }));
      }
      case "/tx/read":
        return Response.json({ n: kv.get("tx/n") ?? 0 });

      // What the next job holds; and what the last one got to.
      case "/job/arm": {
        const job = amount(url);
        await S.delete("job/seen");
        await S.put("job/arm", job);
        return Response.json(job);
      }
      // The next job holds ballast of memoryMb - headroomMb MiB, then
      // publishes the big set through a writer.
      case "/bounded/arm": {
        const headroomMb = Number(url.searchParams.get("headroomMb"));
        // Headroom of 16 MiB would hold the whole set: the case would show nothing.
        if (!(headroomMb >= 1 && headroomMb < 16)) return new Response("headroomMb must be 1 to 15", { status: 400 });
        const ballastMb = Number(url.searchParams.get("memoryMb")) - headroomMb;
        if (!(ballastMb >= 0)) return new Response("memoryMb under headroomMb", { status: 400 });
        await S.delete("job/seen");
        await S.put("job/arm", { bounded: true, ballastMb });
        return Response.json({ ballastMb });
      }
      case "/bounded/seen": {
        const seen = (await S.get("job/seen")) ?? {};
        return Response.json({ started: Boolean(seen.started), result: seen.result ?? null, error: seen.error ?? null,
          status: await this.env.STREAMS.status("big") });
      }

      case "/job/seen": {
        const seen = (await S.get("job/seen")) ?? {};
        return Response.json({ started: Boolean(seen.started), held: seen.held ?? null });
      }
    }
    return new Response(`nothing at ${request.method} ${url.pathname}`, { status: 404 });
  }
}

// The big set, a page at a time: 15 pages of 1,000 records of about 1 KiB,
// just under 16 MiB of record-set form.
const BIG_PAGES = 15;
const bigPage = (p) => Array.from({ length: 1000 }, (_, i) => ({
  $type: "example.probe.big", version: 1, id: `big-${String(p).padStart(2, "0")}-${String(i).padStart(4, "0")}`, name: "x".repeat(1000),
}));

// Ballast held while the writer publishes: MiB of written ArrayBuffers.
const ballast = (mb) => Array.from({ length: mb }, (_, i) => new Uint8Array(MiB).fill((i % 251) + 1));

// The job holds what /job/arm asked for, saying first that it started and
// then how much it held: a run stopped at the limit never gets to the second.
// Armed by /bounded/arm, it instead publishes the big set over its ballast.
export default {
  async scheduled(info, env) {
    const job = await env.STATE.get("job/arm");
    if (!job) return;
    if (job.bounded) {
      await env.STATE.put("job/seen", { started: true });
      const held = ballast(job.ballastMb);
      try {
        const writer = await env.STREAMS.begin("big", { asOf: new Date().toISOString() });
        for (let p = 0; p < BIG_PAGES; p++) await writer.append(bigPage(p));
        const result = await writer.commit();
        await env.STATE.put("job/seen", { started: true, result: { replaced: result.replaced, count: result.count }, held: held.length });
      } catch (e) {
        await env.STATE.put("job/seen", { started: true, error: String(e?.message ?? e).slice(0, 200) });
      }
      return;
    }
    await env.STATE.put("job/seen", { started: true });
    const held = hold(job.mb, job.kind);
    await env.STATE.put("job/seen", { started: true, held });
  },
};
