// A test app, made up for this repository's tests of the CLI: what the build,
// the SBOM and a release see of an app that bundles the SDK (and so marked),
// emits records of three types, and has a fixture. It has no files of its own.
//
// Signers publish pages in Markdown and keep a roster; everyone reads the
// pages and acknowledges each.
import { LegibleApp } from "legible:app";
import { html, markdown } from "@legibleapps/sdk";
import { latest, pageId } from "./pages.js";

const PAGE = "handbook-page/v1";
const ACK = "handbook-ack/v1";

const layout = (title, body) => new Response(String(html`<!doctype html>
<html lang="en"><meta charset="utf-8"><title>${title} · Handbook</title>
<main>${body}</main></html>`), { headers: { "content-type": "text/html; charset=utf-8" } });

export class App extends LegibleApp {
  async fetch(request) {
    const url = new URL(request.url);
    const user = JSON.parse(request.headers.get("legible-user") ?? "null");
    const actor = request.headers.get("legible-actor");
    const base = request.headers.get("legible-base") ?? "";
    if (!user) return new Response("not signed in", { status: 401 });
    const records = this.env.RECORDS;
    if (request.method === "GET" && url.pathname === "/") {
      const pages = latest(await records.list(PAGE, { limit: 1000 }));
      return layout("Pages", html`<ul>${pages.map((p) => html`<li><a href="${base}/p/${p.body.pageId}">${p.body.title}</a></li>`)}</ul>`);
    }
    const id = /^\/p\/([a-z0-9-]+)$/.exec(url.pathname)?.[1];
    if (request.method === "GET" && id) {
      const page = latest(await records.list(PAGE, { limit: 1000 })).find((p) => p.body.pageId === id);
      if (!page) return new Response("no such page", { status: 404 });
      return layout(page.body.title, html`${markdown(page.body.markdown)}<form method="post"><button>I've read it</button></form>`);
    }
    if (request.method === "POST" && id) {
      await records.emit(actor, ACK, { pageId: id, by: user.sub });
      return new Response(null, { status: 303, headers: { location: `${base}/p/${id}` } });
    }
    if (request.method === "POST" && url.pathname === "/publish" && user.tier === "signer") {
      const form = await request.formData();
      const title = String(form.get("title") ?? "");
      await records.emit(actor, PAGE, { pageId: pageId(title), title, markdown: String(form.get("markdown") ?? "") });
      return new Response(null, { status: 303, headers: { location: `${base}/` } });
    }
    return new Response("not found", { status: 404 });
  }
}
