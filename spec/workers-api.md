# The Workers API an app uses

Status: **first draft**, from what the apps in this repository use as of
2026-11-29. Not yet part of [the app contract](app-contract.md), which lists
the Workers API subset as a known gap. This page is the evidence the subset
will be chosen from: an app that uses only what is here runs on celld today,
and on a runtime that provides exactly this.

It was made by reading the reference implementation's first apps (a policy
library, and fetchers for Aikido, Socket and GitHub), `sdk/` and
`conformance/apps/*/src`. Code an app bundles (such as `marked`,
which `sdk/markdown.js` uses) counts only for the globals it calls. A
runtime should run the real apps as well as the probes before trusting this
list: reading code finds what is named, not what a library reaches for at
run time.

## The module

- `import { LegibleApp } from "legible:app"`: the base class of
  `App`. Every app, and the only import a bundle keeps: the CLI's `build`
  refuses any other that it can't bundle, `cloudflare:*` among them.
- `App` has `this.ctx` and `this.env` as a Durable Object does.
- Methods the runtime calls: `fetch(request)`; `scheduled(info)` for an app
  with a schedule; `webSocketMessage(ws, message)` and
  `webSocketClose(ws, code, reason, wasClean)` for an app that accepts
  WebSockets (only the conformance probe today).

## `this.ctx`

| API | Used by | Status |
|---|---|---|
| `this.ctx.storage.sql.exec(query, ...bindings)` and its cursor's `.toArray()` | aikido, socket, github, the probe | In the contract (§ Storage) |
| The cursor's `.one()`, `.raw()`, `.columnNames`, `.rowsWritten`; `transactionSync`; `blockConcurrencyWhile`; `storage.kv` | the probe; an app's `storage.kv`, and writes with no `await` between them committed together, are relied on| In the contract (§ Storage), each with a conformance case |
| `this.ctx.acceptWebSocket(ws, tags)`, `getWebSockets(tag)`, `getTags(ws)`; a socket's `send` (text and binary), `close(code, reason)`, `serializeAttachment`, `deserializeAttachment`; `webSocketClose` | the probe | In the contract (§ WebSockets), each with a conformance case. `getWebSockets` is what an app broadcasts with, to everyone connected, such as a live presenter screen |
| The cursor as an iterator (`next()`, `for...of`), `.rowsRead`; `sql.databaseSize` | the probe | In the contract (§ Storage), with conformance cases. `rowsRead` is only promised to be at least the rows returned |
| `this.ctx.waitUntil` | the probe | In the contract (§ Storage), with a conformance case |
| `storage.setAlarm`, `getAlarm` | the probe | **Not available:** celld runs apps as facets, which can't set alarms; `setAlarm` throws and `getAlarm` gives `null` (in the contract, with a case). An app's timing comes from `schedule` |
| A socket's `accept()` and `addEventListener`; `webSocketError` | nothing | Not in the contract. The first two work on celld and the Rust runtime; `webSocketError` only on celld |
| `this.ctx.id`, `this.ctx.abort()` | nothing | Not in the contract: what `id` names, and what `abort` does to the instance, differ between runtimes |
| The promise-based `storage.get`/`put`/`list`, `deleteAll` | nothing | Work on celld; not in the contract, and not on the Rust runtime |
| Point-in-time recovery bookmarks | nothing | Not on celld |

## Globals

| API | Used by | For |
|---|---|---|
| `Request`: `.method`, `.url`, `.headers.get()`, `.formData()`, `.json()`, `.text()` | every app | Reading a request: forms (policies, the fetchers' status pages), JSON and text |
| `Response`: `new Response(body, { status, headers })`, `Response.json()`, `.headers.get()`, `.text()`, `.json()` | every app | Answering; reading what `EGRESS.fetch` returns |
| `URL`, `URLSearchParams` | every app; github | Paths and queries; the Link header's next page |
| `crypto.subtle.digest("SHA-256", …)` | policies | A policy's content hash |
| `TextEncoder` | policies | Bytes for that digest |
| `Date`: `Date.now()`, `new Date()`, `Date.parse()`, `.toISOString()` | policies, the fetchers | Times on records and pulls |
| `JSON` | every app | |
| `WebSocketPair` | the probe | Accepting a socket: `Object.values(new WebSocketPair())` is `[client, server]`; the app passes `server` to `this.ctx.acceptWebSocket` and answers `new Response(null, { status: 101, webSocket: client })`, which a plain Fetch `Response` would refuse |
| `fetch` | the probes, to show it fails | Never succeeds: an app has no network (§ Guarantees) |

## Not used

Notable for a runtime: no app uses `crypto.getRandomValues`,
`crypto.randomUUID`, `TextDecoder`, `atob`/`btoa`, `ReadableStream` or other
streams directly, `setTimeout`, `AbortSignal`, `structuredClone`, `Intl`, the
Cache API, `HTMLRewriter`, or `navigator`.

## What would make this the contract

1. **Run the real apps on a second runtime** and add whatever they reach
   for that reading missed.
2. **Pin the subset by compatibility date,** so its behaviour is the Workers
   runtime's at that date.
3. **A lint in the CLI's `build`** that refuses an app using anything outside
   it, so an app can't come to depend on more by accident.
4. **Conformance cases** for the parts whose behaviour matters to safety or
   to records: `crypto.subtle.digest`, `formData()`, and the SQL cursor.
