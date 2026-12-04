# The Workers API an app uses

Status: **first draft**, from what the apps in this repository use as of
2026-11-29. Not yet part of [the app contract](app-contract.md), which lists
the Workers API subset as a known gap. This page is the evidence the subset
will be chosen from: an app that uses only what the contract and the Rust
runtime both have, below, runs on the reference runtime and the Rust
runtime today, and on a runtime that provides exactly this.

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
  with a schedule; `webSocketMessage(ws, message)` for an app that accepts
  WebSockets (only the conformance probe today).

## `this.ctx`

What of the Durable Object API an app gets. The contract's column is what
an app may rely on. The Rust runtime's is what it implements as of
2026-11-30: it runs apps on QuickJS, with no Workers code, so its column is
the API written from the contract alone, and the best guide to what a
runtime other than the reference one will have. The reference runtime runs
on celld today, which as a Workers Durable Object host has more (the
promise-based storage API, `deleteAll`); that is celld's, and may not
outlast it.

| API | Used by | Contract | Rust runtime |
|---|---|---|---|
| `storage.sql.exec(query, ...bindings)`; the cursor's `.toArray()`, `.one()`, `.raw()`, `.columnNames`, `.rowsWritten`, and iterating it | aikido, socket, github, the probe | Yes (§ Storage) | Yes |
| The cursor's `.rowsRead`; `storage.sql.databaseSize` | nothing | No | Yes |
| `storage.kv`: `get`, `put`, `delete`, `list` | the probe | Yes (§ Storage) | Yes; `put` refuses a value that isn't JSON |
| `storage.transactionSync(fn)` | the probe; writes that must land together | Yes (§ Storage) | Yes, a savepoint inside another |
| `blockConcurrencyWhile(fn)` | the probe | Yes (§ Storage) | Yes |
| `acceptWebSocket(ws)`, then `webSocketMessage(ws, message)` | the probe | Yes (§ An app) | Yes |
| `acceptWebSocket(ws, tags)`, `getWebSockets(tag)`, `getTags(ws)` | nothing yet | No. Needed when an app broadcasts to everyone connected, such as a live presenter screen | Yes, for the instance's open sockets |
| `webSocketClose(ws, code, reason, wasClean)` | nothing | No (§ Known gaps) | Yes |
| `ws.serializeAttachment(v)`, `ws.deserializeAttachment()` | nothing | No | Yes, kept in the instance's memory: gone with it |
| `webSocketError`, `setWebSocketAutoResponse`, `getHibernatableWebSocketEventTimeout` | nothing | No | Absent: `webSocketError` is never called |
| `ctx.id`: `toString()`, `name`, `equals()` | nothing | No | Yes: the app's id |
| `waitUntil(p)` | nothing | No | Accepted, but keeps nothing alive; a rejection is logged |
| `abort()` | nothing | No | Throws |
| `storage.setAlarm`, `getAlarm`, `deleteAlarm`; `alarm()` | nothing | **Not available:** an app's timing comes from `schedule` | `setAlarm` throws, `getAlarm` gives `null`, `deleteAlarm` does nothing, `alarm()` is never called |
| The promise-based `storage.get`, `put`, `delete`, `list`; `deleteAll`; `sync` | nothing | No | Absent |
| Point-in-time recovery bookmarks | nothing | No | Absent |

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
streams directly, `setTimeout`, `AbortSignal`, `structuredClone`, the
Cache API, `HTMLRewriter`, or `navigator`. An app has no `Intl` and no `Temporal` at all
([app contract](app-contract.md), § Time).

## What would make this the contract

1. **Run the real apps on a second runtime** and add whatever they reach
   for that reading missed.
2. **Pin the subset by compatibility date,** so its behaviour is the Workers
   runtime's at that date.
3. **A lint in the CLI's `build`** that refuses an app using anything outside
   it, so an app can't come to depend on more by accident.
4. **Conformance cases** for the parts whose behaviour matters to safety or
   to records: `crypto.subtle.digest`, `formData()`, and the SQL cursor.
