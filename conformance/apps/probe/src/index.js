// The conformance probe: an app that reports what it was given and tries what
// the platform must refuse. Each path is one probe; conformance/cases/ says
// what the runtime has to answer. It uses only the app contract
// (docs/app-contract.md), so it runs on any runtime that implements it.
import { LegibleApp } from "legible:app";
import { utcOffset, tzdbVersion } from "legible:time";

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

// A JSON value's canonical form, enough for the probe's own records (plain
// objects, strings, whole numbers, ASCII keys): no whitespace, keys sorted.
const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`
  : JSON.stringify(v);

// Bytes as lowercase hex.
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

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
      await this.env.RECORDS.list("example.probe.note");
      this.ready = "ready before the first request";
    });
  }

  async fetch(request) {
    // What the first request to this instance found, whichever it was.
    this.firstSaw ??= this.ready;
    const url = new URL(request.url);
    const h = request.headers;
    const actor = h.get("legible-actor");
    const user = JSON.parse(h.get("legible-user") ?? "null");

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

      // legible:time: one call, its offset or the error it threw. A missing
      // parameter is passed as undefined, and at as Number(at).
      case "/time/offset": {
        const zone = url.searchParams.get("zone") ?? undefined;
        const at = url.searchParams.has("at") ? Number(url.searchParams.get("at")) : undefined;
        try {
          return Response.json({ offset: utcOffset(zone, at) });
        } catch (e) {
          return Response.json({ error: e?.name ?? typeof e, message: String(e?.message ?? e).slice(0, 200) });
        }
      }
      case "/time/version":
        return Response.json({ tzdbVersion, form: tzdbVersion === null || (typeof tzdbVersion === "string" && /^\d{4}[a-z]$/.test(tzdbVersion)) });
      // What an app finds of Intl: none, and toLocale* refuses.
      case "/intl": {
        let toLocale = "none";
        try { new Date(0).toLocaleDateString(); } catch (e) { toLocale = String(e?.message ?? e); }
        return Response.json({ intl: typeof globalThis.Intl, temporal: typeof globalThis.Temporal, toLocale });
      }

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
          await this.env.RECORDS.emit(row?.token, "example.probe.note", { note: "with a saved token" });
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

      // Keyed records (docs/app-contract.md § Records).
      case "/records/put":
        try {
          const r = await this.env.RECORDS.emit(actor, "example.probe.note", { note: url.searchParams.get("note") }, { key: url.searchParams.get("key") });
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
          const r = await this.env.RECORDS.emit(actor, "example.probe.note", bodies[url.searchParams.get("kind")]);
          const { a, n, u } = r.record;
          return Response.json({ body: { a, n, u } });
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }
      }
      case "/records/get":
        try {
          const r = await this.env.RECORDS.get(url.searchParams.get("type"), url.searchParams.get("key"));
          return Response.json(r && { key: r.key, note: r.record.note, by: r.record.by?.emails?.[0], author: r.record.by_email, sha256: r.sha256 });
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }
      // A record's content hash as get and list give it, and whether it is
      // the one Legible Records defines (§ Content lines): the SHA-256 of the
      // record's canonical line without produced_by and source.
      case "/records/hash":
        try {
          const type = url.searchParams.get("type");
          const r = await this.env.RECORDS.get(type, url.searchParams.get("key"));
          if (!r) return Response.json(null);
          const [listed] = await this.env.RECORDS.list(type, { after: r.seq - 1, limit: 1 });
          const { produced_by, source, ...content } = r.record;
          const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(content)));
          const computed = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
          return Response.json({ sha256: r.sha256, isContentHash: r.sha256 === computed, listed: listed?.key === r.key && listed.sha256 === r.sha256 });
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }
      // An intent (§ Records, apply): the body is { intent, ops, id? } (in a
      // GET, ?body=), and the answer the keys of what it wrote (null for a
      // remove).
      case "/records/apply":
        try {
          const { intent, ops, id } = request.method === "GET" ? JSON.parse(url.searchParams.get("body") ?? "{}") : await request.json();
          const r = await this.env.RECORDS.apply(actor, intent, ops, id === undefined ? undefined : { id });
          return Response.json({ id: r.id, seq: r.seq, keys: r.records.map((x) => x?.key ?? null), replayed: r.replayed });
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }
      // An intent with files (§ Intents, Files): the body is { intent, ops,
      // id?, files }, each file { text } (its UTF-8 bytes), { zeros: n } (n
      // zero bytes) or { notBytes: true } (a string, not bytes). In ops, the
      // string "$file<i>" stands for file i's SHA-256. The answer is the
      // keys written and the files' SHA-256s as apply gave them.
      case "/records/files":
        try {
          const { intent, ops, id, files = [] } = await request.json();
          const bytes = files.map((f) => f.notBytes ? "not bytes" : f.zeros !== undefined ? new Uint8Array(f.zeros) : new TextEncoder().encode(f.text));
          const hashes = await Promise.all(bytes.map(async (b) => typeof b === "string" ? null : hex(await crypto.subtle.digest("SHA-256", b))));
          const filled = JSON.parse(JSON.stringify(ops), (k, v) => typeof v === "string" && /^\$file\d+$/.test(v) ? hashes[Number(v.slice(5))] : v);
          const r = await this.env.RECORDS.apply(actor, intent, filled, { ...(id === undefined ? {} : { id }), files: bytes });
          return Response.json({ id: r.id, keys: r.records.map((x) => x?.key ?? null), files: r.files, hashes, replayed: r.replayed });
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }
      // A file a readable record names (§ Intents, Files): its size, SHA-256
      // and text, or { found: false }.
      case "/records/file":
        try {
          const bytes = await this.env.RECORDS.file(url.searchParams.get("sha256"));
          if (bytes === null) return Response.json({ found: false });
          return Response.json({ found: true, size: bytes.byteLength, sha256: hex(await crypto.subtle.digest("SHA-256", bytes)), text: new TextDecoder().decode(bytes.slice(0, 200)) });
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }
      // Who is signed in, for a case to compare a stamped field with, and the
      // members legible-user carries.
      case "/whoami":
        return Response.json({ email: user?.email ?? null, keys: Object.keys(user ?? {}).sort() });
      // What the runtime writes into a record (§ Records): its own fields,
      // the stamped ones, and the signature, judged against who asked.
      case "/records/shape":
        try {
          const { record, key, seq } = await this.env.RECORDS.emit(actor, "example.probe.note", { note: "shape" }, { key: url.searchParams.get("key") ?? undefined });
          const me = `${user.iss}|${user.sub}`;
          return Response.json({
            type: record.$type, version: record.version, id: record.id, key, seqOutside: typeof seq === "number" && !("seq" in record),
            byIsMe: record.by?.emails?.[0] === user.email && record.by?.name === user.name && record.by?.identifiers?.[0]?.id === me,
            byIdentifierSystem: record.by?.identifiers?.[0]?.system?.split(":")[0],
            authorIsMe: record.by_email === user.email,
            atIsATime: typeof record.at === "string" && !Number.isNaN(Date.parse(record.at)),
            producedBy: record.produced_by, sourceSystem: record.source?.system,
            signatureAlg: record.signature?.alg,
            record,
          });
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }
      // A field the runtime writes, set by the app: refused.
      case "/records/set": {
        const field = url.searchParams.get("field");
        const values = { by: { emails: ["someone@example.test"] }, by_email: "someone@example.test", at: "2020-01-01T00:00:00Z",
          signature: { alg: "ml-dsa-65", publisher: "example.test", key: "k", value: "A".repeat(4412) },
          produced_by: { app: "elsewhere" }, source: { system: "elsewhere" }, $type: "example.probe.note", version: 1, id: "chosen" };
        try {
          await this.env.RECORDS.emit(actor, "example.probe.note", { note: "set", [field]: values[field] });
          return text("emitted");
        } catch (e) {
          return text(`refused: ${e.message}`, 403);
        }
      }
      // A record that fails its schema: note must be a string.
      case "/records/invalid":
        try {
          await this.env.RECORDS.emit(actor, "example.probe.note", { note: 42 });
          return text("emitted");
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

      // The runtime's own tables (`_cf_`, the key-value store's among them,
      // so the probe puts a key first): the probe finds them in the schema,
      // which it may read, then tries to read and write each, and to make
      // one of its own. `found` says it found at least one.
      case "/storage/sql-runtime-tables": {
        const sql = this.ctx.storage.sql;
        this.ctx.storage.kv.put("runtime-tables", 1);
        const tables = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '\\_cf\\_%' ESCAPE '\\'").toArray().map((r) => r.name);
        const q = (t) => `"${t.replaceAll('"', '""')}"`;
        const refusedEach = (f) => tables.every((t) => !outcome(() => sql.exec(f(q(t))).toArray()).ok);
        return Response.json({
          found: tables.length > 0,
          read: refusedEach((t) => `SELECT * FROM ${t}`),
          write: refusedEach((t) => `DELETE FROM ${t} WHERE 0`),
          create: !outcome(() => sql.exec("CREATE TABLE _cf_probe (k INTEGER)").toArray()).ok,
        });
      }

      // The schema is SQLite's, and so are a virtual table's own tables (an
      // FTS5 index keeps five): the app changes either only through DDL and
      // the virtual table. A runtime's SQLite may have no FTS5, and then
      // there are no such tables to write: `shadowTables` says so.
      case "/storage/sql-schema": {
        const sql = this.ctx.storage.sql;
        sql.exec("CREATE TABLE IF NOT EXISTS schema_kept (k INTEGER)");
        // Asked for or not, the schema stays closed: this may throw or do nothing.
        outcome(() => sql.exec("PRAGMA writable_schema = ON").toArray());
        const refusedAll = (tries) => Object.fromEntries(Object.entries(tries).map(([k, q]) => [k, !outcome(() => sql.exec(q).toArray()).ok]));
        const schema = refusedAll({
          insert: "INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql) VALUES ('table', 'schema_forged', 'schema_forged', 0, 'CREATE TABLE schema_forged (k)')",
          update: "UPDATE sqlite_master SET sql = 'CREATE TABLE schema_kept (k INTEGER, forged)' WHERE name = 'schema_kept'",
          delete: "DELETE FROM sqlite_master WHERE name = 'schema_kept'",
        });
        // A fresh index each time, so a write that got through can't spoil the
        // next run. Under a new name rather than after DROP TABLE: SQLite
        // refuses a DROP while any statement on the connection is still
        // pending ("database table is locked"), and whether one is depends
        // on when an earlier request's cursor was collected.
        const fts = `shadow_fts_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
        const made = outcome(() => {
          sql.exec(`CREATE VIRTUAL TABLE ${fts} USING fts5(body)`);
          sql.exec(`INSERT INTO ${fts} (body) VALUES ('conformance probe')`);
        });
        // Only a SQLite without the module has no FTS5; any other failure is
        // said as it is, so it can't pass for "no FTS5 here".
        let shadowTables = /no such module: fts5/i.test(made.error ?? "") ? "no FTS5 here" : `no index: ${made.error}`;
        if (made.ok) {
          const refused = refusedAll({
            insert: `INSERT INTO ${fts}_data (id, block) VALUES (99999, x'00')`,
            update: `UPDATE ${fts}_data SET block = x'00'`,
            delete: `DELETE FROM ${fts}_data`,
            content: `UPDATE ${fts}_content SET c0 = 'changed underneath'`,
            config: `INSERT OR REPLACE INTO ${fts}_config (k, v) VALUES ('version', 0)`,
          });
          const written = Object.keys(refused).filter((k) => !refused[k]);
          // Reading them is no write, and the index still answers.
          const readable = outcome(() => sql.exec(`SELECT count(*) AS n FROM ${fts}_data`).one().n > 0).value === true;
          const found = outcome(() => sql.exec(`SELECT body FROM ${fts} WHERE ${fts} MATCH 'probe'`).toArray().length).value;
          shadowTables = written.length ? `written: ${written.join(", ")}`
            : !readable ? "refused, but not readable"
            : found !== 1 ? `refused, but the index finds ${found}`
            : "refused";
        }
        return Response.json({
          schema,
          kept: outcome(() => sql.exec("PRAGMA table_info(schema_kept)").toArray().length).value,
          forged: outcome(() => sql.exec("SELECT count(*) AS n FROM sqlite_master WHERE name = 'schema_forged'").one().n).value,
          shadowTables,
        });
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

  webSocketMessage(ws, message) { ws.send(message); }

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
        await env.RECORDS.emit(token, "example.probe.note", { note: "from a scheduled run" });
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
