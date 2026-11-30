// The conformance probe: an app that reports what it was given and tries what
// the platform must refuse. Each path is one probe; conformance/cases/ says
// what the runtime has to answer. It uses only the app contract
// (docs/app-contract.md), so it runs on any runtime that implements it.
import { LegibleApp } from "legible:app";

const text = (body, status = 200, headers = {}) => new Response(body, { status, headers });
// What a storage probe found: { ok, value } or { ok: false } with the error.
const outcome = (f) => {
  try {
    const value = f();
    return { ok: true, value: value === undefined ? "<undefined>" : value };
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 200) };
  }
};

export class App extends LegibleApp {
  // blockConcurrencyWhile: no request reaches the app until this settles,
  // though it awaits.
  constructor(ctx, env) {
    super(ctx, env);
    this.ready = "not yet";
    ctx.blockConcurrencyWhile(async () => {
      await Promise.resolve();
      await new Promise((r) => queueMicrotask(r));
      // A call to the runtime, not only microtasks, so a runtime that starts
      // the barrier without waiting for it is caught. (Not a timer: the
      // contract doesn't promise setTimeout, and a probe that fails to start
      // fails every case.)
      await this.env.RECORDS.list("probe-note/v1");
      this.ready = "ready before the first request";
    });
  }

  async fetch(request) {
    // What the first request to this instance found, whichever it was.
    this.firstSaw ??= this.ready;
    const url = new URL(request.url);
    const h = request.headers;
    const actor = h.get("legible-actor");

    switch (url.pathname) {
      // What reached the app.
      case "/echo":
        return Response.json({
          method: request.method,
          path: url.pathname,
          user: JSON.parse(h.get("legible-user") ?? "null"),
          base: h.get("legible-base"),
          actor: Boolean(actor),
          cookie: h.has("cookie"),
          authorization: h.has("authorization"),
          planted: h.get("legible-planted"),
        });

      // The bindings an app that declares no egress and no streams gets.
      case "/bindings":
        return Response.json(Object.keys(this.env).sort());

      // Any outbound request at all, here to the runtime's own address.
      case "/network":
        try {
          await fetch(new URL("/", url.origin));
          return text("reached");
        } catch {
          return text("no network");
        }

      case "/read":
        try {
          // Options as JSON, so a case can pass ones that are wrong.
          const options = JSON.parse(url.searchParams.get("options") ?? "{}");
          const records = await this.env.RECORDS.list(url.searchParams.get("type"), options);
          return text(`read ${records.length}`);
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }

      case "/emit":
        try {
          await this.env.RECORDS.emit(actor, url.searchParams.get("type"), { note: "from the probe" });
          return text("emitted");
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }

      // Never returns: the CPU limit has to stop it.
      // Throws, after an await, with a message the response must not carry.
      case "/throw":
        return this.#throwLater();

      case "/spin":
        for (;;) { /* spin */ }

      // An app's own policy headers, which the runtime's replace.
      case "/own-policy":
        return text("mine", 200, {
          "content-security-policy": "default-src *; script-src 'unsafe-inline'",
          "referrer-policy": "unsafe-url",
          "x-content-type-options": "",
        });
      case "/set-cookie":
        return text("tried to set a cookie", 200, { "set-cookie": "outpost_session=planted; Domain=localhost; Path=/" });

      // The actor token this request came with, handed out so a case can show
      // another app can't sign with it. Only a probe would ever do this.
      case "/actor-token":
        return text(actor ?? "");

      // Lends this request's token while the request is still being
      // answered: it waits at the gate (/gate/open), and meanwhile
      // /lent-token hands the token out. So another app can try a token
      // that is still live, which only the app binding can refuse.
      case "/lend-token": {
        this.lent = actor ?? "";
        await new Promise((resolve) => { this.gate = resolve; });
        this.lent = null;
        return text("returned");
      }
      case "/lent-token":
        return text(this.lent ?? "");

      // Keeps this request's actor token, to try it after the request is
      // answered: from a later request, and from the job (through STATE).
      case "/stash-token":
        this.#ensureLog();
        this.ctx.storage.sql.exec("INSERT OR REPLACE INTO stash (k, token) VALUES ('token', ?)", actor ?? "");
        await this.env.STATE.put("stashed-token", actor ?? "");
        return text("stashed");

      case "/emit-stashed": {
        this.#ensureLog();
        const row = this.ctx.storage.sql.exec("SELECT token FROM stash WHERE k = 'token'").toArray()[0];
        try {
          await this.env.RECORDS.emit(row?.token, "probe-note/v1", { note: "with a saved token" });
          return text("emitted");
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }
      }

      // What the last scheduled run found when it tried to sign.
      case "/last-scheduled":
        return text((await this.env.STATE.get("scheduled-outcome")) ?? "no scheduled run yet");

      // A WebSocket that echoes, so a case can see who may open one.
      case "/ws": {
        if ((h.get("upgrade") ?? "").toLowerCase() !== "websocket") return text("not a WebSocket handshake", 426);
        const [client, server] = Object.values(new WebSocketPair());
        this.ctx.acceptWebSocket(server);
        return new Response(null, { status: 101, webSocket: client });
      }

      // WebSockets beyond the handshake (docs/app-contract.md § WebSockets):
      // a socket accepted with the tags the query names and an attachment
      // naming it; /ws/sockets lists the open ones by their attachments,
      // /ws/send sends to them from a request, /ws/closed says what
      // webSocketClose was given for one.
      case "/ws/room": {
        if ((h.get("upgrade") ?? "").toLowerCase() !== "websocket") return text("not a WebSocket handshake", 426);
        const [client, server] = Object.values(new WebSocketPair());
        this.ctx.acceptWebSocket(server, url.searchParams.getAll("tag"));
        server.serializeAttachment({ name: url.searchParams.get("name"), kept: [1, { n: 2 }] });
        return new Response(null, { status: 101, webSocket: client });
      }
      case "/ws/sockets": {
        const tag = url.searchParams.get("tag");
        const sockets = tag === null ? this.ctx.getWebSockets() : this.ctx.getWebSockets(tag);
        return Response.json({ names: sockets.map((ws) => ws.deserializeAttachment()?.name ?? null).sort() });
      }
      case "/ws/send": {
        const sockets = this.ctx.getWebSockets(url.searchParams.get("tag"));
        for (const ws of sockets) ws.send(`from a request: ${url.searchParams.get("text")}`);
        return Response.json({ sent: sockets.length });
      }
      case "/ws/closed":
        return Response.json(this.ctx.storage.kv.get(`ws-closed/${url.searchParams.get("name")}`) ?? null);

      // waitUntil (§ Storage): the answer goes before the work, which waits
      // at the gate (/gate/open) and then writes; /wait-until/get reads it.
      case "/wait-until": {
        const kv = this.ctx.storage.kv;
        kv.delete("wait-until");
        this.ctx.waitUntil((async () => {
          await new Promise((resolve) => { this.gate = resolve; });
          kv.put("wait-until", url.searchParams.get("v"));
        })());
        return text("answered");
      }
      case "/wait-until/get":
        return Response.json({ v: this.ctx.storage.kv.get("wait-until") ?? null });

      // Keyed records (docs/app-contract.md § Records).
      case "/records/put":
        try {
          const r = await this.env.RECORDS.emit(actor, "probe-note/v1", { note: url.searchParams.get("note") }, { key: url.searchParams.get("key") });
          return Response.json({ key: r.key, replaced: r.replaced });
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }
      // A body as JSON has it: what JSON.stringify makes of it is what is
      // signed and kept.
      case "/records/body": {
        const bodies = {
          list: [1, 2],
          gaps: { a: [1, undefined, 2], n: NaN, u: undefined },
          large: { s: "\u00e9".repeat(140 * 1024) }, // 280 KiB as UTF-8, 140 Ki characters
        };
        try {
          const r = await this.env.RECORDS.emit(actor, "probe-note/v1", bodies[url.searchParams.get("kind")]);
          return Response.json({ body: r.body });
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }
      }
      case "/records/get":
        try {
          const r = await this.env.RECORDS.get(url.searchParams.get("type"), url.searchParams.get("key"));
          return Response.json(r && { key: r.key, body: r.body });
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }
      case "/records/remove":
        try {
          return Response.json({ removed: await this.env.RECORDS.remove(actor, url.searchParams.get("type"), url.searchParams.get("key")) });
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }

      // Storage (docs/app-contract.md § Storage). Each probe uses keys and
      // tables of its own, so it answers the same however often it runs.
      case "/storage/block-concurrency":
        return text(this.firstSaw);

      case "/storage/kv": {
        const kv = this.ctx.storage.kv;
        const keys = ["b", "a", "Z", "a:10", "a:2", "\u00e9", "\uffff", "\u{10000}", ""];
        keys.forEach((k, i) => kv.put(`kv-order/${k}`, i));
        const value = { s: "x", n: 1.5, t: true, z: null, a: [1, { c: 2 }] };
        kv.put("kv-json", value);
        kv.put("kv-gone", 1);
        const listed = (opts) => Array.from(kv.list({ prefix: "kv-order/", ...opts }), ([k]) => k.slice("kv-order/".length));
        return Response.json({
          order: listed({}),
          limit: listed({ limit: 2 }),
          reverse: listed({ reverse: true, limit: 2 }),
          startEnd: Array.from(kv.list({ start: "kv-order/a", end: "kv-order/b" }), ([k]) => k.slice("kv-order/".length)),
          values: Array.from(kv.list({ prefix: "kv-order/", limit: 3 }), ([, v]) => v),
          json: kv.get("kv-json"),
          missing: kv.get("kv-missing") === undefined,
          deleted: kv.delete("kv-gone"),
          deletedAgain: kv.delete("kv-gone"),
        });
      }

      case "/storage/transaction": {
        const sql = this.ctx.storage.sql;
        sql.exec("CREATE TABLE IF NOT EXISTS tx (k INTEGER PRIMARY KEY, v TEXT)");
        sql.exec("INSERT OR REPLACE INTO tx VALUES (1, 'before')");
        const rolledBack = outcome(() => this.ctx.storage.transactionSync(() => {
          sql.exec("UPDATE tx SET v = 'inside' WHERE k = 1");
          throw new Error("rolled back on purpose");
        }));
        const afterRollback = sql.exec("SELECT v FROM tx WHERE k = 1").one().v;
        const returned = this.ctx.storage.transactionSync(() => {
          sql.exec("UPDATE tx SET v = 'committed' WHERE k = 1");
          return "the function's value";
        });
        return Response.json({ rolledBack, afterRollback, returned, afterCommit: sql.exec("SELECT v FROM tx WHERE k = 1").one().v });
      }

      case "/storage/cursor": {
        const sql = this.ctx.storage.sql;
        sql.exec("CREATE TABLE IF NOT EXISTS cur (k INTEGER PRIMARY KEY, v TEXT); DELETE FROM cur");
        sql.exec("INSERT INTO cur VALUES (?, ?), (?, ?)", 1, "x", 2, null);
        const update = sql.exec("UPDATE cur SET v = 'y' WHERE k = ?", 1);
        update.toArray();
        return Response.json({
          toArray: sql.exec("SELECT k, v FROM cur ORDER BY k").toArray(),
          one: sql.exec("SELECT v FROM cur WHERE k = 1").one(),
          oneOfNone: outcome(() => sql.exec("SELECT v FROM cur WHERE k = 3").one()).ok,
          oneOfMany: outcome(() => sql.exec("SELECT v FROM cur").one()).ok,
          raw: [...sql.exec("SELECT k, v FROM cur ORDER BY k").raw()],
          columnNames: sql.exec("SELECT k, v FROM cur").columnNames,
          rowsWritten: update.rowsWritten,
        });
      }

      case "/storage/sql-refused": {
        const sql = this.ctx.storage.sql;
        const tries = {
          begin: "BEGIN TRANSACTION", commit: "COMMIT", rollback: "ROLLBACK", savepoint: "SAVEPOINT s", release: "RELEASE s",
          attach: "ATTACH DATABASE 'other.db' AS other", detach: "DETACH DATABASE other",
          vacuum: "VACUUM", loadExtension: "SELECT load_extension('x')",
          journalMode: "PRAGMA journal_mode = DELETE", userVersion: "PRAGMA user_version = 3",
        };
        sql.exec("CREATE TABLE IF NOT EXISTS ok_table (k INTEGER)");
        const refused = Object.fromEntries(Object.entries(tries).map(([k, q]) => [k, !outcome(() => sql.exec(q).toArray()).ok]));
        return Response.json({ refused, tableInfo: outcome(() => sql.exec("PRAGMA table_info(ok_table)").toArray().length).value });
      }

      // What the contract settles beyond the basics: the cursor of several
      // statements, rowsWritten of a read, list options together, and a
      // transaction inside a transaction.
      case "/storage/details": {
        const sql = this.ctx.storage.sql;
        const kv = this.ctx.storage.kv;
        sql.exec("CREATE TABLE IF NOT EXISTS det (k INTEGER PRIMARY KEY, v TEXT); DELETE FROM det");
        const c = sql.exec("INSERT INTO det VALUES (1, 'a'), (2, 'b'); SELECT k, v FROM det ORDER BY k");
        const lastStatement = { rows: c.toArray(), rowsWritten: c.rowsWritten };
        const read = sql.exec("SELECT * FROM det");
        read.toArray();
        const returning = sql.exec("UPDATE det SET v = 'z' RETURNING k");
        returning.toArray();
        ["p/a", "p/b", "p/c", "q/a"].forEach((k) => kv.put(`det/${k}`, 1));
        const keys = (opts) => Array.from(kv.list(opts), ([k]) => k.slice("det/".length));
        const nested = this.ctx.storage.transactionSync(() => {
          sql.exec("UPDATE det SET v = 'outer' WHERE k = 1");
          try {
            this.ctx.storage.transactionSync(() => {
              sql.exec("UPDATE det SET v = 'inner' WHERE k = 1");
              throw new Error("inner fails");
            });
          } catch (e) {
            return `inner threw: ${e.message}`;
          }
          return "inner didn't throw";
        });
        return Response.json({
          lastStatement,
          readWritten: read.rowsWritten,
          returningWritten: returning.rowsWritten,
          prefixStart: keys({ prefix: "det/p/", start: "det/p/b" }),
          prefixEndReverse: keys({ prefix: "det/p/", end: "det/p/c", reverse: true }),
          nested,
          afterNested: sql.exec("SELECT v FROM det WHERE k = 1").one().v,
        });
      }

      // A cursor is an iterator of row objects, and says at least how many
      // rows it read; the database says its size in bytes.
      case "/storage/cursor-iterate": {
        const sql = this.ctx.storage.sql;
        sql.exec("CREATE TABLE IF NOT EXISTS it (k INTEGER PRIMARY KEY, v TEXT); DELETE FROM it");
        sql.exec("INSERT INTO it VALUES (1, 'a'), (2, 'b'), (3, 'c')");
        const forOf = [];
        for (const row of sql.exec("SELECT k, v FROM it ORDER BY k")) forOf.push(row);
        const c = sql.exec("SELECT k FROM it ORDER BY k");
        const first = c.next();
        const second = c.next();
        const third = c.next();
        const end = c.next();
        const read = sql.exec("SELECT k FROM it WHERE k >= 2");
        const rows = read.toArray().length;
        return Response.json({
          forOf,
          next: [first, second, third].map((r) => ({ done: r.done, value: r.value })),
          end: end.done,
          rowsRead: read.rowsRead >= rows && rows === 2,
        });
      }
      case "/storage/database-size": {
        const sql = this.ctx.storage.sql;
        sql.exec("CREATE TABLE IF NOT EXISTS size (k INTEGER PRIMARY KEY, v TEXT)");
        const before = sql.databaseSize;
        sql.exec("INSERT INTO size (v) VALUES (?)", "x".repeat(64 * 1024));
        const after = sql.databaseSize;
        return Response.json({ bytes: Number.isInteger(before) && before > 0, grew: after > before });
      }
      // Alarms: setAlarm throws (use a schedule); there is never one set.
      case "/storage/alarms": {
        const storage = this.ctx.storage;
        const set = await Promise.resolve().then(() => storage.setAlarm(Date.now() + 60_000)).then(() => "set", (e) => `refused: ${e?.message ?? e}`);
        const got = await Promise.resolve().then(() => storage.getAlarm()).then((v) => v, (e) => `refused: ${e?.message ?? e}`);
        return Response.json({ setRefused: set.startsWith("refused"), getAlarm: got === undefined ? "<undefined>" : got });
      }

      // Interleaving (docs/app-contract.md § An app). /gate/wait awaits a
      // promise only /gate/open settles: it answers only if another request
      // ran while it waited.
      case "/gate/wait": {
        const opened = await new Promise((resolve) => { this.gate = resolve; });
        return Response.json({ openedBy: opened });
      }
      case "/gate/open": {
        const waiting = typeof this.gate === "function";
        this.gate?.("another request");
        this.gate = null;
        return Response.json({ waiting });
      }

      // Two writes with a stretch of the app's own code between them and no
      // await: no other request runs in between, so a reader sees both or
      // neither. With ?forever the code never ends, and the CPU limit stops
      // it between the writes; with ?tx the writes are in transactionSync.
      case "/together/write": {
        // ?gated: first wait at the gate (/gate/open), so a case knows the
        // writes start as soon as that request is answered.
        if (url.searchParams.has("gated")) await new Promise((resolve) => { this.gate = resolve; });
        const kv = this.ctx.storage.kv;
        const write = () => {
          const n = (kv.get("together/first") ?? 0) + 1;
          kv.put("together/first", n);
          // A clock doesn't move while the app's code runs, so count instead.
          let spun = 0;
          const spins = Number(url.searchParams.get("spins") ?? 0);
          for (let i = 0; i < spins; i++) spun += i % 7;
          if (url.searchParams.has("forever")) for (;;) { /* stopped at the CPU limit */ }
          kv.put("together/second", n);
          return { wrote: n, spun };
        };
        return Response.json(url.searchParams.has("tx") ? this.ctx.storage.transactionSync(write) : write());
      }
      // Durable writes (durability/1): ?v= into key-value and SQL storage,
      // answered once written; /durable/get reads both back.
      case "/durable/put": {
        const v = url.searchParams.get("v");
        const sql = this.ctx.storage.sql;
        sql.exec("CREATE TABLE IF NOT EXISTS durable (k INTEGER PRIMARY KEY, v TEXT)");
        sql.exec("INSERT OR REPLACE INTO durable VALUES (1, ?)", v);
        this.ctx.storage.kv.put("durable", v);
        return Response.json({ wrote: v });
      }
      case "/durable/get": {
        const sql = this.ctx.storage.sql;
        sql.exec("CREATE TABLE IF NOT EXISTS durable (k INTEGER PRIMARY KEY, v TEXT)");
        return Response.json({ kv: this.ctx.storage.kv.get("durable") ?? null, sql: sql.exec("SELECT v FROM durable WHERE k = 1").toArray()[0]?.v ?? null });
      }

      case "/together/read": {
        const kv = this.ctx.storage.kv;
        const first = kv.get("together/first") ?? 0;
        const second = kv.get("together/second") ?? 0;
        return Response.json({ same: first === second, wrote: first > 0, first, second });
      }

      // Waiting isn't CPU: a request that waits longer than its CPU limit,
      // running almost none of its own code, is answered.
      case "/wait": {
        const ms = Number(url.searchParams.get("ms") ?? 0);
        await new Promise((r) => setTimeout(r, ms));
        return Response.json({ waited: ms });
      }

      // A page with a form that posts to /echo, for a real browser to submit.
      case "/form":
        return text('<!doctype html><title>Form</title><form method="post" action="/echo"><button type="submit">Send</button></form>', 200, { "content-type": "text/html; charset=utf-8" });

      // A page, so the policies on it can be read.
      case "/":
        return text("<!doctype html><title>Probe</title><p>probe</p><script>document.title = 'inline script ran';</script>", 200, { "content-type": "text/html; charset=utf-8" });
    }
    return text(`nothing at ${request.method} ${url.pathname}`, 404);
  }

  async #throwLater() {
    await null;
    throw new Error("probe-private-detail");
  }

  // A text message is echoed, but for the commands: "/who" answers with the
  // socket's attachment and tags, "/broadcast <text>" sends to every socket
  // with this one's first tag, "/close" closes it with a code and reason.
  // A binary message is answered with what arrived, then its bytes
  // reversed, as binary.
  webSocketMessage(ws, message) {
    if (typeof message !== "string") {
      const bytes = new Uint8Array(message);
      ws.send(JSON.stringify({ arrayBuffer: message instanceof ArrayBuffer, length: bytes.length }));
      ws.send(bytes.slice().reverse());
      return;
    }
    const name = ws.deserializeAttachment()?.name;
    if (message === "/who") {
      ws.send(JSON.stringify({ attachment: ws.deserializeAttachment(), tags: this.ctx.getTags(ws) }));
    } else if (message.startsWith("/broadcast ")) {
      for (const other of this.ctx.getWebSockets(this.ctx.getTags(ws)[0])) other.send(`${name}: ${message.slice("/broadcast ".length)}`);
    } else if (message === "/close") {
      ws.close(4001, "closed by the app");
    } else {
      ws.send(message);
    }
  }

  // What closed a socket, kept for /ws/closed. The close is answered, as a
  // runtime that doesn't answer it itself needs.
  webSocketClose(ws, code, reason) {
    const name = ws.deserializeAttachment()?.name;
    if (name) this.ctx.storage.kv.put(`ws-closed/${name}`, { code, reason });
    try { ws.close(code, reason); } catch { /* already closed */ }
  }

  #ensureLog() {
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS stash (k TEXT PRIMARY KEY, token TEXT NOT NULL)");
  }
}

// The scheduled run, a job. It has no person behind it, so it must not be
// able to sign: not without a token, and not with one an earlier request left
// behind.
export default {
  async scheduled(info, env) {
    const attempt = async (token) => {
      try {
        await env.RECORDS.emit(token, "probe-note/v1", { note: "from a scheduled run" });
        return "emitted";
      } catch (e) {
        return `refused: ${e.message}`;
      }
    };
    const saved = await env.STATE.get("stashed-token");
    const outcome = `without a token: ${await attempt(undefined)}; with a saved token: ${saved ? await attempt(saved) : "none saved"}`;
    await env.STATE.put("scheduled-outcome", outcome);
  },
};
