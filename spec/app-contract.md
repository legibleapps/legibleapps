# The app contract

**Version 2, a draft.** Legible Apps: what an app may rely on, and what a
runtime guarantees whatever an app does. Published as a draft, below the
first stable release, until the places it leaves unsettled are worked
through. It describes what the code on `main` does;
a change to either changes this page in the same pull request.

A **host** is what runs apps and keeps an identity: a hostname, a key set,
its signers and its records. A **runtime** is the software a host runs,
which the conformance cases test. A **node** is the machine a host runs on,
which can be lost and replaced while the host survives it.

Each guarantee names the [conformance](../conformance/README.md) cases that
check it, and each runtime runs them.
`test/contract.test.mjs` fails if a case named here doesn't exist, or a case
isn't named here.

What a runtime may promise beyond this page, to the people who run a
host rather than to its apps, is in [runtime profiles](runtime-profiles.md).

Nothing outside this page and the ones it links to overrides it: an
implementation's own guides for writing an app explain it, never change it.

## An app

An app is a bundle: one ES module, its manifest, and optionally static files.

- **The module exports `App`**, a class that extends `LegibleApp`, imported
  from the module `legible:app` (`import { LegibleApp } from "legible:app"`).
  A bundle imports two modules it doesn't contain: `legible:app` and
  `legible:time` (§ Time). `LegibleApp` is a
  Durable Object as Workers defines one: an instance has `this.ctx` and
  `this.env`. The runtime creates one instance per app, and calls its
  `fetch(request)` for each request to the app that isn't for one of its
  files. A runtime built on Workers maps `legible:app` itself; celld's does
  so when it loads an app, to Workers' `DurableObject`.
- **The runtime is the Workers runtime API** at the manifest's
  `compatibilityDate`, with no network (§ Guarantees). *Not yet enforced:*
  which other Workers APIs an app may use; today, what celld provides.
- **`this.ctx.storage`** is the app's own storage (§ Storage). It survives
  new versions of the app and nothing else can read it.
- **WebSockets** through the Durable Object API: `new WebSocketPair()`,
  whose two ends are its values in order (client, then server);
  `this.ctx.acceptWebSocket(server)`; and an answer of
  `new Response(null, { status: 101, webSocket: client })`. Then
  `webSocketMessage(ws, message)` is called for each message. A handshake is
  checked like a write: it reaches the app only from the app's own pages. A
  message on a socket can't sign: signing needs a request (§ Records).
- **Requests can interleave at an `await`.** As in a Durable Object, while
  one request awaits something (`RECORDS`, `EGRESS`, `STREAMS`, `TYPST`, a
  timer, a request body), another request to the same app may run. SQL is
  synchronous, so code with no `await` in it runs alone: no other request
  runs between two writes with no `await` between them. Each write is
  committed as it is made, though, so writes that must land together, or
  not at all, go in `transactionSync` (§ Storage).
- **The CPU limit** (`limits.cpuMs`) counts time spent running the app's
  code, from the request's start to its answer, not time spent waiting. A
  request that reaches it gets a `500` from the runtime, saying so. Other
  requests to the app still under way may end with it, with a `500` too. The
  app then gets a new instance before its next request: what it held in memory
  is gone, a `transactionSync` under way is rolled back, and writes it made
  outside one are kept. A job stopped at `limits.scheduledCpuMs` fails its
  run and leaves the app's instance alone. A crash of the runtime is not a
  stop: on a runtime that claims
  [`durability/1`](runtime-profiles.md#durability1), writes with no `await`
  between them survive one together or not at all, but a stop at the CPU
  limit keeps the ones made, so only `transactionSync` makes writes land
  together in both.
- **A request's body** reaches the app as the browser sent it, whatever its
  type (a multipart form, binary), with its `Content-Type`. The contract sets
  no limit on its size: an app can't rely on one, and a runtime may refuse a
  body far larger than the app's memory, with `413`.
- **`this.env`** holds `RECORDS` (§ Records), `STATE` (§ State) and `APP`,
  `{ id, version }`; `EGRESS` only if the manifest declares `egress`
  (§ Calling out), `STREAMS` only if it declares `streams` (§ Streams),
  `TYPST` only if it declares `typst` (§ Rendering), `NATIVE_APPS` only if it
  declares `nativeApps` (§ Native apps), and `SCHEDULE` only if it has a
  `schedule` (§ Schedules). Nothing else.
- **A scheduled run is a job:** the module's default export, an object with
  `scheduled({ scheduledAt, lastSuccessAt }, env)`, called on the manifest's
  `schedule` apart from `App` (§ Schedules). `App` has no `scheduled()`: a
  deploy refuses a module whose `App` has one (`a scheduled run is the
  module's default export's scheduled(), not App.scheduled()`), and a
  manifest with a `schedule` whose module has no job (`a schedule needs a
  default export with scheduled()`). To see which it has, a deploy loads the
  module apart, with nothing in its `env`: its top-level code runs then, and
  should do nothing but define.

## A request

An app is at the root of its own hostname, `<id>.<host's hostname>`. The
runtime answers four kinds of path there itself: `/_legible/session`, which
finishes signing a person in; `/auth/logout`, a `GET` that ends the person's
session at this app and sends them to the host's own sign-out (below); for an app that declares `nativeApps`, the
paths under `/_legible/native/` that enroll native apps (§ Native apps);
and `/favicon.ico`, which for a person's `GET` or `HEAD` answers with the
app's own `favicon.ico` from its files if it has one, else its `icon` (a
file with its type, an emoji as an SVG holding it), else an image of the
host's choosing. A request to `/favicon.ico` that a native app signs goes to
the app, as any signed request does (§ Native apps).
Everything else is the app's. Every request that reaches it is from a
person signed in at that app, at the app's audience tier or above, or from
a native app enrolled with it (§ Native apps).

**Hostnames.** `<label>.<host's hostname>` is the app with that id, compared
as URLs compare hosts (without case); a label that is no installed app's
gets `404`, before any sign-in. Any other hostname is the runtime's, not an app's, and the
contract doesn't say what it serves there.

**Signing in** at an app is the runtime's own exchange: its redirects,
grant, cookies and their lifetimes are not part of the contract, which
fixes only what comes of it (§ Guarantees: sign-in, a session per app). In
the reference runtime, the grant an app's hostname exchanges for a
session lasts a minute, and a session at an app lasts at most twelve hours,
and never longer than the person's session at the host. `/auth/logout`
answers with a redirect to the host's own sign-out.

**Signing out** at the host ends every session the person had: at the
host and at every app, in whichever browser holds it. A session made before
the sign-out opens nothing after it: at an app it is nobody's (a `GET` or
`HEAD` is sent to sign in, anything else gets `401`), and the host gives no
app a session for it. Nobody else's session is touched, and the person signs
in again as anyone does, with new sessions. How the host asks (its page, and
that a link on another site can't sign anyone out) is the runtime's own.

**Who reaches an app,** checked in this order, for a request that carries
no `Signature-Input` or `Signature` header. One that carries either is a
native app's, and is checked as § Native apps says, never as a person's:

1. **A request other than `GET` or `HEAD`, or a WebSocket handshake, whose
   `Origin` is another origin (`null` included):** `403`. With no `Origin`
   header it goes on:
   every browser sends one on these requests, so a request without one is a
   script or a tool, which could send any `Origin` it liked.
2. **Nobody signed in at the app:** a `GET` or `HEAD` is redirected (`302`)
   to sign in at the host's origin (where on it is the runtime's own);
   any other request gets `401`. A WebSocket handshake is a `GET`: `302`.
3. **A person below the app's audience tier:** `403`.

Its headers:

| Header | Holds |
|---|---|
| `legible-user` | JSON: `sub`, `iss`, `name`, `email`, `tier` (`staff` or `signer`) of the person. `iss` names who vouches for the person: the host itself when it keeps its own list of people (one name for everyone, however they sign in: a passkey, an identity provider), or else the identity provider that signed them in. `iss` and `sub` together name one person; a runtime run for development, which signs nobody in for real, gives `dev`, and `<sub>@example.test` for `email` |
| `legible-actor` | A token to sign records as that person, for this app, **only while this request is being answered**: once the app has answered, it signs nothing (and in any case not after five minutes). **Only on a request other than `GET` or `HEAD`** |
| `legible-app` | The app's id |
| `legible-base` | `""`: the app is at its hostname's root |

A native app's request has `legible-native-app` in place of `legible-user`,
and never `legible-actor` (§ Native apps).

Every other header the browser sent is passed on, except `Cookie`,
`Authorization`, `Signature`, `Signature-Input` and any `legible-*` header. A request other than `GET` or
`HEAD` carries its body.

**Every response on an app's hostname** carries the app's
`Content-Security-Policy` (§ Guarantees), `Referrer-Policy: same-origin` and
`X-Content-Type-Options: nosniff`: the runtime's own (a redirect to sign in,
a refusal, a request stopped at its CPU limit) as well as the app's. An
app's own values for these three headers are replaced. A `101` answer to a
WebSocket handshake carries none.

## Storage

An app's storage is one SQLite database, reached two ways. Nothing else can
read it, and it survives new versions of the app.

**SQL: `this.ctx.storage.sql.exec(query, ...bindings)`** runs one or more
statements and returns a cursor. Bindings are strings, numbers or `null`.
The cursor gives:

- `.toArray()`: every row, each an object keyed by column name;
- `.one()`: the only row, throwing if there are none or several;
- `.raw()`: an iterator of rows as arrays, in column order;
- `.columnNames`, and `.rowsWritten`: rows written by every statement the
  call ran (`0` for a read; a write with `RETURNING` counts its rows).

Given several statements, `exec` runs them in order and returns the last
one's cursor. Bindings are for a call with one statement: with several, a
runtime may refuse them (celld does).

**Refused SQL.** A statement that would step outside the app's own database
or around the runtime's handling of it throws:

- transaction control (`BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`,
  `RELEASE`): use `transactionSync`;
- `ATTACH` and `DETACH`;
- `VACUUM`;
- `load_extension`;
- a `PRAGMA` that changes a setting of the database (such as
  `journal_mode` or `user_version`). Reading the schema (`table_list`,
  `table_info`) is allowed, as is `foreign_keys`;
- a write to the schema table (`sqlite_master`, under any of its names),
  whether or not the app asked for `writable_schema`: an app changes its
  schema with `CREATE`, `ALTER` and `DROP`;
- a write to a table SQLite keeps for a virtual table (an FTS5 index's
  `<name>_data`, `_idx`, `_content`, `_docsize` and `_config`): an app
  changes an index only through the virtual table itself. Reading them is
  allowed. (Whether a runtime's SQLite has FTS5 at all is its own.)

Tables whose names start with `_cf_` are the runtime's (the key-value store
lives in one). An app neither reads nor writes them.

**`this.ctx.storage.transactionSync(fn)`** runs `fn` in a transaction: if
`fn` throws, nothing it wrote is kept and the error is rethrown; otherwise
its writes are committed and its return value is returned. If the CPU limit
stops the app inside `fn`, nothing it wrote is kept either. Inside another
`transactionSync` it is a savepoint: if the inner `fn` throws, only what it
wrote is undone.

**Key-value: `this.ctx.storage.kv`**, synchronous, in the same database:

- `get(key)`: the value, or `undefined`;
- `put(key, value)`;
- `delete(key)`: `true` if the key existed;
- `list({ prefix, start, end, limit, reverse })`: an iterable of
  `[key, value]`, in ascending order of the keys' UTF-8 bytes (descending
  with `reverse`), from `start` (inclusive) to `end` (exclusive). Given
  together, every option applies: keys with the prefix, in the range, then
  the first `limit` in that order.

Keys are strings. A value that is JSON (an object, array, string, number,
boolean or `null`, nested) comes back equal to what was put. Anything else is
the runtime's own: celld keeps what structured clone can copy, and another
runtime may refuse it, so an app that must run anywhere stores JSON.

**`this.ctx.blockConcurrencyWhile(fn)`**, called in the constructor: no
request reaches the app until the promise `fn` returns
settles, however long that takes. What happens if it rejects is the
runtime's own: an app that must run anywhere catches inside `fn`.

**Writes are committed as they are made;** no other request runs between
two with no `await` between them (§ An app).

**Not available:** an app can't set alarms (`setAlarm` throws;
use `schedule`), and the promise-based storage API (`storage.get`, `put`,
`list` and the rest), point-in-time recovery and `deleteAll` are not part of
the contract.

## Records

`this.env.RECORDS`:

Records are the app's published state, not its history: what is true now,
which the host's feed carries. Each is a
[Legible Record](https://github.com/legiblerecords/spec/blob/main/spec/records.md)
of a type the manifest declares (§ The manifest), checked against its
schema before it is kept. Each has a **key**, its `id`, and there is at most
one record per type (whatever its version) and key.

**Schemas.** A type's schema comes from where a stream's does (§ Streams):
for a `tech.monorail.*` type, the runtime's own copy; for any other, the
app's `schemas/<type>/v<version>.json`, named in the manifest. A deploy
refuses a type it has no schema for (`no schema for <type>/v<version>`).

**What the app writes and what the runtime writes.** An app gives a type's
own fields. The runtime writes the rest, and refuses an app's value for any
of it (`<field> is set by the host`):

- `$type` and `version`, from the manifest, and `id`, the key;
- `produced_by`: `{ app: "<app id>", build: "<app version>" }`;
- `source`: `{ system: "legible-app", refs: ["<host id>"], as_of: "<when it was kept>" }`;
- every **stamped field** of the type (`x-stamp` in its schema:
  [Legible Records § Stamped fields](https://github.com/legiblerecords/spec/blob/main/spec/records.md#stamped-fields)).
  `actor` and `author` are the person whose actor token emits it: a
  `personMatch` field gets `{ emails: [<email>], name: <name>, identifiers:
  [{ system: "legible-app:<host's hostname>", id: "<iss>|<sub>" }] }`, an
  `email` field the email. `author` keeps the value of the record it
  replaces. `at` is the time the record is kept. A deploy refuses a type
  with a stamped field the runtime can't fill (`<type>: can't stamp <field>`),
  such as a `ref(person)`;
- `signature`, for a type whose schema has a `signature` field with `alg`,
  `publisher`, `key` and `value` (§ A record's signature).

`emit` and its siblings:

- **`emit(actorToken, type, fields, { key })`** keeps a record of `type` (an
  identifier: the version is the manifest's) as the person whose request the
  token came with. `type` must be under the manifest's `records.emit`, and
  the person's tier at least that entry's `tier`. `fields` is an object of at
  most 256 KiB (262,144 bytes) of JSON, counted as UTF-8, taken as
  `JSON.stringify` has it: `undefined` in a list, and `NaN`, become `null`,
  and a field that is `undefined` is left out. A value `JSON.stringify` can't
  write (a `BigInt`) is refused. The record, the app's fields with the
  runtime's, must pass the type's schema. With `key`, it replaces the record
  of the same type (any version) with that key, if there is one; without, it
  gets a new random key, so it is a new record. A key is lowercase letters,
  digits and single hyphens, at most 128 characters: never two hyphens
  together, nor one first or last. Returns `{ record, key, seq, replaced }`.
- **`remove(actorToken, type, key)`** deletes the record of that type (any
  version) and key, with the same token, grant and tier emitting it needs.
  Returns whether there was one.
- **`apply(actorToken, intent, ops, { id, group, files })`** writes several records, and
  removes records, all or none, as one intent the manifest declares, with
  the files its records name (§ Intents, below).
- **`file(sha256)`** returns the bytes of a file a record the app may read
  names, or `null` (§ Intents, Files).
- **`get(type, key)`** returns `{ record, key, seq, sha256 }` for the record
  of that type and key, at the version `records.read` names, or `null`.
  `type` must be under `records.read`. `sha256` is the record's **content
  hash**: the SHA-256, in lowercase hex, of its content line
  ([Legible Records § Content lines](https://github.com/legiblerecords/spec/blob/main/spec/records.md#content-lines):
  its canonical line without `produced_by`, `source` and the final
  newline). An `apply` guards a write on it.
- **`list(type, { after, limit, actorSub })`** returns `{ record, key, seq, sha256 }`
  items of a type under `records.read`, at the version it names, in the
  order they were last written: those after `seq` `after`, at most `limit`
  (500 by default, 1,000 at most), and only those last written by the
  person with that `sub` with `actorSub`. `after` is a whole number from 0,
  `limit` one from 1 (over 1,000 is taken as 1,000), and `actorSub` a
  string; anything else is refused. `seq` grows with every write, across all
  types, so it orders records of different types too. Records of a type are
  every record of it, from any app. A replaced record comes back with a new
  `seq`; a removed one doesn't come back at all, so `after` shows what
  changed but not what was removed (the feed does).

`seq`, and who last wrote a record (for `actorSub`), are the runtime's,
kept beside the record and never in it.

A replacement or a removal is an entry in the host's access log: who,
which app, and the record's type and key, never its contents (on a runtime
that keeps one: [`access-log/1`](runtime-profiles.md#access-log1)). A key is kept
after its record goes, there, so it must never hold personal data: use an id
the app makes up, never an email address.

`emit` checks in this order and refuses at the first that fails: the token
(none, then one that doesn't open, has expired or is another app's), then
the type, then the tier, then the key, then the fields (an object, JSON, its
size, then the runtime's fields), then the schema. `remove` checks the
token, the type, the tier, then the key. An `emit` of a type that stamps an
`author` is refused `conflict` if the record it replaces comes, goes or
changes its author while it is being kept (another write to the same key at
the same moment), rather than misstate who first wrote it; trying again
succeeds.

Refusals are thrown with these messages, which callers may match on:

| When | Message starts |
|---|---|
| No token (a `GET` or `HEAD`, or none passed) | `no actor token` |
| A token that doesn't open, has expired, is another app's, or came with a request that has been answered | `invalid or expired actor token` |
| A type the manifest doesn't let it emit | `record type not granted: <type>` |
| A person below the type's tier | `<type> requires tier <tier>` |
| A type the manifest doesn't let it read | `record type not readable: <type>` |
| A key that isn't lowercase letters, digits and single hyphens | `record key must be` |
| Fields that aren't an object | `fields must be an object` |
| Fields that aren't JSON | `fields must be JSON` |
| Fields of more than 256 KiB of JSON | `record too large` |
| A field the runtime writes | `<field> is set by the host` |
| A record that fails its schema | `invalid record: <JSON pointer>` |
| `list` options that aren't as above | `list: ` |
| An `emit` racing another write to the same key, of a type that stamps an `author` | `conflict: <type>:<key> has changed` |

`apply`'s refusals are in § Intents.

### Intents

An **intent** is one action of a person's in an app, which writes records
and removes them together: saving a roster, publishing a policy. The
manifest declares each (§ The manifest, `intents`): its name, the record
types it writes and with which operations, and the lowest tier that may
cause it.

```ts
type Op =
  | { op: "put"; type: string; key?: string; fields: object; expect?: Expect }
  | { op: "remove"; type: string; key: string; expect?: Expect };
type Expect = { absent: true } | { sha256: string };

apply(actorToken, intent: string, ops: Op[], { id, group, files }?: { id?: string; group?: string; files?: Uint8Array[] })
  → { id, seq, records: ({ record, key, seq, sha256 } | null)[], files: string[], replayed: boolean }

file(sha256: string) → Uint8Array | null
```

- **A put** gives a type's own fields, as `emit` does, and the runtime
  writes the rest, as for `emit`. `key` is optional, as `emit`'s is: without
  it, the put gets a new random key. A put **creates** when no record of
  that type has the key when the intent is applied, and **updates** when one
  does. **A remove** deletes the record of that type and key.
- **`records`** has one item per op, in order: for a put, the record kept,
  with its key, `seq` and content hash, as `get` gives them; for a remove,
  `null`. **`seq`** is the intent's own number, which grows with every
  intent the runtime applies. **`files`** is the SHA-256 of each file
  given, in the order given (below).
- **Guards.** An op's `expect` is the state the app read: `{ absent: true }`,
  that the key has no record; `{ sha256 }`, that the record's content hash
  is the one `get` or `list` gave. A guard that doesn't hold refuses the
  intent `conflict`, so two people saving the same record from the same
  starting point don't overwrite each other unseen: the second is refused.
  `null`, or no `expect`, is no guard.
- **All or none.** Nothing is applied unless every op is; a refusal changes
  nothing. Ops on one key apply in order, each seeing what the one before
  left.
- **At most 100 ops,** and at most 1 MiB (1,048,576 bytes) of records, each
  counted as its canonical line and a newline. A larger action is several
  intents, and isn't applied as one.
- **`id`** is the app's name for this action: lowercase letters and digits,
  at most 64 characters (the runtime makes one, a lowercase ULID, when there
  is none). An intent sent again with an `id` the runtime has applied, the
  same intent name, the same ops (compared on what the runtime reads of
  them: `op`, `type`, `key`, `fields` and `expect`) and the same files
  (compared by SHA-256, in order) isn't applied again: the
  first answer comes back, with `replayed: true` (a put's record as it was
  then kept, its `seq` `null` if it has changed since), so an app can resend
  after a timeout. With another name, other ops or other files it is
  refused. Who resends
  doesn't matter: a replay is answered the same whoever sends it, and the
  journal keeps the first sender as the one who acted. Ids are per app: two
  apps may use the same `id` for different intents. A runtime may journal
  each applied intent (as [`journal/1`](runtime-profiles.md#journal1)
  promises); it remembers an `id` for at least as long as it keeps
  the intent's entry, and an intent resent after that may be applied again.
- **`group`** is shared by the intents that make up one larger action, such
  as an import too large for one intent: a string of at most 64 characters,
  the same in each of them. The runtime keeps it with each intent (in its
  journal entry) and checks nothing else about it.
- **`emit` and `remove` are reserved intent names,** every app's without
  declaring them: `apply(token, "emit", [{ op: "put", type, key, fields }])`
  is an `emit` of each type at its own tier in `records.emit`, creating or
  updating; `apply(token, "remove", [{ op: "remove", type, key }])` a
  `remove`. `emit` declares `create` and `update` of each type the app may
  emit, and `remove` declares `remove` of each: a remove under `emit`, or a
  put under `remove`, is an operation the intent doesn't declare. `emit` and `remove` themselves answer and refuse as above,
  without an op's number.

**Files.** A record can name a file by its SHA-256, as an
`org.legiblerecords.message` names its attachments
([Legible Records § Attachments](https://github.com/legiblerecords/spec/blob/main/spec/messages.md#attachments)),
and a bundle carries the bytes beside it as `files/<sha256>`. An app hands
the runtime those bytes with the intent that puts the record, in `files`:

```js
const bytes = new Uint8Array(await upload.arrayBuffer());
const sha256 = await hex(crypto.subtle.digest("SHA-256", bytes));
await this.env.RECORDS.apply(actor, "message.send", [
  { op: "put", type: "org.legiblerecords.message", key, fields: {
      thread, text,
      attachments: [{ file: { name: upload.name, media_type: upload.type, size: bytes.length, sha256 } }],
  } },
], { files: [bytes] });
```

- **`files`** is a list of at most 100 `Uint8Array`s (an `ArrayBuffer` is
  taken as its bytes). A file given twice is kept once.
- **Each file is named by a put of the same intent:** its SHA-256, in
  lowercase hex, is the value of a member named `sha256` somewhere in that
  put's fields, at any depth. A file no put names is refused, so `files`
  stores only what a record says it holds; the runtime needs to know nothing
  of a type's fields to check it.
- **A record may name a file it doesn't carry,** as a message describes an
  attachment whether or not a copy holds it. Nothing requires the bytes, now
  or later.
- **At most 25 MiB (26,214,400 bytes) in one file, and 40 MiB (41,943,040
  bytes) of files in one intent,** counting each file once. A larger file
  isn't a record's attachment: keep it elsewhere and refer to it.
- **Kept once, by hash,** whichever intents and records name it, as long as
  a record names it or the runtime still holds an intent that gave it (as
  [`journal/1`](runtime-profiles.md#journal1) keeps one). After that a
  runtime may delete it.
- **Nothing a record says changes.** A record names a file by hash, so the
  record's content hash, its signature and an intent's entry (which names
  the record by content hash) cover the file without holding it.
- **`file(sha256)`** returns the file's bytes when the runtime holds them and
  a record of a type under `records.read` names it as above, whichever app
  gave it; otherwise `null`, whether or not the runtime holds it, so an app
  learns nothing of files its records don't name. A `sha256` that isn't 64
  lowercase hex characters is refused.

`apply` checks in this order and refuses at the first that fails, naming an
op by its index from 0 (`op 2: …`):

1. the token, as `emit`'s;
2. the intent is declared (or is `emit` or `remove`);
3. the person's tier is at least the intent's;
4. the number of ops;
5. op by op: it is a `put` or a `remove`; its type, and the person's tier
   for it, as `emit`'s; its key; its `expect`; then, for a put, its fields
   and the record against its type's schema, as `emit`'s;
6. the size of the records;
7. the files: a list of at most 100, each of bytes, each file's size, then
   their total; then that a put names each;
8. the `id`, then the `group`;
9. then, when the intent is applied: an `id` already applied is answered
   again or refused, as above; for every op, that the intent declares the
   operation it does on its type; then, for every remove, that the key
   has a record; then every guard, and that a stamped `author` hasn't
   changed since the record was read (as for `emit`).

| When | Message starts |
|---|---|
| An intent the manifest doesn't declare | `intent not declared: <name>` |
| A person below the intent's tier | `<name> requires tier <tier>` |
| No ops, more than 100, or not a list | `ops must be a list of 1 to 100 ops` |
| An op that isn't a put or a remove | `op <i>: op must be put or remove` |
| An op's type, tier, key, fields or record, as `emit` refuses it | `op <i>: ` and `emit`'s message |
| An `expect` that isn't one of the two forms | `op <i>: expect must be { absent: true } or { sha256 }` |
| More than 1 MiB of records | `intent too large: more than 1048576 bytes of records` |
| `files` that isn't a list of at most 100 byte arrays | `files must be a list of at most 100 byte arrays` |
| A file of more than 25 MiB | `file too large: more than 26214400 bytes` |
| More than 40 MiB of files | `files too large: more than 41943040 bytes` |
| A file no put of the intent names | `file <sha256> is named by no put` |
| An `id` that isn't lowercase letters and digits, at most 64 | `intent id must be lowercase letters and digits, at most 64 characters` |
| A `group` that isn't a string of at most 64 characters | `group must be a string of at most 64 characters` |
| An `id` already applied with another name, other ops or other files | `intent <id> was applied with other ops` |
| `file` given a `sha256` that isn't 64 lowercase hex characters | `file: sha256 must be 64 lowercase hex characters` |
| An operation the intent doesn't declare for the op's type | `op <i>: <type> <create, update or remove> not declared for <name>` |
| A remove of a key with no record | `op <i>: <type>:<key> doesn't exist` |
| A guard that doesn't hold, or an author that changed | `op <i>: conflict: <type>:<key> has changed` |

A write that `apply` applies is in the host's access log as `emit`'s and
`remove`'s are: a put that replaced a record, and a remove.

### A record's signature

A type whose schema has a `signature` field of that shape (as
`tech.monorail.policy.acknowledgment` and `tech.monorail.policy.document`
have) is signed by the host: ML-DSA-65 over the UTF-8 bytes of
`"<$type> v<version>\n"` followed by the record's content line without
`signature` ([Legible Records § Content lines](https://github.com/legiblerecords/spec/blob/main/spec/records.md#content-lines):
its canonical line without `produced_by`, `source` and the final newline).
`alg` is `ml-dsa-65`, `publisher` the host's hostname, and `key` the id of a
key in the host's key set at `/.well-known/legible-records/keys.json` on
that hostname ([Legible Records § Key sets](https://github.com/legiblerecords/spec/blob/main/spec/records.md#key-sets)).
The algorithms are Legible Records' ([§ Algorithms](https://github.com/legiblerecords/spec/blob/main/spec/records.md#algorithms)):
ML-DSA-65 is FIPS 204's pure variant with an empty FIPS 204 context, and
`value` is the 3,309-byte signature in canonical base64url. A reader still
verifies a record a host signed with `ed25519` before, and a signature
verifies only with a key of its own `alg`.
Stamped fields are signed with the rest, so a signed record is the host's
statement of who acted. A type without the field isn't signed one record at
a time; the feed's bundle signature covers it.

**A record**, as `emit`, `get` and `list` return it:

```json
{
  "$type": "org.example.note", "version": 1, "id": "<key>",
  "note": "…",
  "by": { "emails": ["…"], "name": "…", "identifiers": [{ "system": "legible-app:<hostname>", "id": "<iss>|<sub>" }] },
  "at": "2026-12-01T15:04:05.000Z",
  "signature": { "alg": "ml-dsa-65", "publisher": "<hostname>", "key": "<key id>", "value": "<base64url>" },
  "produced_by": { "app": "<app id>", "build": "1" },
  "source": { "system": "legible-app", "refs": ["<host id>"], "as_of": "2026-12-01T15:04:05.000Z" }
}
```

with `by` stamped `actor` and `at` stamped `at` in that type's schema.

### The host's own records

The host keeps records of its own, which no app may emit: a signer's
approval of a release, `org.legibleapps.app-approval`, and a signer's trust in a
publisher, `org.legibleapps.publisher-trust`. They are Legible Records like an app's, with
schemas in this repository (`spec/schemas/`, published at
`https://legibleapps.org/schemas/<type>/v<version>.json`), `produced_by`
`{ app: "host" }`, the signer stamped as `by` and the host's `signature`
([runtime profiles § releases/1](runtime-profiles.md#releases1)).

## Calling out

`this.env.EGRESS`, for an app whose manifest declares `egress`:

- **`fetch(credential, { method, path, query, headers, body })`** makes one
  call through the host's egress proxy, with a credential the manifest
  names. The proxy, not the app, holds the credential, adds it, and allows
  only what a signer sealed with it: one host, the listed methods and paths,
  a rate, and the apps that may use it. It returns the vendor's response, or
  the proxy's refusal, marked with an `X-Egress-Error` header saying why:
  `424` when no signer has set the credential, `403` for a call the rules
  don't allow or an app the credential doesn't name, `429` over its rate
  (a call waits up to 30 seconds for its turn first),
  `502` when the vendor can't be reached, `503` when the proxy can't. A
  vendor's redirect comes back as it is, not followed. The `method` is `GET`
  by default, in any case (`get` is `GET`); `query` is the part after `?`
  (a leading `?` is dropped); `body` is a string, sent only with a method
  other than `GET` or `HEAD`.

  An app may rely on the status and on the header being present. Its text is
  for people, except for these two, which an app may match:

  | Status | `X-Egress-Error` |
  |---|---|
  | `424` | `credential not set` |
  | `503` | `the egress proxy is unavailable` |

- **`settings(credential)`** returns the credential's settings that aren't
  secret, or `null` when it isn't set, or isn't set for this app. A
  credential a signer set by hand (host, auth and rules) has `{}`; one set
  from a vendor's profile has that profile's (the egress design).
- A credential the manifest doesn't name throws `credential not declared:
  <name>`.

**What a credential allows.** A signer seals each credential with its
rules, and the proxy applies them to every call:

- **The host** is the credential's alone. A call names only a path and a
  query, never a host, and goes to `https://<host>`.
- **The path must match one of the credential's rules exactly**, segment by
  segment and with the same number of segments. A rule's segment is either
  literal, or `{name}`, which matches one segment of letters, digits, `.`,
  `_`, `~` and `-`. A path with a query or fragment in it, `.` or `..`
  segments, `//`, a backslash, or an encoded `/`, `\` or `.` is refused.
- **The method must be the rule's.** Only `GET` and `HEAD` are allowed
  unless the credential was set with write allowed (`--allow-write`).
- **The query** is printable ASCII with no fragment, and may not carry
  `_method`.
- **Headers:** of the caller's, only `accept`, `accept-language`,
  `content-type`, `if-none-match`, `if-modified-since`, `range`,
  `user-agent` and `x-github-api-version` go on; the proxy adds the
  credential. Of the vendor's, `set-cookie`, `content-length`,
  `content-encoding`, hop-by-hop headers and any `proxy-*` header don't come
  back.
- **The apps:** a call from an app the credential doesn't name is refused.
- **The rate** is a bucket of tokens per credential, from `per_minute`,
  `per_hour` or both. Each starts full (a minute's or an hour's calls) and
  refills evenly; a call needs a token from each. A call whose token comes
  within 30 seconds waits for it; one whose token is further off is refused
  at once, with `429` and a `Retry-After`. Calls refused for any other
  reason take no token. Setting a credential again starts it with full
  buckets, and so does a restart of the proxy, which keeps them in memory.
- **Limits:** a vendor's answer is at most 64 MiB, counted after it is
  decompressed, and a call waits at most 120 seconds for all of it, from
  connecting to its last byte (not counting a wait for the rate). Over
  either, the call gets `502`, with no partial answer.

**How the proxy adds the credential.** A credential is one of five kinds.
Three are static:

| Kind | Fields | What each call carries |
|---|---|---|
| `bearer` | `token` | `Authorization: Bearer <token>` |
| `basic` | `username`, `password` | `Authorization: Basic <base64 of username:password>` |
| `header` | `name`, `value` | the header `<name>: <value>` |

Two mint a token, and each call carries `Authorization: Bearer <token>`:

- **`oauth-client-credentials`** (`token_path`, `client_id`,
  `client_secret`; OAuth 2.0's client credentials grant, RFC 6749 § 4.4):
  the proxy sends `POST https://<host><token_path>`, on the credential's own
  host, with `Authorization: Basic <base64 of client_id:client_secret>`,
  `Content-Type: application/x-www-form-urlencoded` and the body
  `grant_type=client_credentials`. A `200` with a JSON `access_token` is the
  token; it lives `expires_in` seconds, or an hour when the answer has none.
  A `token_type` other than `bearer`, in any case, is refused.
- **`github-app`** (`app_id`, `installation_id`, `private_key`: an RSA key
  in PEM, PKCS #1 as GitHub gives it, or PKCS #8): the proxy signs a JWT
  with the key, `RS256`, with `iss` the app id, `iat` at most now and `exp`
  at most ten minutes after `iat`, and sends it as `Authorization: Bearer
  <JWT>` in `POST https://<host>/app/installations/<installation_id>/
  access_tokens`. A `201` with a JSON `token` and `expires_at` (RFC 3339) is
  the token.

The address a token is minted at (`token_path`, or
`/app/installations/<installation_id>/access_tokens`) is the proxy's own:
a call to that path is refused with `403`, by any method, even when one of
the credential's rules allows it.

A minted token is kept in the proxy's memory only, never stored, and used
for every call with the credential until a minute before it expires; then
the proxy mints another. A credential set again mints its own. When the
vendor answers a call made with a minted token `401`, the proxy mints a new
token and makes the call again, once, taking no second turn of the rate;
whatever the vendor answers then goes back to the app. A mint that fails
(the vendor refuses it, can't be reached, or answers something else) is
the call's `502`, and neither the app nor the proxy's log gets the
vendor's answer to it. The app never sees a minted token, a client secret
or a private key.

How a signer sets a credential is the host's own, outside this contract.

## Rendering

`this.env.TYPST`, for an app whose manifest declares `typst`, renders PDFs
with [Typst](https://typst.app). It is the one binding a runtime may not
offer: rendering is the runtime profile the manifest names
([`typst/1`](runtime-profiles.md#typst1)), which says which Typst, its base
fonts and its limits. A runtime that doesn't claim that profile refuses the
deploy, with a message that includes `typst/1 is not available here` (the
profile the manifest names, then those words), so an app that declares
`typst` never runs without it.

- **`render({ main, files, inputs, today })`** renders one document and
  resolves to its PDF, a `Uint8Array`.
  - **The app's Typst files** (the folder `typst.dir` names, built into the
    bundle: § The bundle and its hash) are at `/`, by their paths in that
    folder: `/letter.typ`, `/images/logo.svg`.
  - **`files`**, optional, are the call's own: `{ name: content }`, each at
    `/call/<name>`. A name is a path as a Typst file's is (§ The bundle and
    its hash); content is a string (its UTF-8 bytes) or bytes (`Uint8Array` or
    `ArrayBuffer`). Data the app made for this document goes here: JSON, an
    SVG chart, a CSV.
  - **`main`** is the path of the file to render, in either: `/letter.typ`,
    `/call/main.typ`.
  - **`inputs`**, optional, is `sys.inputs`: an object of strings.
  - **`today`** is what `datetime.today()` gives, a date as `YYYY-MM-DD`.
    It is required: a render has no clock, so the app says which day it is.
- **A render reads nothing else.** No package (`@preview/…` or any other),
  no other path, no other app's files, no network and no clock. Each is a
  compile error.
- **Its fonts** are the profile's base set and the font files (`.ttf`,
  `.otf`, `.ttc`) among the app's Typst files, wherever they are in its
  folder. Nothing the call gives is a font. A font goes into every PDF that
  uses it, so the CLI's `build` refuses one without a licence file beside
  it, in its own folder (named `LICENSE`, `LICENCE`, `COPYING` or `OFL`, in
  any case, alone or with a suffix: `OFL-Inter.txt`), and one whose
  licence forbids embedding it (OpenType's OS/2 `fsType`: restricted, or
  bitmaps only). The bundle's SBOM lists each font, as a file component
  `typst:<path>` with its SHA-256 and its licence file.
- **The same call gives the same bytes,** on any runtime that claims the
  profile: a PDF depends on the app's bundle, the call's arguments and the
  profile, nothing else. It carries no time but what the document sets.
  Two things Typst is given would otherwise differ between runtimes, so
  both are fixed here:
  - **The document's identifier,** from which Typst makes the PDF's `/ID`
    and its XMP document ID, is the SHA-256, in lowercase hex, of the
    call's identity: `{ bundleHash, files, inputs, main, profile, today }`
    in the canonical JSON of streams (§ Streams: no whitespace, keys sorted
    by their UTF-8 bytes). `bundleHash` is the app's (§ The bundle and its
    hash); `files` maps each of the call's names to the SHA-256, in
    lowercase hex, of its content's bytes; `inputs` is the call's; `profile`
    is the manifest's (`typst/1`); `main` and `today` are the call's, as
    given. `files` and `inputs` are `{}` when the call has none.
  - **The order of the fonts:** the base set in the profile's order, then
    the font files among the app's Typst files in path order (paths
    compared as UTF-8 bytes), each collection's faces in the collection's
    own order. Where two faces would serve equally, Typst takes the first.
- **A render waits for its turn.** The profile's `renders` run on the host
  at once; the rest wait, the apps waiting taking turns, and each app's in
  the order it asked. A render that hasn't started within 30 seconds is
  refused. Time spent waiting and rendering isn't the app's CPU time
  (§ An app): a render has limits of its own, the profile's `cpuMs` and
  `memoryMb`.

A render that fails rejects with an `Error` whose message starts with one
of these, which an app may match; the rest of the message is for people:

| Message starts | When |
|---|---|
| `typst: compile failed` | The document has errors. Each follows on a line of its own: `<path>:<line>: <message>`, or `<message>` where Typst gives no place |
| `typst: stopped at its CPU limit` | It ran past the profile's `cpuMs` |
| `typst: stopped at its memory limit` | It held more than the profile's `memoryMb`. The PDF is made in that memory, so it bounds the PDF's size too |
| `typst: busy` | It waited 30 seconds and didn't start |
| `typst: too large` | The call's `files` and `inputs` came to more than 16 MiB |
| `typst: invalid call` | An argument isn't as above: `main` or `today` missing, `today` not a date, a name that isn't a path, an input that isn't a string |

A render stopped at a limit stops nothing else: the app, its other
renders and other apps go on.

## Native apps

A **native app** is a program on a person's computer that calls the app
with nobody signed in, such as an agent that reports the computer's state
every hour. To the runtime it is one enrollment: a key pair the program
made, registered with one app. The same program enrolled with two apps, or
run by two accounts on one computer, is two native apps. The runtime
enrolls each, holds its public key, checks every request it signs, and
tells the app which native app sent it, as it tells the app which person.

It is a binding a runtime may not offer, as rendering is: the manifest's
`nativeApps` names the runtime profile it was written for,
[`native-apps/1`](runtime-profiles.md#native-apps1), which says how a
native app enrolls and signs. A runtime that doesn't claim it refuses the
deploy, with a message that includes `native-apps/1 is not available here`.

```jsonc
"nativeApps": {
  "profile": "native-apps/1",
  "paths": ["PUT /v1/report", "GET /v1/status"],
  "enroll": ["person", "token"]
}
```

- **`paths`:** the requests a native app may make, each `METHOD /path`
  (`GET`, `HEAD`, `POST`, `PUT`, `PATCH` or `DELETE`), from 1 to 50, none
  under `/_legible/`. A path is exact, except a segment that is a
  `{param}`, which matches any one segment of letters, digits, `.`, `_`,
  `~` and `-`. Any
  other request a native app signs is refused by the runtime without
  waking the app, and a native app is never served the app's static files.
- **`enroll`:** the ways a native app may enroll, one or both: `person`, a
  person at the app's audience tier or above confirming it in their
  browser, and `token`, an enrollment token one of the host's signers
  created for the app (for a device manager, which installs with nobody
  signed in).
- **Off until a signer turns it on.** Declaring `nativeApps` asks for the
  binding; a signer of the host turns it on for the app. Until then the
  app runs as it would without native apps, and `NATIVE_APPS` lists none.

**What the app gets.** A request from a native app reaches the app only for
a declared path, once the runtime has checked its signature, and carries:

| Header | Holds |
|---|---|
| `legible-native-app` | JSON: `id`; `label`, what the native app called itself when it enrolled (claimed, not proven); `enrolledAt`; `via`, `person` or `token`; and `person` (`sub`, `iss`, `name`, `email`) for one a person enrolled, or `tokenLabel` for one a token enrolled |
| `legible-app`, `legible-base` | As for a person |

No `legible-user`, and no `legible-actor`: a native app signs no record and
removes none, as anyone. What it sends is evidence for the app to keep and
publish (§ Streams), and what it says about its computer is what it says.
Its answers carry the app's policies (§ Guarantees), and lose any
`Set-Cookie`, as every answer does.

`this.env.NATIVE_APPS`, for an app that declares `nativeApps`:

- **`list()`** resolves to the native apps enrolled with this app, each
  `{ id, label, via, person, tokenLabel, enrolledAt, lastRequestAt,
  revokedAt }`, `person` and `tokenLabel` `null` where they don't apply,
  times as ISO 8601 text, `lastRequestAt` and `revokedAt` `null` until
  then. No other app's.
- **`get(id)`** resolves to one of them, or `null`.
- **`revoke(id)`** revokes one of this app's native apps: from its next
  request it is refused. Resolves to `true` if this call revoked it, `false`
  if it was already revoked; rejects for an id that isn't this app's.

## Streams

`this.env.STREAMS`, for an app whose manifest declares `streams`: whole
record sets the app publishes, signed by no person (observations, such as
a scanner's alerts; a person's decisions are records).

- **`replace(stream, records, { asOf, minRatio })`** replaces the stream's
  set with `records`, all or nothing. Every record must be the stream's type
  and version, have a string `id` that no other record in the set has, and
  pass the type's schema. An `id` is any string but the empty one. At most
  250,000 records and 16 MiB of the set's record-set form (below). A set that
  fails throws, naming up to ten records, and changes nothing. With
  `minRatio`, a number from 0 to 1, a set with fewer records than that
  share of the current one (strictly fewer) is held for a signer instead;
  with no current set, or an empty one, nothing is held. A new held set
  replaces an earlier one. `asOf` is required: a time as a string that
  `Date.parse` reads (ISO 8601), kept as given. An unchanged set (the same SHA-256 as the current one)
  only moves `asOf`, and drops any held set: the app has just confirmed the
  current one. It returns
  `{ replaced: true, count, sha256 }`, with `unchanged: true` added for an
  unchanged set, or `{ held: true, count, previous }` for a held one.
- **`begin(stream, { asOf, minRatio })`** starts a set to publish in parts,
  for a set too large to hold at once, and returns a writer. `asOf` and
  `minRatio` are `replace`'s, checked here.
  - **`append(records)`** adds up to 10,000 records, in any order. Each is
    checked as `replace` checks a record, as it arrives: an append with one
    that fails throws, naming up to ten, and so does one with an id already
    appended, or one that would take the set past `replace`'s limits.
  - **`commit()`** publishes the set of every record appended, as
    `replace(stream, records, { asOf, minRatio })` would, and answers as it
    does: replaced, unchanged or held. An id another stream of the type
    holds is refused here, and nothing changes.
  - Nothing a writer is given is visible (to `read`, `status` or the feed)
    until it commits. After a refused append, or a commit that succeeds or
    is refused, the writer is done: `append` and `commit` throw.
  - Writers are separate. Several may be open on one stream; each commit
    replaces the set whole, so the last to commit wins, never a mix. A
    writer not committed publishes nothing.
  - A writer lasts until it is done, or an hour after `begin`, whichever is
    first. One the app's instance keeps (on `this`) takes appends and its
    commit in later requests to that instance; a job's writer ends with its
    run. Nothing carries a writer into a new instance or a later run.
  - `replace` is `begin`, one `append` of every record, and `commit`.
- **`read(stream, { after, limit })`** returns a page of the current set:
  `{ records, next }`, its records in the set's order (by `id`, compared as
  UTF-8 bytes) after the id `after`, from the start when `after` is `null`
  or absent, at most `limit` of them (1 to 10,000; 1,000 if absent). `next`
  is the page's last id, to pass as `after`, or `null` once the set is
  read. Before the first set there are no records. A held set isn't read:
  it isn't current. An `after` that isn't a string or `null`, or a `limit`
  out of bounds, is refused. Each page is read from the set as it is then:
  a set replaced between two pages gives the later ones from the new set,
  so an app that must read one set whole compares `status`'s `asOf` and
  `count` (or, for a held set, its `sha256`) before and after.
- **`readHeld(stream, { after, limit })`** is `read` for the held set: what
  a signer would publish, so a page can show it before they do. No records
  when nothing is held.
- **`status(stream)`** returns `{ asOf, count, held }`, where `held` is
  `{ asOf, count, sha256 }` or `null`. `asOf` and `count` are `null` before
  the first set.
- **`release(actorToken, stream, { sha256 })`** makes the held set with that
  hash current, and returns `{ replaced: true, count }`. Only a signer, in a
  request other than `GET` or `HEAD`, and only with the held set's hash, as
  `status` shows it, so a set held after the signer looked isn't the one
  released. It checks, and refuses at the first that fails: the stream is
  declared, `sha256` is 64 hex digits, the token (none, then one that isn't
  live), the tier, a held set exists, it is the one asked for, it is still
  the stream's type and version, and its ids are in no other stream.
- **A set's `sha256`** is the SHA-256 of its record-set form: one record per
  line, each in canonical JSON, sorted by `id` (compared as bytes), each
  line ending in `\n`, as
  [Legible Records § Record sets](https://github.com/legiblerecords/spec/blob/c3ead4a7b1f8dd3b6d6356f941611bada9d2f377/spec/records.md#record-sets)
  defines it, at that commit.
- **Ids are unique across streams of a type:** a set with an id that another
  stream of the same type (any version, any app) already holds is refused,
  and a held set is checked again when it's released. A held set doesn't
  hold its ids: another stream may publish one meanwhile, and the release
  is then refused.
- **Feed stream ids:** in the host's feed, an app's stream is
  `<app id>-<stream name>`, and each type of records is one stream named
  for the type: the part of `records.emit`'s type before `/v<n>`
  (`policy-acknowledgment/v1` is `policy-acknowledgment`), whichever apps
  emit it. A deploy that would give one id to two different things (two
  streams, or a stream and a type of records) is refused. Two apps emitting
  one type share its stream, as do two versions of the type; that is not a
  clash. Only what the apps' current manifests declare is checked: an id a
  new version stops declaring is free at the next deploy.
- **Schemas:** a `tech.monorail.*` type is checked against the host's
  own copy of its published schema; any other type against the schema the
  app ships, `schemas/<type>/v<n>.json`, named in the manifest. A schema is
  JSON Schema of the draft its `$schema` names (2020-12 if none). A `$ref`
  resolves within the schema, or to the Legible Records common schema
  (`org.legiblerecords.common/v1`); nothing is fetched, and a `$ref` to
  anything else fails: the set is refused.

Refusals are thrown with these messages:

| When | Message starts |
|---|---|
| A stream the manifest doesn't declare | `stream not declared: <name>` |
| A set that fails, or has an id another stream of its type has, whether in `replace`, a writer's `append` or its `commit` | `stream <name>: refused, nothing changed` |
| An id appended twice to one writer (after that) | `duplicate id <id>` |
| An id another stream of the type holds (after that) | `id <id> is already in <app>/<stream>` |
| `append` or `commit` on a writer that is done | `stream <name>: this writer is done` |
| `replace` or `begin` with an `asOf` that isn't a string `Date.parse` reads | `asOf must be a time` |
| `replace` or `begin` with a `minRatio` that isn't a number from 0 to 1 | `minRatio must be a number from 0 to 1` |
| `release` with a `sha256` that isn't 64 hex digits | `release needs { sha256 }` |
| `release` with no token | `no actor token` |
| `release` by someone who isn't a signer | `only a signer can release a held set` |
| `release` with no held set | `stream <name> has no held set` |
| `release` of a held set that isn't the one asked for | `stream <name>'s held set is not the one asked for` |
| `release` of a held set that is no longer the stream's type and version | `stream <name>'s held set is <type> v<n>, not what it declares now` |
| `release` of a held set with an id another stream of its type has | `stream <name>'s held set can't be released` |

## State

`this.env.STATE`, for every app and its job: a small store of JSON values,
kept by the runtime for the app. It is how a job, which has no storage of
its own, keeps anything from one run to the next, and how it tells `App`
what it did.

- **`get(key)`** returns the value, or `null` for a key with none.
- **`put(key, value)`** keeps `value` as `JSON.stringify` has it, replacing
  the key's value. A value with no JSON (`undefined`, a function) is
  refused: `STATE: a value must be JSON`.
- **`delete(key)`** removes it, and returns whether there was one.
- **`list({ prefix })`** returns a `Map` of every key starting with
  `prefix` (all of them, without one) to its value, in ascending UTF-8 byte
  order of keys.
- **A key** is a string of 1 to 1024 characters; any other is refused:
  `STATE: a key is a string of 1 to 1024 characters`.
- **At most 1 MiB:** the UTF-8 bytes of every key and its value's JSON
  together. A `put` that would go over is refused, `STATE: over its limit of
  1048576 bytes`, and changes nothing. A key's old value doesn't count
  against its new one.
- **No transactions:** each call stands alone, and of two `put`s to one key,
  the last wins. A job and a request writing the same key is the app's
  mistake to avoid.

`STATE` is for status and small bookkeeping. It survives new versions of
the app; nothing else can read it.

## Time

The module `legible:time` gives an app, its job and any code it imports a
moment's offset from UTC in a time zone, from the runtime's own copy of the
[tz database](https://www.iana.org/time-zones). With it, a moment becomes a
day in an organization's zone: add the offset and take the day. An app has
no `Intl` (below), so this is how it gets one.

```js
import { utcOffset, tzdbVersion } from "legible:time";

utcOffset("America/Los_Angeles", 1796094000)   // -28800
tzdbVersion                                     // "2026f", or null
```

- **`utcOffset(zone, at)`** returns the offset in force in `zone` at the
  moment `at`, in whole seconds, east of UTC positive (`Asia/Tokyo` is
  `32400`; `Etc/GMT+8`, in the database's own sign, `-28800`). It answers
  at once, not through a promise. An offset is never rounded: `America/New_York`
  at 0001-01-01T00:00:00Z is its local mean time, `-17762`.
- **`zone`** is `UTC`, or a name the runtime's database has, links such as
  `US/Pacific` included, spelled as the database spells it and matching
  `/^(?:UTC|[A-Z][A-Za-z_]*(?:\/[A-Za-z0-9_+-]+)+)$/` (the rule
  `tech.monorail.organization.profile`'s `time_zone` has). Anything else is a
  `RangeError`: `GMT`, `PST`, `utc`, `america/los_angeles`, an offset such as
  `+08:00`, a name in another case than the database's (`America/los_angeles`),
  a name the database lacks (`Mars/Olympus_Mons`), and anything
  that isn't a string. The message starts with the value as JSON:
  `"PST" isn't an IANA zone name such as America/Los_Angeles, or UTC`.
- **`at`** is a whole number of seconds since 1970-01-01T00:00:00Z, from
  `-62135596800` (0001-01-01T00:00:00Z) to `253402128000`
  (9999-12-30T00:00:00Z). Anything else is a `RangeError`, a fraction, `NaN`
  or a number of milliseconds among them:
  `1.5 isn't a whole number of seconds from 0001-01-01 to 9999-12-30`.
- **Only that direction.** Every moment has one offset in a zone; a day's
  midnight may be missing or happen twice when clocks change, so there is
  no call from a day back to a moment.
- **`tzdbVersion`** is the database's release, such as `2026f`, or `null`
  where the runtime can't tell (the reference runtime: V8 doesn't say).
  Governments change zones' rules, so two hosts holding different releases
  can disagree about a day in the future. A result that depends on it can
  name it. A runtime's database is updated with the runtime.
- **No `Intl`, no `Temporal`.** `Intl` and `Temporal` are undefined in an
  app and its job, and
  `toLocaleString`, `toLocaleDateString` and `toLocaleTimeString` of a
  `Date`, and `toLocaleString` of a number or an array, throw a `TypeError`:
  `an app has no Intl: dates go through legible:time`. Engines format
  locales differently, and a deadline counted in the runtime's zone is a day
  out; a date is formatted for a reader in their browser, which has `Intl`.
  `localeCompare` is left, and the order it gives is the runtime's.

## Schedules

An app whose manifest has `schedule: { every }` (`15m`, `1h`, `6h` or `1d`)
has its job run that often: the module's default export's
`scheduled({ scheduledAt, lastSuccessAt }, env)`, with
`limits.scheduledCpuMs` of CPU (30,000 ms by default and at most).

- **A job runs in an instance of its own,** never the app's. It gets
  nothing but its two arguments: no `ctx`, no storage, and no memory shared
  with `App`. `env` is what `App`'s `this.env` holds (§ An app). It keeps
  what it needs between runs in `STATE` (§ State), and reads back what it
  published with `STREAMS.read` (§ Streams).
- **The app's requests are answered while a job runs,** even code with no
  `await` in it, by the app's instance as it was: a job never restarts it.
- **A job has no person,** so it has no actor token and can't sign; it
  publishes through `STREAMS`. A run that throws is tried again at the next
  slot.
- **`SCHEDULE.status()`** gives the app, and its job, the runtime's own
  record of its schedule: `{ every, nextAt, runningSince, lastSuccessAt,
  lastError, lastErrorAt }`. `every` is the manifest's; each time is an ISO
  8601 string, or `null` (no run under way, none succeeded, none failed).
  `lastError` is the `message` of what the last failed run threw (not its
  name), or the runtime's own reason (a run stopped at its CPU limit, or
  one taken over as dead), cut to 200 characters; a later success leaves
  it. It records runs that failed before the job
  could write anything itself, so a status page shows them.

The first slot is one interval after the deploy that first declares the
schedule (or changes `every`); a new version with the same `every` keeps
its slots. `scheduledAt` is the slot's time and `lastSuccessAt` the last
successful run's, both ISO 8601 strings, `lastSuccessAt` `null` before the
first; it is kept across restarts and new versions. Slots missed while the
host was down are not made up: one run, then the next slot after now.
That run's `scheduledAt` is the first slot it missed. A run started outside
the schedule (a development runtime's, or an adapter's `runSchedule`) has the time
it started.
Two runs of an app never overlap: a slot that comes while a run is under
way is skipped, unless that run has gone on for 30 minutes or one
interval, whichever is longer, when it is stopped and a new one starts.

## The manifest

`legible-app.json`. A field not in this table is ignored. A list may be
empty: `egress: []` declares the binding, with no credentials.

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | `^[a-z][a-z0-9-]{0,39}$`, and not the label of the host's sign-in hostname (`id`, as in `id.<host's hostname>`), nor `host`, which names the host itself in the records it signs. The app's hostname |
| `title` | no | For people |
| `version` | yes | A positive integer. A deploy must raise it |
| `compatibilityDate` | no | The Workers compatibility date; `2026-01-01` by default |
| `audience` | no | `staff` (the default) or `signer`: the lowest tier that may use the app |
| `limits.cpuMs` | no | CPU time per request, in milliseconds (time spent running the app's code, not waiting): a whole number from 1; 1,000 by default; more than 5,000 is taken as 5,000 |
| `records.emit` | no | `[{ type, version, tier, schema? }]`: the types it may emit, each once, at one version, and the lowest tier that may cause each. `type` a type identifier; `schema` the path `schemas/<type>/v<version>.json` for a type that isn't `tech.monorail.*`, and absent for one that is (§ Records). Not `org.legibleapps.app-approval` or `org.legibleapps.publisher-trust`, at any version: a signer's approval of a release, and a signer's trust in a catalog's publisher, are the host's records (§ Records) |
| `records.read` | no | `[{ type, version, schema? }]`: the types it may read, each at one version, with `schema` as in `records.emit` |
| `intents` | no | `{ <name>: { label?, tier, writes } }`: the intents it may apply (§ Intents). A name is `^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$`, at most 64 characters, and not `emit` or `remove`. `writes` is `{ <type>: [operations] }`: each type under `records.emit` (any version), with one or more of `create`, `update` and `remove`. `tier`, `staff` or `signer`, at least the tier of every type it writes. `label` is for people (it may say `{n}` for a count), and nothing checks it |
| `icon` | no | One of: a path to a file in the app's `files`, an `.svg` or a `.png`, at most 64 KiB, and it should be square (`build` warns when it isn't); or a single emoji (one RGI emoji, `/^\p{RGI_Emoji}$/v`), which the host draws. Which emoji count as RGI depends on the runtime's Unicode version, so runtimes may differ on the newest emoji; a disagreement only changes which picture is shown. Shown as an image only: on the host's pages that list apps and as the favicon on the app's hostname. A value that is neither, a file that is missing, of another type or too big, is ignored, and the app gets the host's generated tile |
| `assets` | no | `{ dir, build?, fallback? }`: its static files (§ Static files) |
| `egress` | no | `[{ credential }]`: at most 10 credential names, `^[a-z0-9][a-z0-9-]{0,39}$`, it may call out with (§ Calling out) |
| `streams` | no | `[{ name, type, version, schema? }]`: the streams it publishes. `name` as an `id`; `type` a type identifier; `schema` the path `schemas/<type>/v<version>.json` for a type that isn't `tech.monorail.*`, and absent for one that is (§ Streams) |
| `typst` | no | `{ profile, dir }`: it renders PDFs (§ Rendering). `profile` the runtime profile it was written for, `typst/1`; `dir` the folder of its Typst files (templates, images, data, fonts), built into the bundle and never served |
| `nativeApps` | no | `{ profile, paths, enroll }`: native apps may call it (§ Native apps). `profile` the runtime profile it was written for, `native-apps/1`; `paths` 1 to 50 `METHOD /path`; `enroll` one or both of `person` and `token` |
| `schedule` | no | `{ every }`: `15m`, `1h`, `6h` or `1d` (§ Schedules) |
| `limits.scheduledCpuMs` | no | CPU for a scheduled run, 1 to 30,000 ms; 30,000 by default |

A deploy of a manifest that declares a name the runtime keeps for itself is
refused, saying why: the `id` `host` with a message that includes
`id host is taken`, a `records.emit` type `org.legibleapps.app-approval`, at any version,
with one that includes `app-approval records are the host's`, and
`org.legibleapps.publisher-trust`, at any version, with one that includes
`publisher-trust records are the host's`. Those words are
fixed; the rest of the message is the runtime's own. So are those of a
deploy that declares `typst` or `nativeApps` with a profile the runtime
doesn't claim (§ Rendering, § Native apps): `<profile> is not available
here`.

A deploy also refuses `intents` that aren't as the table says: a name
reserved or malformed, a type that isn't under `records.emit`, an operation
that isn't one of the three, or a tier below a type's. Its messages are the
runtime's own.

## Static files

An app with `assets` has the files in `dir` (after `build`, if given, runs in
the app's folder):

- **A `GET` or `HEAD` for a file is served by the runtime** to people signed
  in to the app, without waking it, with its content type by extension, an
  `ETag` and `Cache-Control: private, no-cache`. The `ETag` is the file's
  SHA-256 in hex, quoted; an `If-None-Match` of exactly that gets `304`. A
  `HEAD` gets no body.
- **A path is matched as the URL has it:** `.` and `..` segments resolved,
  as a browser does, and percent-encoding left as it is, so a path with
  `%` names no file. A path ending in `/` names no file either.
- **A path that matches no file** gets `fallback`, unless it is under `/api/`
  or is `/api`, or its last segment has an extension (a `.`); those, and
  every other method, go to `fetch`. `/` names no file: it gets `fallback`
  too, never `index.html`. Without a `fallback`, all of these go to
  `fetch`. `/API/` is not `/api/`. `fallback` must be one of the files.
- **A file's path** is segments of letters, digits, `.`, `_` and `-`, none
  starting with a dot, at most 255 characters, and not under `/api/`,
  `/auth/` or `/_legible/`. At most 2,000 files, each at most 25 MiB
  (26,214,400 bytes).
- **"With files"** (§ Guarantees) means at least one file. An app whose
  `assets` gives none is an app without files.

## The bundle and its hash

A deploy is `{ manifest, code, assets, typst }`, where `assets` maps each
static file's path to the SHA-256 of its bytes, and `typst`, for an app that
declares it, each of its Typst files' paths the same way (`typst` absent is
none). The bundle's hash, which every record names as
`provenance.bundleHash`, is:

- with no files of either kind, the SHA-256 of `code`;
- otherwise the SHA-256 of the lines `legible-app-bundle/v1 <sha256 of code>`
  then `<file hash> <path>` for each static file in path order, then
  `<file hash> typst:<path>` for each Typst file in path order, each line
  ending in `\n`. (No static file's path has a `:`, so the two can't be
  confused, and a bundle without Typst files hashes as it did before them.)

A Typst file's path follows a static file's rules (§ Static files), but
for the reserved first segments, which don't apply: they are never served.
Its first segment isn't `call`, though: that is where a render puts the
call's own files (§ Rendering), so the CLI's `build` refuses one, and so
does a deploy. At most 2,000 of them, each at most 25 MiB.

(`cli/lib/bundle.js`, `bundleHashOf`.) The runtime computes it: a
manifest's `bundleHash` that differs is refused, and so is a file whose bytes
aren't its hash.

**The built manifest** is `legible-app.json` with two differences: each
`streams[].schema` is the schema itself, a JSON object, where the folder's
manifest names its file; and `bundleHash` is added. A runtime installing a
bundle validates against that inline schema and needs nothing from the
app's folder.

**Building an app is reproducible:** the same app folder gives the same
bundle, and the same hash, wherever and from whichever directory it is
built, given the same version of the CLI. (esbuild otherwise names
each module by its path from where the build ran; `cli/build.mjs` gives each
a fixed name instead; the reference runtime's tests check it.) A
runtime that builds bundles itself must get the same bytes to report the
same `provenance.bundleHash`.

**The hash covers the code and the files, not the manifest.** A record's
`provenance.bundleHash` says exactly what code ran, not what it was
allowed to do. (A signed release, in the catalogs design, covers both.)

## Guarantees

These hold whatever an app's code does.

| Guarantee | Enforced in | Cases |
|---|---|---|
| An app has no network of its own: no `fetch` reaches anywhere, the runtime's own address included, whether it declares `egress` or not | `apphost.js`: `globalOutbound: null` | [no-network](../conformance/cases/no-network.json) |
| An app has `EGRESS`, `STREAMS` and `SCHEDULE` only if its manifest declares egress, streams and a schedule | `apphost.js` | [bindings-only-when-declared](../conformance/cases/bindings-only-when-declared.json) |
| `utcOffset` gives a moment's offset from UTC in a zone, in seconds, on either side of a change of clocks | `legible-time.js` | [time-utc-offset](../conformance/cases/time-utc-offset.json) |
| `utcOffset` takes `UTC` or a zone the database has, by its own name, links included, and refuses anything else with a `RangeError` | `legible-time.js` | [time-zones](../conformance/cases/time-zones.json) |
| `utcOffset` takes a whole number of seconds from 0001-01-01T00:00:00Z to 9999-12-30T00:00:00Z, and refuses anything else with a `RangeError` | `legible-time.js` | [time-moments](../conformance/cases/time-moments.json) |
| `tzdbVersion` names the database's release, or is `null` | `legible-time.js` | [time-tzdb-version](../conformance/cases/time-tzdb-version.json) |
| A job imports `legible:time`, by name or as a namespace, and gets the answers a request does | `legible-app.js`: `onWorkers` | [time-in-a-job](../conformance/cases/time-in-a-job.json) |
| An app has no `Intl` and no `Temporal`, and the `toLocale` methods throw | `legible-time.js`, which `legible-app.js`: `appModules` loads before the app's code | [no-intl](../conformance/cases/no-intl.json) |
| An app that declares `typst` with a profile the runtime doesn't claim is refused at deploy, saying so, and never runs without its binding | `index.js`: `deployBundle` | [typst-unavailable](../conformance/cases/typst-unavailable.json) |
| An app that declares `nativeApps` with a profile the runtime doesn't claim is refused at deploy, saying so | `manifest.js`: `validateManifest` | [native-apps-unavailable](../conformance/cases/native-apps-unavailable.json) |
| An app calls out only with credentials its manifest names, and only once a signer has set them | `capabilities.js`: `Egress` | [egress-declared-credentials](../conformance/cases/egress-declared-credentials.json) |
| A call out reaches only the host, methods and paths a signer sealed with the credential, within its rate, and only for the apps it names; the app never sees the credential | `egress/server.mjs`, the egress proxy | [egress-rules](../conformance/cases/egress-rules.json) |
| A call's path has no `.` or `..` segment, `//`, backslash, encoded `/`, `\` or `.`, or query in it, and its query carries no `_method`; of the vendor's answer, `set-cookie` never comes back | `egress/server.mjs`, the egress proxy | [egress-request-checks](../conformance/cases/egress-request-checks.json) |
| A call over its credential's rate waits for its turn, up to 30 seconds, before it is refused | `egress/rate.mjs` | [egress-rate-waits](../conformance/cases/egress-rate-waits.json) |
| A credential that mints its token (OAuth client credentials, a GitHub App) has the proxy mint it as § Calling out says, reuse it, and mint again after a vendor `401`; a refused mint is `502`; the address it mints at is refused to a caller; the app never sees the token or the secret | `egress/auth.mjs` | [egress-minted-tokens](../conformance/cases/egress-minted-tokens.json) |
| An app publishes only the streams its manifest declares | `capabilities.js`: `Streams` | [streams-declared](../conformance/cases/streams-declared.json) |
| Every record in a stream is its type and version and passes its schema; a set that doesn't changes nothing | `capabilities.js`, `streams.js` | [streams-checked](../conformance/cases/streams-checked.json) |
| A set never carries one id twice: `replace`, or a writer's append, refuses it and nothing changes | `streams.js`, `registry.js` | [streams-id-once-per-set](../conformance/cases/streams-id-once-per-set.json) |
| Only a signer, in a request other than `GET` or `HEAD`, releases a held set | `capabilities.js`: `Streams.release` | [streams-release-by-signer](../conformance/cases/streams-release-by-signer.json) |
| A set appended through a writer, in parts and in any order, is published at commit exactly as `replace` would publish it, and nothing of it is visible before | [streams-writer-commit](../conformance/cases/streams-writer-commit.json) |
| A refused append (a record that fails, an id appended twice) or a refused commit (an id another stream holds) changes nothing, and the writer is done | [streams-writer-refused](../conformance/cases/streams-writer-refused.json) |
| Writers are separate: one never committed publishes nothing, and each commit replaces the set whole | [streams-writer-separate](../conformance/cases/streams-writer-separate.json) |
| A writer the app's instance keeps takes appends and its commit in a later request | [streams-writer-later](../conformance/cases/streams-writer-later.json) |
| A writer refuses an append of more than 10,000 records and a set that grows past `replace`'s limits, each ending it and changing nothing; `begin` refuses options as `replace` does | [streams-writer-limits](../conformance/cases/streams-writer-limits.json) |
| A writer's set that shrinks past `minRatio` is held, as `replace`'s would be | [streams-writer-held](../conformance/cases/streams-writer-held.json) |
| `replace` answers with the set's count and its record-set SHA-256, and says when the set is unchanged | `capabilities.js`, `registry.js` | [streams-replace-result](../conformance/cases/streams-replace-result.json) |
| `read` gives the current set's records a page at a time, in the set's order (ids compared as UTF-8 bytes) | `capabilities.js`: `Streams.read`, `registry.js`: `readStream` | [streams-read](../conformance/cases/streams-read.json) |
| `readHeld` gives the held set's records the same way, and none when nothing is held | `capabilities.js`: `Streams.readHeld`, `registry.js`: `readStream` | [streams-read-held](../conformance/cases/streams-read-held.json) |
| A stream's `status` before its first set is `{ asOf: null, count: null, held: null }` | `registry.js`: `streamStatus` | [streams-status-before-first-set](../conformance/cases/streams-status-before-first-set.json) |
| A set that shrinks past `minRatio` is held, not published, until a signer releases it by its hash; publishing the current set again drops it | `registry.js`: `#putStream`, `releaseStream` | [streams-hold-and-release](../conformance/cases/streams-hold-and-release.json) |
| Two streams of one type never carry the same id, so the feed never carries one record twice | `registry.js`: `#idClash`, on replace and release | [streams-ids-unique](../conformance/cases/streams-ids-unique.json) |
| No two different things get one stream id in the host's feed: a deploy that would give an app's stream the id of another stream, or of a type of records, is refused | `feed.js`, checked in `Registry.deploy` | [feed-ids-at-deploy](../conformance/cases/feed-ids-at-deploy.json) |
| A scheduled run can't sign | no actor token outside a person's request, and none that outlives its request | [scheduled-cannot-sign](../conformance/cases/scheduled-cannot-sign.json) |
| A job runs apart from the app: with the run's times and its env only, and no `ctx`; the app's requests are answered while it runs, by the app's own instance | `apphost.js`: `runScheduled`, a Worker of its own under `job.js`'s wrapper | [job-runs-apart](../conformance/cases/job-runs-apart.json) |
| `SCHEDULE.status` gives an app its schedule's interval, next run, a run under way, and the last success and error | `capabilities.js`: `Schedule`, `registry.js`: `scheduleOf` | [schedule-status](../conformance/cases/schedule-status.json) |
| A deploy refuses a manifest that declares a name the runtime keeps for itself: the id `host`, or the type `org.legibleapps.app-approval` or `org.legibleapps.publisher-trust` in `records.emit` | `manifest.js`: `validateManifest`, `util.js`: `PLATFORM_APP_ID` | [emit-reserved-types](../conformance/cases/emit-reserved-types.json), [reserved-app-ids](../conformance/cases/reserved-app-ids.json) |
| A scheduled run is a job: a deploy refuses a module whose `App` has `scheduled()`, and a schedule with no job | `index.js`: `deployBundle`, `job.js`: `handlersOf` | [scheduled-is-a-job](../conformance/cases/scheduled-is-a-job.json) |
| `STATE` keeps JSON values, lists them by prefix in key order, and refuses a value with no JSON, a key out of bounds and more than 1 MiB in all | `apphost.js`: `statePut` and the rest, `capabilities.js`: `State` | [state-json](../conformance/cases/state-json.json) |
| A request that runs too long is stopped at the CPU limit, not long after it, with a `500`, and the app keeps serving | `apphost.js`: `limits.cpuMs`, capped | [cpu-limit](../conformance/cases/cpu-limit.json) |
| `ctx.storage.kv` keeps JSON values as they were put, and lists keys in ascending UTF-8 byte order with `prefix`, `start`, `end`, `limit` and `reverse` | the Durable Object runtime (celld) | [storage-kv](../conformance/cases/storage-kv.json) |
| `transactionSync` commits what its function writes, or nothing if it throws or the CPU limit stops it | the Durable Object runtime; `apphost.js`, which gives the app a new instance after a stop | [storage-transaction](../conformance/cases/storage-transaction.json), [storage-transaction-cpu-stop](../conformance/cases/storage-transaction-cpu-stop.json) |
| Several statements give the last one's cursor; `rowsWritten` counts writes only; `kv.list`'s options apply together; a `transactionSync` inside another is a savepoint | the Durable Object runtime | [storage-details](../conformance/cases/storage-details.json) |
| An SQL cursor gives rows as objects, one row, raw arrays, column names and rows written | the Durable Object runtime | [storage-cursor](../conformance/cases/storage-cursor.json) |
| An app's SQL can't control transactions, attach other databases, vacuum, load extensions or change the database's settings | the Durable Object runtime's SQL authorizer | [storage-sql-refused](../conformance/cases/storage-sql-refused.json) |
| An app's SQL can neither read nor write the runtime's `_cf_` tables, nor make one | the Durable Object runtime's SQL authorizer | [storage-sql-runtime-tables](../conformance/cases/storage-sql-runtime-tables.json) |
| An app's SQL can't write the database's schema table, or the tables SQLite keeps for a virtual table (an FTS5 index's, where the runtime has FTS5): it changes them only through DDL and the virtual table | the schema table: the Durable Object runtime (celld). A virtual table's tables: SQLite's defensive mode, which celld doesn't set yet, so the reference runtime fails that half of the case (§ Known gaps) | [storage-sql-schema](../conformance/cases/storage-sql-schema.json) |
| `blockConcurrencyWhile` in the constructor settles before any request reaches the app | the Durable Object runtime | [storage-block-concurrency](../conformance/cases/storage-block-concurrency.json) |
| While one request to an app awaits, another may run; between two writes with no `await` between them, none does | the Durable Object runtime (celld) | [requests-interleave-at-await](../conformance/cases/requests-interleave-at-await.json), [writes-without-await-together](../conformance/cases/writes-without-await-together.json) |
| The CPU limit counts time spent running the app's code, not time spent waiting | celld's `limits.cpuMs` | [cpu-time-not-waiting](../conformance/cases/cpu-time-not-waiting.json) |
| An app reads only the record types its manifest declares | `capabilities.js`: `Records.list` | [read-declared-types](../conformance/cases/read-declared-types.json) |
| A record emitted with a key replaces the record of its type (any version) with that key | `records.js`, `registry.js`: `appendRecord` | [records-keyed](../conformance/cases/records-keyed.json) |
| An app removes a record only as a person using it, in a request other than `GET` or `HEAD`, with the grant and tier emitting it needs | `capabilities.js`: `Records.remove` | [records-remove](../conformance/cases/records-remove.json) |
| `get` reads one record by type and key, only of a type the app may read | `capabilities.js`: `Records.get` | [records-get](../conformance/cases/records-get.json) |
| An app's fields are an object of at most 256 KiB of JSON, kept as `JSON.stringify` has it | `records.js`: `emitRecord` | [records-body](../conformance/cases/records-body.json) |
| A record is a Legible Record: the runtime writes its `$type`, `version`, `id`, `produced_by`, `source`, its stamped fields and its signature, and `seq` stays outside it | `records.js`: `emitRecord` | [records-shape](../conformance/cases/records-shape.json) |
| A stamped `actor` field is whoever last wrote the record, and a stamped `author` field keeps whoever created it | `records.js`: `emitRecord` | [records-stamps](../conformance/cases/records-stamps.json) |
| An app's value for a field the runtime writes is refused | `records.js`: `emitRecord` | [records-host-fields](../conformance/cases/records-host-fields.json) |
| A record that fails its type's schema is refused, naming the field | `records.js`: `emitRecord` | [records-schema](../conformance/cases/records-schema.json) |
| A deploy refuses a record type with no schema, or one whose schema stamps a field the runtime can't fill | `manifest.js`: `validateManifest` | [records-deploy-refused](../conformance/cases/records-deploy-refused.json) |
| `list` takes only whole-number `after` and `limit` and a string `actorSub`, and returns at most `limit` records | `capabilities.js`: `Records.list` | [records-list-options](../conformance/cases/records-list-options.json) |
| An intent's ops are applied all or none: a refusal, naming the op that failed, changes nothing; a remove of a key with no record, a malformed guard, no ops, and a record that fails its schema are refused | `records.js`: `applyRecords`, `registry.js`: `#applyIntent` | [records-apply-whole](../conformance/cases/records-apply-whole.json) |
| An app applies only the intents its manifest declares (and `emit` and `remove`), each writing only the types and operations it declares, refused before any guard is read | `records.js`: `applyRecords`, `registry.js`: `#applyIntent` | [records-apply-undeclared](../conformance/cases/records-apply-undeclared.json) |
| An intent is applied only in a request other than `GET` or `HEAD`, for a person at its tier or above; under `emit`, each type keeps its own tier | `capabilities.js`: `Records.apply`, `records.js`: `applyRecords` | [records-apply-tier](../conformance/cases/records-apply-tier.json) |
| An intent sent again with an `id` already applied, the same name and the same ops, is answered again with `replayed: true` and writes nothing; with another name or other ops it is refused | `registry.js`: `#applyIntent` | [records-apply-replay](../conformance/cases/records-apply-replay.json) |
| A write guarded on a content hash, or on a key having no record, is refused `conflict` once the record has changed: of two people saving from the same read, the second is refused | `registry.js`: `#applyIntent` | [records-apply-conflict](../conformance/cases/records-apply-conflict.json) |
| A file an intent's put names by `sha256` is kept with the intent and read back by `file` as the same bytes; a record may name a file it doesn't carry, and `file` gives `null` for it and for a hash no readable record names | *not yet built* | [records-apply-files](../conformance/cases/records-apply-files.json) |
| A file no put of the intent names, a file over 25 MiB, more than 40 MiB of files, and `files` that isn't a list of byte arrays are refused, and nothing is applied | *not yet built* | [records-apply-files-refused](../conformance/cases/records-apply-files-refused.json) |
| An intent sent again with its `id` and other files is refused; with the same files it is answered again | *not yet built* | [records-apply-files-replay](../conformance/cases/records-apply-files-replay.json) |
| `get` and `list` give each record's content hash as `sha256`, and a guard on it holds until the record changes | `registry.js`: `getRecord`, `listRecords` | [records-hash](../conformance/cases/records-hash.json) |
| An app emits only the types its manifest declares, and each only for a person at that type's tier or above | `records.js`: `emitRecord` | [emit-declared-types](../conformance/cases/emit-declared-types.json), [emit-tier](../conformance/cases/emit-tier.json) |
| A record is signed only in a request other than `GET` or `HEAD`, and only as the person making it | `index.js`: the actor token is minted only then; `capabilities.js`: `Records.emit` | [sign-only-on-non-get](../conformance/cases/sign-only-on-non-get.json) |
| An actor token signs only for the app it was given to | `capabilities.js`: the sealed token's `app` | [actor-token-bound-to-app](../conformance/cases/actor-token-bound-to-app.json) |
| An actor token signs only while the request it came with is being answered: an app can't keep it to sign later, from a later request, a job or a socket | `index.js` (opened and closed around the app's answer), `capabilities.js`: `liveActor` | [actor-token-ends-with-request](../conformance/cases/actor-token-ends-with-request.json), [scheduled-cannot-sign](../conformance/cases/scheduled-cannot-sign.json) |
| An actor token lasts at most five minutes, even while its request runs | `index.js`, `capabilities.js`: the sealed token's `exp` | *not yet a case* |
| Identity comes from the runtime: no `legible-*` header a browser sends reaches an app | `index.js`: headers rebuilt per request | [identity-from-host](../conformance/cases/identity-from-host.json) |
| An app never sees a session cookie or an `Authorization` header | `index.js` | [no-credentials-to-app](../conformance/cases/no-credentials-to-app.json) |
| An app can't set a cookie | `index.js`: `withAppPolicy` drops `Set-Cookie` | [no-cookies-from-app](../conformance/cases/no-cookies-from-app.json) |
| An app without files runs no script, loads nothing from another host, and can't be framed. Every response carries `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'` | `index.js`: `policyFor`, `withAppPolicy` | [csp-without-files](../conformance/cases/csp-without-files.json), [browser-no-script-without-files](../conformance/cases/browser-no-script-without-files.json) |
| An app with files runs only the script in its own files, loads and calls nothing from another host, and can't be framed. Every response carries `default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`, and `X-Content-Type-Options: nosniff` | `index.js`: `policyFor`, `withAppPolicy`, `fileResponse` | [csp-with-files](../conformance/cases/csp-with-files.json), [browser-script-sources](../conformance/cases/browser-script-sources.json) |
| An app's `fetch` can't answer with script: an answer with a JavaScript content type is replaced by a `500`, and every answer carries `X-Content-Type-Options: nosniff`, so a browser won't run one of another type as script | `index.js`: `withAppPolicy` | [no-script-from-fetch](../conformance/cases/no-script-from-fetch.json), [browser-script-sources](../conformance/cases/browser-script-sources.json) |
| An app's exception doesn't reach the person: the runtime answers `500` with its own words, and the app's message and stack go to the host's log only. The app keeps answering | `index.js`: `APP_ERROR` | [app-errors-stay-private](../conformance/cases/app-errors-stay-private.json) |
| An app's files are served by path, `.` and `..` resolved; `/` and a path that names no file and has no extension get the fallback; anything under `/api/`, or with an extension and no file, goes to the app | `index.js`: `fileFor` | [files-and-fallback](../conformance/cases/files-and-fallback.json) |
| Following a link out of an app doesn't tell the other site where the person came from: every response carries `Referrer-Policy: same-origin`, which sends no referrer to any other site (not `no-referrer`: under it a browser sends `Origin: null` on a form's `POST`, and the app's own forms would be refused) | `index.js`: `withAppPolicy`, `fileResponse` | [no-referrer](../conformance/cases/no-referrer.json) |
| A form on an app's own page posts to the app from a real browser: the browser sends the app's origin, and the write is let through | `index.js`: `APP_REFERRER_POLICY`, `sameOrigin` | [browser-form-posts](../conformance/cases/browser-form-posts.json) |
| Every response on an app's hostname carries the app's policies, the runtime's own (a sign-in redirect, a refusal, a stopped request) included, and an app's own values for them are replaced | `index.js`: `withHostPolicy` | [policies-on-every-answer](../conformance/cases/policies-on-every-answer.json) |
| A request other than `GET` or `HEAD` reaches an app only from that app's own pages | `index.js`: `sameOrigin` | [same-origin-writes](../conformance/cases/same-origin-writes.json) |
| A WebSocket to an app opens only from that app's own pages | `index.js`: an upgrade is checked like a write | [websocket-same-origin](../conformance/cases/websocket-same-origin.json) |
| Nobody reaches an app without signing in at it | `index.js`, `auth.js`: the app session exchange | [sign-in-required](../conformance/cases/sign-in-required.json) |
| A session at one app, or at the host, is not a session at another app | `auth.js`: a cookie per hostname | [session-per-app](../conformance/cases/session-per-app.json) |
| Signing out at the host ends every session the person had, at the host and at every app: one made before it opens nothing after, and nobody else's is touched | `auth.js`: a person's sign-out time, checked wherever a session is opened | [sign-out-ends-sessions](../conformance/cases/sign-out-ends-sessions.json) |
| Everything under an app's hostname is the app's but `/_legible/session`, `/auth/logout`, `/_legible/native/` and `/favicon.ico` (a person's `GET` or `HEAD`), which the runtime answers: the host's API and its sign-in pages aren't there | `index.js`: routing by hostname | [app-owns-its-hostname](../conformance/cases/app-owns-its-hostname.json) |
| A hostname whose label is no installed app's gets `404` | `index.js`: routing by hostname | [unknown-app-label](../conformance/cases/unknown-app-label.json) |
| `/favicon.ico` on an app's hostname is the app's icon: its own `favicon.ico`, else its `icon`, else the host's image; an icon that can't be used is ignored, never refused | outposts `platform/src/index.js` (`appHostResponse`, `faviconResponse`) and `platform/src/icons.js` (`iconImage`) | [favicon-generated](../conformance/cases/favicon-generated.json), [favicon-icon](../conformance/cases/favicon-icon.json), [favicon-emoji](../conformance/cases/favicon-emoji.json), [favicon-own-file](../conformance/cases/favicon-own-file.json), [icon-emoji-only-one](../conformance/cases/icon-emoji-only-one.json), [icon-ignored-when-bad](../conformance/cases/icon-ignored-when-bad.json) |

Some of these the reference runtime also checks more broadly, in its own
tests.

## Known gaps

What the runtime doesn't guarantee yet, said as plainly as what it does:

- **Navigation.** A page can send a person to any site, with data in the
  URL: a link, a `<meta http-equiv="refresh">`, or `location =` in an app with
  files. CSP has nothing to stop it. Declared link destinations, enforced for
  apps without files by rewriting their HTML, are designed but not yet part of
  this page.
- **The Workers API subset** an app may use isn't defined or checked yet.
  [workers-api.md](workers-api.md) is a first draft: what the apps in this
  repository use today.
- **No conformance case yet** for an actor token's expiry (a case would
  wait five minutes, or need the lifetime shortened for tests).
  `npm run conformance` lists each guarantee without a case as a TODO.
- **What survives a crash** isn't promised here: writes with no `await`
  between them surviving one together, and an answered write surviving at
  all, are the runtime profile
  [`durability/1`](runtime-profiles.md#durability1), which a runtime that
  keeps them claims.
- **Per-call logging** of calls that send client data out, which an AI app's
  model credential would (apps from catalogs § AI apps). Today a call out is
  counted, not logged.
- **No storage limit** on an app's database, and **no memory limit** an app
  may rely on: celld's are per process, not per app. A runtime that stops
  one app at its own limit claims
  [`memory-limit/1`](runtime-profiles.md#memory-limit1).
- **Writes to a virtual table's own tables on celld.** The reference
  runtime's SQLite isn't in defensive mode, which is set where the database
  is opened, in celld and not in the platform: an app there can write its
  own FTS5 index's tables, and `storage-sql-schema` fails on that half. The
  Rust runtime refuses them.
- **WebSockets beyond the handshake and `webSocketMessage`:** binary
  messages, `webSocketClose` and `webSocketError`, and what happens to open
  sockets at a new version aren't cases yet. On celld, a socket stays open
  until the next request or run reaches the new version.

## Changing the contract

- **A change that an existing app or runtime can't follow raises the
  version:** removing or renaming anything above, narrowing what an app may
  rely on, or a guarantee a passing runtime would now fail. A release says
  which version it needs.
- **Adding to it doesn't:** a new optional manifest field, a new binding, a
  new guarantee with its cases, or closing a known gap.
- **Nor does keeping a name for the runtime:** the names the runtime keeps
  for itself, `app-approval/v<n>`, `publisher-trust/v<n>` and the id `host`, were never an app's to
  rely on, so reserving them doesn't raise the version.
- **Nor does fixing a contradiction in it:** `Referrer-Policy: no-referrer`
  made a browser send `Origin: null` on a form's `POST`, which the
  same-origin guarantee refuses, so no app's form worked in a browser. The
  header is now `same-origin`, which still sends no referrer to any other
  site. A runtime that sent `no-referrer` broke an app's forms, so no app
  relied on it.
- **Nor does taking away what was never promised:** `Intl`, `Temporal` and
  the `toLocale` methods were celld's, never the contract's (the Workers API
  an app may use is a known gap, below), and an engine without them gave
  other answers. § Time now says an app has none.
- **Nor does a security correction to signing out:** § A request said a
  person's sessions at other apps lasted until they expired, so signing out
  left them open. No app could rely on that (an app never sees a session),
  and nobody signing out meant it. Signing out at the host now ends every
  session the person had. This corrects the earlier wording; the version
  stays 2.
- Each change comes with its cases, run against the code before the change
  to see them fail.

**Version 2** made records Legible Records (§ Records): `emit` takes a type
identifier and the type's own fields, the manifest's `records` name a
version and a schema, the runtime writes the platform fields, stamped fields
and signature, and `get` and `list` return `{ record, key, seq }`. A release
for version 1 is refused. The host's own records moved with them, to
`org.legibleapps.app-approval` and `org.legibleapps.publisher-trust`.

`icon` and `/favicon.ico` were added without a new version.

So were intents (§ Intents): `apply`, the manifest's `intents`, and the
content hash `get` and `list` give as `sha256`. They add a method, an
optional manifest field and a member of an answer, and narrow nothing an
app relied on: `emit` and `remove` answer as before, and an app that
declares no intents is unchanged. `emit`'s one new refusal, `conflict`,
keeps what § Records already said, that a stamped `author` keeps whoever
created the record: two `emit`s racing on one key would otherwise each
have stamped itself.

So were files (§ Intents, Files): `apply`'s optional `files`, a member
of its answer, and the `file` method. An app that gives no files is
unchanged.

Coming next, each in the change that builds it: the host's feed, and
declared link destinations (`links`).
