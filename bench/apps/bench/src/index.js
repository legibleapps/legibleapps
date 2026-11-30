// The benchmark app: one path per workload in work.js, each doing a fixed
// amount of work and answering with its check value. bench/run.mjs times the
// requests. Uses only the app contract, so it runs on any runtime that
// implements it.
import { LegibleApp } from "legible:app";
import { cpu, json, kv, pull, sql } from "./work.js";

export class App extends LegibleApp {
  async fetch(request) {
    const url = new URL(request.url);
    const n = Number(url.searchParams.get("n") ?? 1000);
    switch (url.pathname) {
      case "/hello":
        return new Response("hi");
      case "/cpu":
        return Response.json(cpu(n));
      case "/json":
        return Response.json(json(n));
      case "/sql":
        return Response.json(sql(this.ctx.storage, n));
      case "/kv":
        return Response.json(kv(this.ctx.storage, n));
      case "/pull":
        return Response.json(pull(n));
      case "/emit": {
        // A signed record: the runtime's own path through its signer.
        const r = await this.env.RECORDS.emit(request.headers.get("legible-actor"), "bench-note/v1", { n }, { key: "bench" });
        return Response.json({ check: r.body.n });
      }
    }
    return new Response(`nothing at ${url.pathname}`, { status: 404 });
  }
}
