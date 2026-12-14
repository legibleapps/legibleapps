# Runtime profiles

**Part of Legible Apps, a draft** (see the [app contract](app-contract.md)).
In these pages a **host** is what runs apps and keeps an identity: a
hostname, a key set, its signers and its records. A **runtime** is the
software a host runs, which the conformance cases test. A **node** is the
machine a host runs on, which can be lost and replaced (`node-loss/1`).

What a runtime may promise beyond the [app contract](app-contract.md), each
as a named profile it either claims in full or doesn't claim at all.

The app contract is what an app may rely on, so every runtime has to keep
all of it. A profile is a promise to whoever runs the host, or to the
people whose work is on it: that one app can't take the others down, that
what happened is logged, that a write survives a crash. An app never codes
against a profile, and a runtime that doesn't claim one still runs every
app, with two exceptions: [`typst/1`](#typst1) gives an app a binding,
`TYPST` (app contract § Rendering), and [`native-apps/1`](#native-apps1)
gives it `NATIVE_APPS` and callers that aren't people (§ Native apps). An
app that names either is refused where it isn't claimed.

Each guarantee here names the [conformance](../conformance/README.md) cases
that check it, as the app contract's do, and `test/contract.test.mjs`
holds the two in step.

## Claiming a profile

- **A runtime claims a profile whole,** by its name and version
  (`memory-limit/1`). There is no claiming part of one. A runtime that keeps
  only some of a profile's guarantees doesn't claim it.
- **Some profiles take parameters,** numbers the runtime declares when it
  claims them (`memoryMb`). The guarantees are stated in terms of them, and
  the cases check against the values declared, so a runtime is held to what
  it says, not to one number for every runtime.
- **A profile may need another,** and says so in a sentence of its section
  ("Claimed only with `memory-limit/1`"). Claiming it without the other
  fails the run.
- **A conformance run reports a profile three ways:** claimed and passed,
  claimed and failed, or *not claimed*. A case of a profile the runtime
  doesn't claim is reported as not claimed, never as passed. A case of a
  claimed profile that the adapter can't drive fails: claiming a profile
  includes letting the cases check it.
- **A profile's version rises** on any change a runtime that claims it
  could fail: a new guarantee, a narrower one, a parameter's meaning.
  Adding a new profile changes no other.

An adapter says what its runtime claims (conformance/README.md, § An
adapter):

```js
profiles: { "memory-limit/1": { memoryMb: 128 } }
```

## Claimed by the reference runtime

| Runtime | Profiles |
|---|---|
| The reference runtime, on celld | `access-log/1`, with `retentionDays` 365; `journal/1`, with `retentionDays` 30; `releases/1`; `cli-sign-in/1`; `cli-deploy/1` (`POST /api/apps` takes the bundle and its files whole, at most 40 MiB, room for one file at the contract's 25 MiB limit, base64; a deploy refused after it wrote a file deletes the files it wrote that nothing else names); `durability/1` (a crash is celld killed outright and started again on its state); `node-loss/1`, with `lossSeconds` 0 (celld answers a write once its bucket has it); `sealed-secrets/1` (secrets sealed by the CLI to the host's sealing key, opened on the node only by the signer, for the egress proxy's call or one token request: `docs/architecture.md` § Sealed values). Not `memory-limit/1`: celld has no memory limit per app, only for its whole process. `CELLD_V8_HEAP_LIMIT_MB` is one value for every isolate, and set to 256 under the reference runtime in development it stopped no app holding more. So not `streams-bounded/1` either, which needs `memory-limit/1`, though its writer is built for it. Not `offnode-encrypted/1`: celld puts plain SQLite pages and logs in the bucket. Through an encrypting S3 proxy (`rclone serve s3` over `crypt`) it deployed, ran and restored, but the proxy checks a conditional write and then makes a plain one, so two writers both won a new lease 13 times in 20; encryption for celld has to keep its conditional writes. Not `typst/1`: a renderer in celld's process cost it about 300 MiB more, 420 at its peak, with a CPU limit only through `LOADER`, which takes the module as bytes (`outposts/proto/typst`); the Rust runtime is where it goes |

## memory-limit/1

One app holding too much memory is stopped, and only that app: its next
request is served, and no other app notices.

What counts is everything the app's code holds, in the app's instance or
in a run of its job: JavaScript objects and `ArrayBuffer`s alike. The
runtime's own memory doesn't count against the app.

### Parameters

| Parameter | Meaning |
|---|---|
| `memoryMb` | The limit, in MiB, on what one instance of an app, and one run of a job, may hold. A whole number from 1 |

### Guarantees

| Guarantee | Cases |
|---|---|
| A request that holds more than `memoryMb`, in objects or in `ArrayBuffer`s, is stopped with an error before it holds twice it, promptly, and the app's next request is served | [memory-limit-request](../conformance/cases/memory-limit-request.json) |
| The limit is the app's: a request holding half of `memoryMb` is answered, and still is after another was stopped, which held nothing afterwards | [memory-limit-within](../conformance/cases/memory-limit-within.json) |
| An app stopped at its limit takes no other app with it: another app answers at once, while it goes over and after | [memory-limit-others](../conformance/cases/memory-limit-others.json) |
| A `transactionSync` stopped at the limit commits nothing | [memory-limit-transaction](../conformance/cases/memory-limit-transaction.json) |
| A job that holds more than `memoryMb` is stopped before it holds twice it, and the app's requests are still answered | [memory-limit-job](../conformance/cases/memory-limit-job.json) |

The cases hold memory quickly, one MiB at a time with every page written,
so a runtime that notices late, or counts only the JavaScript heap, fails
them. Holding half the limit has to be answered within a second, so that a
stop at twice it is the memory limit and not the CPU limit.

## access-log/1

Who reached what on the host, kept by the host for the people whose
data is on it: each person's requests to apps, the records they replaced or
removed, their sign-ins, and every read of the log itself. A native app's
requests ([`native-apps/1`](#native-apps1)) are not a person's, and this
profile doesn't promise them; a runtime that claims both logs at least each
enrollment and each refused request, as below. An entry says who
and what, never what was in it: no record's contents, no query string, no
request body, no cookie or credential.

### Parameters

| Parameter | Meaning |
|---|---|
| `retentionDays` | How long an entry is kept at least, in days, after it was last added to. A whole number from 1 |

### The export

`GET /api/access-log` on the host's own hostname, for a signer. It
answers `{ "entries": [...], "next": <seq or null> }`: entries oldest first,
`next` the last one's `seq`, to pass as `after` for the next page. A
runtime may give `null` for a page shorter than `limit`, or the last `seq`
anyway; either way, a page after the last entry is empty.

| Query | Meaning |
|---|---|
| `after` | Entries after this `seq`. A sequence number; anything else is refused with `400` |
| `limit` | At most this many entries, 1 to 1,000. Absent, as many as the runtime chooses (at least one); over 1,000, a runtime may refuse with `400` or give 1,000 |
| `since` | Only entries last added to within this long: a whole number and `d`, `h` or `m` (`30d`, `12h`, `15m`). Anything else is refused with `400` |
| `kind` | Only entries of this kind. Given more than once, of any of them |

Each entry has at least these fields, and may have more:

| Field | Holds |
|---|---|
| `seq` | A whole number, larger for each new entry |
| `kind` | `sign-in`, `sign-in-failed`, `sign-out`, `request`, `record`, `export`, `admin` or `note`; and, on a runtime that claims `native-apps/1`, `enroll` (a native app enrolled), `enroll-failed` (an enrollment refused) and `native-refused` (a native app's request refused) |
| `who` | The person: an object with at least their `sub`, and perhaps more of who they are (an `iss`, a `name`, a `tier`); `null` for nobody (a failed sign-in, a native app's request, an enrollment by token) |
| `app` | The app's id, or `null` |
| `method`, `path`, `status` | The request's method, its path without the query string, and the status it was answered with; `null` where there was no request of the person's (a record change is made by the app) |
| `note` | For `record`, `replaced <type>:<key>` or `removed <type>:<key>`, the type's identifier (`example.probe.note`); for `enroll`, the native app's id and how it enrolled (`na_… via token Jamf`); for `native-refused`, the native app's id if it gave a known one, and why; otherwise text the kind defines, or `null` |
| `count`, `first_at`, `last_at` | How many times this entry happened, and when first and last (ISO 8601). A runtime may fold a repeated read (the same person, app, method, path and status) into one entry and count it, over a window of its own choosing; it never folds a write |

An entry is in the export within five seconds of the request that made it
being answered.

### Guarantees

| Guarantee | Cases |
|---|---|
| A request to an app is an entry: who, the app, the method, the path and the status; never the query string or the body | [access-log-requests](../conformance/cases/access-log-requests.json) |
| A replaced or removed record is an entry: who, the app, and the record's type and key; never its contents | [access-log-records](../conformance/cases/access-log-records.json) |
| Signing in is an entry naming the person | [access-log-sign-in](../conformance/cases/access-log-sign-in.json) |
| A failed sign-in is an entry, naming nobody | *not yet a case* |
| Reading the log is itself an entry, an `export` | [access-log-export-logged](../conformance/cases/access-log-export-logged.json) |
| Only a signer reads the log through the export | [access-log-signers-only](../conformance/cases/access-log-signers-only.json) |
| The export is as above: pages by `after` and `limit`, filters by `kind` and `since`, refuses a cursor or a duration it can't read, and each entry has the fields above | [access-log-export-form](../conformance/cases/access-log-export-form.json) |
| An entry is kept at least `retentionDays` | *not yet a case* |
| A failed write to the log never fails the request that made it | *not yet a case* |

A failed sign-in has no case because how a person signs in is each
runtime's own; retention, because a case can't wait a year, and a failed
write, because a case can't make one. Each needs something from the adapter
that no adapter has yet: a sign-in it can make fail, a clock it can move, a
write it can make fail.

The cases sign people in the way the adapter does (the reference runtime in development: dev
sign-in), so that sign-in has to be one the runtime logs.

## journal/1

Every change to the host's records, kept with its content and who made
it, for a fixed time: a promise to the people whose work is on the host.
Each applied intent (app contract § Intents) is an entry in one log, which
a reader can follow and verify, and take a copy of before it is gone. The
host still publishes current state; the journal is a window of recent
history.

An entry is a Legible Record of type `org.legiblerecords.intent` v1
([Legible Records § Intents](https://github.com/legiblerecords/spec/blob/main/spec/intents.md)),
so its fields, its signature and its chain are the spec's. A record's
contents can't yet be redacted from the journal; a later version adds
that.

### Parameters

| Parameter | Meaning |
|---|---|
| `retentionDays` | How long an entry is kept at least, in days, after it was written. A whole number from 1 |

### Entries

Every intent the runtime applies is one entry: an app's `apply`, its
`emit` and its `remove` (the reserved intents), and the host's own record
writes (app contract § The host's own records). The entry is written with
the intent's records, in the same write, or neither is: an intent the
runtime can't sign an entry for isn't applied. So once an intent is
answered, its entry is in the journal; an intent refused leaves none, and
so does a `remove` that finds no record, which changes nothing.

The host is the entries' one producer, whichever app's intent it is:

| Field | Holds |
|---|---|
| `produced_by` | `{ "app": "host", "output": "<app id>" }`; `output` is `"host"` for the host's own intents |
| `source` | `{ "system": "legible-app", "refs": ["<host id>"], "as_of": "<when it was applied>" }`, as a record's |
| `id` | `<intent id>-<app id>`: the id `apply` answered with, a hyphen, and the app's id; an app id that isn't lowercase letters and digits in words joined by single hyphens stands as the first 16 hex characters of its SHA-256. The host's own intents end `-host` |
| `name`, `label` | The intent's name (`emit` and `remove` for those) and, for one the manifest declares, its label. The host's own intents' names are the runtime's |
| `actor` | `person`, the person whose actor token applied it, as a stamped `personMatch` field has them (app contract § Records); and `role`, their tier |
| `at` | When it was applied |
| `group` | The `group` `apply` was given, if any |
| `ops` | One for each of the intent's ops, in order: `put` or `remove`, its `record` `{ type, key }` and, on a put, `sha256`, the record's content hash; and `previous`, the content hash of the record it replaced or removed, absent when a put created it |
| `log` | `seq`, one more than the entry before it, across the whole host; `prev`, that entry's content hash taken with every op's `body` left out (Legible Records § The log), absent from the first entry; and `generation` |
| `sig` | The host's signature, by a key in its key set at `/.well-known/legible-records/keys.json`, under the `intent` context: `ml-dsa-65` over `legible-records/v1 intent\n` and the entry's canonical line without `sig` and without any op's `body` (Legible Records § Signing). `publisher` is the host's hostname |

Each put's **body** is the record as kept: its canonical line and `\n`,
whose content hash is the op's `sha256`. The entry is signed and chained
without it, and served with it (§ Reading the journal).

An intent's **files** (app contract § Intents, Files) are kept with its
entry, by SHA-256. The entry names none of them: each is named by a record
one of its puts wrote, so the put's content hash, which the entry signs,
covers the file. The entry is served with the list of its files, and each
file on its own (§ Reading the journal).

`generation` stays the same across a restart and a crash. It may change
only when the host is rebuilt from an off-node copy ([`node-loss/1`](#node-loss1)),
as Legible Records § The log says a producer's does when it restores its
log; the numbering then goes on from the entry restored.

### Retention

An entry is readable for at least `retentionDays` after it was written,
and the bodies of its puts and its files with it. A runtime may delete it after that,
oldest first, never one in the middle. Its number is never given again:
`seq` keeps counting when every entry has gone, so a reader that comes
back too late sees by number exactly what it missed. Nobody's reading, or
not reading, keeps an entry longer or deletes it sooner.

### Reading the journal

`GET /api/journal` on the host's own hostname. It answers
`{ "entries": [...], "bodies": {...}, "files": {...}, "oldest": <seq or null>, "newest": <seq>, "generation": "<generation>" }`:

| Member | Holds |
|---|---|
| `entries` | The entries after `after`, oldest first, at most `limit`. Each put has a `body`, an attachment: `{ "sha256": "<SHA-256 of the body's bytes>", "name": "<key>.json", "media_type": "application/json" }` |
| `bodies` | Each body on the page, by the SHA-256 of its bytes, as text |
| `files` | For each entry on the page whose intent gave files, by its `seq` (as text): the files' SHA-256s, in the order given. Each is named by a member `sha256` in one of that entry's bodies. Absent, or empty, when no entry on the page gave any |
| `oldest` | The smallest `seq` held, or `null` when none is |
| `newest` | The last `seq` written, held or not; `0` when none ever was |
| `generation` | The log's generation now |

| Query | Meaning |
|---|---|
| `after` | Entries after this `seq`. A whole number from 0; absent, 0. Anything else is refused with `400` |
| `limit` | At most this many entries, 1 to 1,000; absent, 100. Anything else is refused with `400`. A runtime may end a page sooner, for the size of its bodies, but a page holds at least one entry when any is held after `after` |
| `wait` | Seconds to hold the request, 0 to 60; absent, 0. Anything else is refused with `400`. When no entry is held after `after`, the request is answered as soon as one is written, or when the wait ends |

A page after `newest` is empty. A reader follows the log by passing the
last `seq` it read as `after`.

`GET /api/journal/files/<sha256>` answers a file's bytes, as
`application/octet-stream`, while an entry held lists it; `404` otherwise,
and for a `<sha256>` that isn't 64 lowercase hex characters. Whoever may
read the journal may read its files, and nobody else (below). A page
names a file by hash and holds none, so a page stays small whatever an
intent carried.

**Who reads it:** a signer, or a reader credential a signer makes. A
person below a signer, or nobody, gets `401`.

| Request | Answer |
|---|---|
| `POST /api/journal/readers`, JSON `{ name }` | For a signer: `201` and `{ name, token }`, the token `journal.<secret>`. `name` is lowercase letters, digits and hyphens, starting with a letter, at most 40 characters; anything else `400`, and a name in use `409`. The token is shown this once |
| `GET /api/journal/readers` | For a signer: the readers, `[{ name, … }]`, never their tokens |
| `DELETE /api/journal/readers/<name>` | For a signer: `200`, and the reader's token stops working; `404` for no such reader |

A reader sends its token as `Authorization: Bearer <token>`; the token is
`journal.` and a secret of the runtime's own. It reads `GET /api/journal`
and its files, and nothing else: any other request under `/api/` on the host's hostname
that carries it is answered as it would be with no credential, `401` where
a signer is needed. A read of the journal that carries it with an
`Origin`, a `Cookie` or a `Sec-Fetch-Site` header is refused with `403`: a
reader is a program, never a page.

On a runtime that also claims [`access-log/1`](#access-log1), each read of
the journal is an access-log entry: an `export`, with the path
`/api/journal`, naming the signer (nobody, for a reader credential). The
host's own reading for its archive (`archive/1`) is the one read that
isn't: it reads every minute and passes nothing on itself, and what the
archive gives people is logged, as its exports are.

### Guarantees

| Guarantee | Cases |
|---|---|
| An app's `apply`, `emit` and `remove` are each one entry, in the order applied, numbered one apart: produced by `host` for the app's id, its `id` the intent's and the app's, its `name`, the person and their tier as `actor`, and an op for each op with the record's type, key, content hash and `previous` | [journal-entries](../conformance/cases/journal-entries.json) |
| Each put's body is the record as kept: its bytes' SHA-256 is its attachment's, and its content hash the op's | [journal-entries](../conformance/cases/journal-entries.json) |
| An intent's files are listed with its entry, each named by one of its bodies, and served by hash to a reader of the journal and nobody else | [journal-files](../conformance/cases/journal-files.json) |
| A record the host writes itself is an entry too, its `output` `host` | [journal-host-writes](../conformance/cases/journal-host-writes.json) |
| An intent refused writes no entry, nor does a `remove` that finds no record | [journal-refused](../conformance/cases/journal-refused.json) |
| Entries are chained: each `prev` is the entry before's content hash with bodies left out, and `seq` goes up by one | [journal-chain](../conformance/cases/journal-chain.json) |
| Every entry is signed by a key in the host's key set, under the `intent` context, over its signed line | [journal-chain](../conformance/cases/journal-chain.json) |
| The read is as above: pages by `after` and `limit`, at least one entry while any is left, an empty page after `newest`, and `400` for an `after`, a `limit` or a `wait` it can't read | [journal-paging](../conformance/cases/journal-paging.json) |
| A read with `wait` is answered once an entry is written after `after`, and otherwise when the wait ends | [journal-wait](../conformance/cases/journal-wait.json) |
| Only a signer, or a reader credential a signer made, reads the journal | [journal-signers-only](../conformance/cases/journal-signers-only.json), [journal-readers](../conformance/cases/journal-readers.json) |
| A reader credential reads the journal and nothing else, never with `Origin`, `Cookie` or `Sec-Fetch-Site`, and not once it is removed | [journal-readers](../conformance/cases/journal-readers.json) |
| A crash or a restart keeps the journal, its numbering and its generation | [journal-restart](../conformance/cases/journal-restart.json) |
| With `access-log/1`, a read of the journal is an `export` entry | [journal-access-log](../conformance/cases/journal-access-log.json) |
| An intent whose entry the runtime can't sign or keep is not applied: none of its records changes | *not yet a case* |
| An entry, its bodies and its files are readable for at least `retentionDays`, and `seq` never starts again | *not yet a case* |

Every read of the journal in a case is checked whole by the runner
(conformance/README.md, `journal`): each entry's signature against the
host's key set, its chain to the one before it on the page and to every
entry the case read before, its numbering, and each body against its
attachment and its op. The cases make their writes through the probe app
and read as `sam`, a signer.

Retention has no case, because a case can't wait `retentionDays`, and an
intent that can't be signed none, because a case can't make the signer
fail. Each needs something from the adapter that no adapter has yet: a
clock it can move, a signer it can stop. `journal-host-writes` needs
[`releases/1`](#releases1) as well, whose approval is the host's own write,
`journal-restart` [`durability/1`](#durability1), whose `crash()` it uses,
and `journal-access-log` [`access-log/1`](#access-log1).

## archive/1

The host keeps its own history past the journal's window, and files what
it keeps into folders, each readable only by the people named in it: a
promise to the organization whose work is on the host, and to the people it
shares a folder with, such as an auditor. Claimed only with `journal/1`
and `guests/1`: the archive reads the journal, and keeps people from
outside the organization from running folders.

The archive is a service of the host's, not an app: it has its own
hostname, the label `archive` (a deploy refuses an app with that id:
`id archive is taken`), and its own storage
and key. It reads only the journal, so everything it keeps is an intent the
host signed, and it writes nothing back. Its design is outposts'
[archive design](https://github.com/Monorail-Tech/outposts/blob/main/docs/superpowers/specs/2026-12-01-archive-design.md);
this profile is the part a case can see.

This version keeps the host's own records, and none of the files their
intents give (app contract § Intents, Files). Deliveries (bundles and
emails others send, a feed's bundles, what the host sends) are intents
with files, which the journal lists and serves; filing them, with their
files, comes in a later version, as does redaction, which `journal/1`
doesn't have yet.

### Words

- **The own history** is the archive's checked copy of the journal: every
  entry, as the host signed it, with its bodies. It isn't a folder. Signers
  read it, and readers a signer adds.
- **A folder** is a named part of the own history, filed from it: the
  records its `takes` picks, with the entry each came in. Each has members,
  each with a role: `reader`, `contributor` or `keeper`, each including the
  one before. Signers see and run every folder.
- **A subject** names whom a role is granted to:
  `{ "kind": "person", "id": "<the archive's id for the person>" }`. Later
  versions may add kinds.

### Signing in

The archive is at its own hostname, `archive.` and the host's. A person
signs in through the host, as at an app, however the host signs people in.
A session for an app doesn't open the archive, nor does the archive's
session open an app. Nobody signed in
gets `401` from every `/api/` path below; a person signed in who may not
see what they asked for gets `403` from the own history and `404` from a
folder, so that a folder's existence isn't shown to someone who isn't in
it.

A **subject** is who a role is granted to: `{ "kind": "person", "id": "…" }`,
the id the host's, for the person, as its sign-in names them. This profile
doesn't fix the id's form, nor how a signer finds a person's, which follow
the host's sign-in.

A page at the archive, any path outside `/api/`, with nobody signed in
sends the browser through the host's sign-in and back to that page, its
path and query as they were, and never to another site. The host signs a
person in to the archive only in the browser that asked: a link from one
person's sign-in, opened in another browser, signs nobody in there. The
archive's session is its hostname's alone: no app's hostname can set it
or read it, by a response or from its script.

The archive's session lasts at most ten minutes. A page then goes back
through the host, as above, without a stop, and the host tells the archive
again who the person is: whether they are a signer, a guest or from
outside, and their end. So a change to any of them reaches the archive
within ten minutes.

A guest who is a signer is no signer in the archive: a guest signs only in
the apps named for them, and the archive isn't one.

A request below that isn't a `GET` needs the archive's own origin in
`Origin`: another, or none, is `403`.

A person from **outside** the organization is as `guests/1` has it: one
with no identity from the organization's identity provider, every guest
among them, which the host tells the archive each time they sign in to
it. Nobody from outside is a keeper, whether a guest or not, a signer
or not: making one a keeper is `400`, and one who holds `keeper` acts as a
`contributor`. Only a signer adds someone from outside to a folder; a
keeper who isn't a signer gets `403`, and the same for a person the
archive hasn't seen sign in, whom it can't yet tell from one. A signer
from outside, such as the organization's consultant, does what a signer
may in every folder, as any signer does, without being its keeper.

### The own history

`GET /api/history`, for its readers: a page in the journal's form
(§ `journal/1`, Reading the journal), with the same `after`, `limit` and
`wait` and the same `400`s. `entries` are the archived entries after
`after`, each exactly as the host signed it, its puts' bodies in `bodies`;
`newest` is the last `seq` the archive holds, and `oldest` the first.

An entry reaches the own history once it is in the journal, within a
minute while the archive runs, whatever any folder's `takes` says.

| Request | Answer |
|---|---|
| `POST /api/history/readers`, JSON `{ subject, role }` | For a signer: `role` `reader` adds the subject as a reader of the own history, `none` removes them; `200`. Anything else `400` |
| `GET /api/history/readers` | For a signer: `{ "readers": [{ subject }] }` |
| `GET /api/history/export?from=<day>&to=<day>` | For a signer: the entries applied on those days, both included, as a bundle (§ Exports) |

### Folders

| Request | Who | Answer |
|---|---|---|
| `POST /api/folders`, JSON `{ name, takes }` | a signer | `201` and `{ id }`. `name` is text of 1 to 200 characters; `takes` a list of filters (below), empty or absent for none. Anything else `400` |
| `GET /api/folders` | anyone signed in | `{ "folders": [{ id, name, role }] }`: the folders the person may see, and no other; `role` is theirs, `signer` for a signer |
| `GET /api/folders/<id>` | its members | `{ id, name, takes, locked, hold, members: [{ subject, role }] }` |
| `POST /api/folders/<id>/members`, JSON `{ subject, role }` | a keeper | `role` `reader`, `contributor` or `keeper` grants it, `none` removes the subject; `200` |
| `GET /api/folders/<id>/members/log` | its members | `{ "entries": [{ at, by, subject, role, previous }] }`: every change of members, oldest first, `by` the subject who made it and `previous` the role before (`none`) |
| `PUT /api/folders/<id>/takes`, JSON `{ takes }` | a keeper | `200`; it applies to entries archived from then on |
| `POST /api/folders/<id>/backfill`, JSON `{ preview }` | a keeper | Files from the own history what `takes` picks and the folder doesn't hold: `{ "entries": [...] }`, the items filed. With `preview` `true`, the same items, and nothing filed |
| `POST /api/folders/<id>/lock` | a keeper | `200`. One way: nothing is filed in a locked folder, and nothing unlocks it |
| `POST /api/folders/<id>/hold`, JSON `{ on }` | a signer | Puts the folder under legal hold, or lifts it; `200` |
| `DELETE /api/folders/<id>` | a signer | Closes the folder: `200`, and it is gone, for every request, from then on. Under hold, `409` |
| `GET /api/folders/<id>/entries?after=<seq>` | its members | The items filed, by `seq`, after `after` (0 if absent): `{ "entries": [...] }` |
| `GET /api/folders/<id>/undecided` | a keeper | Items `takes` could decide neither way, never filed: `{ "entries": [{ seq, type, key, sha256 }] }` |
| `GET /api/folders/<id>/search?q=<text>` | its members | The filed items whose record's text holds every word of `q`: `{ "entries": [...] }` |
| `GET /api/folders/<id>/reads` | its members | `{ "entries": [{ at, who, what }] }`: each read of the folder, `who` the subject and `what` the path, oldest first |
| `GET /api/folders/<id>/export` | its members | The folder as a bundle (§ Exports) |

Where the table says a keeper, a signer may too; where it says its
members, a signer may too. Anyone else gets `403` from a folder they are a
member of, and `404` from one they aren't. A request the archive can't
read, such as an unknown `role` or a filter that isn't one, is `400`, as is
making someone from outside a keeper (§ Signing in).

**An item** is one record filed, with the entry it came in:
`{ seq, type, key, sha256, entry, body }`: the entry's `seq`, the record's
type, key and content hash, `entry` the entry as the host signed it with
no op's `body`, and `body` the record's canonical line and `\n`, as the
journal gave it.

**Filing.** `takes` is a list of filters in the form of Legible Records
[§ Filters](https://github.com/legiblerecords/spec/blob/main/spec/filters.md),
each `{ type, where }`, evaluated by
[§ Evaluating filters](https://github.com/legiblerecords/spec/blob/main/spec/evaluating-filters.md)
against each record an entry puts, as signed. A record a filter picks
(**in**) is filed, with its entry; one no filter picks is not. One a
filter can't decide (**unknown**) and none picks is not filed, and is
listed as undecided. Filing never reads which app applied the intent or
what it asked for. An intent's other records are named in the item's
entry by their hashes, never with their bodies.

### Exports

An export is a Legible Records bundle, a zip, signed by the archive: its
`manifest.sig` by a key in the archive's own key set, at
`/.well-known/legible-records/keys.json` on the archive's hostname, whose
publisher is that hostname. It holds the entries as a record set,
`records/intent.ndjson`, sorted by `id`, each exactly as the host signed
it, and each body it holds as an attachment, `files/<sha256>`, its op
pointing at it with `body` (Legible Records § Intents in a bundle). A
folder's export holds the entries of its items and only its items'
bodies. An export with nothing in it, of an empty folder or of days with
no entries, is still a signed bundle, holding no entries.

### Guarantees

| Guarantee | Cases |
|---|---|
| Every journal entry reaches the own history, exactly as the host signed it, with its bodies, whatever any folder takes | [archive-history-entries](../conformance/cases/archive-history-entries.json) |
| Only signers, and readers a signer adds, read the own history; a removed reader's next read is refused | [archive-history-readers](../conformance/cases/archive-history-readers.json) |
| The archive opens only with its own session from the host: not with an app's, and not with none | [archive-session-own](../conformance/cases/archive-session-own.json) |
| A page with nobody signed in goes through the host's sign-in and back to that page, its path and query as they were, and never to another site | [archive-sign-in-return](../conformance/cases/archive-sign-in-return.json) |
| A sign-in to the archive opens it only in the browser that asked | *by review* |
| The archive's session is its hostname's alone: no app's hostname sets or reads it | *by review* |
| A change to whether a person is a signer, a guest or from outside, or to their end, reaches the archive within ten minutes | *by review* |
| A write needs the archive's own `Origin`: another, or none, is `403` | [archive-origin](../conformance/cases/archive-origin.json) |
| A deploy refuses the app id `archive`, saying `id archive is taken` | [archive-label](../conformance/cases/archive-label.json) |
| A folder files each record its `takes` picks, with the signed entry it came in, and no record it doesn't pick; a record it can't decide is listed as undecided, not filed; an intent's other records are named only by hash | [archive-filing](../conformance/cases/archive-filing.json) |
| A change of `takes` applies from then on; a backfill files what the new `takes` picks from the own history, and its preview files nothing; removing a filter takes nothing out | [archive-takes-forward](../conformance/cases/archive-takes-forward.json) |
| A folder is shown only to its members and signers: to anyone else it is absent from the list and `404` everywhere; a removed member's next read is `404` | [archive-members](../conformance/cases/archive-members.json) |
| Readers read and export but change nothing; a keeper changes members, `takes` and the lock, but can't set a hold or close the folder; every change of members is logged with who made it | [archive-members](../conformance/cases/archive-members.json), [archive-keeper](../conformance/cases/archive-keeper.json) |
| A locked folder files nothing more, and stays locked | [archive-keeper](../conformance/cases/archive-keeper.json) |
| Two folders never show each other's items, by any request, search included | [archive-separate](../conformance/cases/archive-separate.json) |
| Search finds a folder's items by the words in their records, including one filed after an earlier search, and nothing it doesn't hold | [archive-search](../conformance/cases/archive-search.json) |
| Every read of a folder is in its read log | [archive-reads-logged](../conformance/cases/archive-reads-logged.json) |
| An export is a bundle signed by the archive's key set; its entries verify by the host's, and a folder's holds only its items' bodies | [archive-export](../conformance/cases/archive-export.json) |
| An export with nothing in it is still a signed bundle | [archive-export-empty](../conformance/cases/archive-export-empty.json) |
| A folder under hold can't be closed; a closed folder is gone, and the own history still holds its entries | [archive-close](../conformance/cases/archive-close.json) |
| With `access-log/1`, an export from the archive is an `export` entry in the host's access log | [archive-access-log](../conformance/cases/archive-access-log.json) |
| An entry the archive missed (the journal expired before it read it, a restore, a rewrite) is shown to signers as a gap, by number | *not yet a case* |
| Each object is encrypted with a key of its own, wrapped by each folder's key that holds it and by the own history's; a folder's key is opened only for its members' requests, and a closed folder's is deleted | *by review* |
| No search index is written in clear: none is in the archive's storage or its off-node copy | *by review* |
| A guest who is a signer is no signer in the archive | [archive-guest](../conformance/cases/archive-guest.json) |
| Nobody from outside the organization, a guest or not, is a keeper; only a signer adds one to a folder | [archive-guest](../conformance/cases/archive-guest.json), [archive-outside](../conformance/cases/archive-outside.json) |
| The archive fetches the organization's key set as served, at least daily and after each `keys.publish` intent, and shows signers a key or recipient that no `keys.publish` published | *not yet a case* |

The cases write through the probe app, as `journal/1`'s do, and read the
archive as `sam`, a signer, and `alice`, staff, whom `sam` adds to folders.
Every read of the own history in a case is checked whole, as a journal
page is (conformance/README.md, `journal`), so an entry read from the
journal and from the own history must be the same entry. Each item is
checked by `filed` and each export by `bundle`. `archive-access-log` needs
[`access-log/1`](#access-log1) as well.

The by-review guarantees are about storage no request shows. An outsider
has no case because the cases' people are staff and a signer, and the
key-set watch none because a case can't change what the host's domain
serves. Both need something from the adapter that no adapter has yet.

## streams-bounded/1

A job publishing a large set through a stream writer (`STREAMS.begin`, in
the app contract) needs memory for what it holds and one append, not for the
set: the runtime checks, stages and hashes the set outside the app's
memory. Claimed only with `memory-limit/1`, whose limit the case works
within.

### Parameters

| Parameter | Meaning |
|---|---|
| `headroomMb` | The memory, in MiB, a job needs beyond what it already holds to publish a set of up to 16 MiB through a writer, in appends of 1,000 records of about 1 KiB. A whole number from 1 to 15: as much as the set would show nothing |

### Guarantees

| Guarantee | Cases |
|---|---|
| A job holding all but `headroomMb` of `memoryMb` publishes a set of almost 16 MiB through a writer, 1,000 records an append, and the writer commits it whole | [streams-bounded-writer](../conformance/cases/streams-bounded-writer.json) |

The probe's job fills the rest of its limit with written `ArrayBuffer`s
first, so the case holds whatever `memoryMb` the runtime declares, and a
runtime that held the appended records in the app's memory would be
stopped at its limit. `replace` of the same set may be stopped: it takes
the set whole.

The Rust runtime (Wasmtime, QuickJS) measured it before the profile was
defined: a job's peak linear memory publishing the set was 7.8 MiB through
a writer, whatever the set's size, and 67.9 MiB through `replace`; with its
limit at 8 to 32 MiB, `replace` of the set was stopped and the writer
committed it.

## durability/1

What a runtime has answered for stays: a crash of the runtime, with no
warning (power lost, the process killed), loses nothing it acknowledged,
and nothing half of what it did at once. The runtime starts again on what
it had stored, and its apps answer as before.

This version is about the runtime on its own node and storage. The loss of
the node itself, and what a restore from elsewhere gets back, is for a
later version.

### Guarantees

| Guarantee | Cases |
|---|---|
| A write that was answered survives a crash: an app's own storage (key-value and SQL), `STATE`, a record, and a stream's set | [durability-answered-writes](../conformance/cases/durability-answered-writes.json) |
| Writes with no `await` between them survive a crash together, or not at all | [durability-writes-together](../conformance/cases/durability-writes-together.json) |
| A crash includes power lost: an answered write is on disk (flushed, not only handed to the operating system) before the answer | *not yet a case* |

The cases need the adapter's `crash()`: the runtime stopped without warning,
as a killed process is, and started again on what it had stored
(conformance/README.md, § An adapter). A killed process keeps what the
operating system was given, flushed or not, so a runtime that never flushes
to disk passes them too: power loss has no case, and is listed as such.
The Rust runtime found this: its registry passed with SQLite's `synchronous =
NORMAL`, which survives a killed process but not power loss.

A stop at the CPU limit is not a crash: it keeps writes made outside a
`transactionSync` (app contract, § An app), so writes with no `await`
between them land together across a crash, but only `transactionSync`
makes them land together across a stop too.

## sealed-secrets/1

A secret given to the runtime (an egress credential's token, an OIDC
client's secret) is kept sealed: nowhere in what the runtime stores or logs
as itself, opened only to be used, and never handed back.

### Guarantees

| Guarantee | Cases |
|---|---|
| A credential's secret is nowhere in what the runtime keeps, as text, base64, base64url or hex, after it was set and used | [sealed-secrets-not-at-rest](../conformance/cases/sealed-secrets-not-at-rest.json) |
| A credential's secret is nowhere in what the runtime logs, in the same forms | [sealed-secrets-not-in-logs](../conformance/cases/sealed-secrets-not-in-logs.json) |
| Each call out is logged: its credential's name, the app, the method, the path and the status; never its query, a header or a body | [sealed-secrets-calls-logged](../conformance/cases/sealed-secrets-calls-logged.json) |
| A secret reaches the runtime only sealed: on the machine of whoever sets it, to the host's sealing key. On the node only the signer holds that key: a process of its own, running as an operating-system user of its own, whose key file no other process's user can read. The operator keeps it off the node too, to rebuild. (A runtime run for development by one person is exempt from the separate user.) | *by review* |
| The plain value is opened only to be used (a call, a token request), by the process that uses it, and kept only in that process's memory. A credential apps' calls use is never, plain, in a process that runs app code: a sandbox around the apps isn't enough, since an escape from it would reach every token | *by review* |
| No answer the runtime gives carries a secret, in the same forms: an app's call, `EGRESS.settings`, and the host's own list of credentials where it has one (the app's view of a call is also the app contract's: egress-rules) | [sealed-secrets-not-in-answers](../conformance/cases/sealed-secrets-not-in-answers.json) |

Each scan has a control, or it proves nothing and the case fails: an
ordinary value an app stored must be in what the adapter's `atRest()`
gives; the call's credential, which the profile has the runtime log, in
what `logs()` gives; the vendor's answer in what the case's requests got
(the runner's `scanAnswers` scans every answer of the case, its status,
headers and body). A runtime that compresses or encrypts what it keeps as
a whole must give the adapter its contents as they would read, not as
bytes on disk.

The other two can't be seen from outside: a runtime that claims the
profile declares them, and a reviewer checks them where they are enforced.
A run lists them as "by review", never as passed. The Rust runtime's review
found its runtime doesn't keep the first (its admin API took a token in the
clear and sealed it in the runtime, the key beside it) while passing every
case, which is why it is a guarantee and not left to the cases.

They are strict on purpose. On this repository's runtime the signer runs as
a systemd dynamic user of its own and reads the sealing key through
`LoadCredential=`, and the egress proxy, the only process that opens a
credential for apps' calls, runs no app code. An OIDC client's secret is
the exception: the signer opens it for the reference runtime's token request,
and that runtime runs in celld beside apps' isolates, so it is covered by
the first guarantee and the scans but not by "never in a process that runs
app code", which is written for credentials apps' calls use.

## releases/1

An app installed as a release its publisher signed, and only once a signer
of the host has approved it: who published it is checked against keys
the host's signers pinned, and the approval is a signed record. A
promise to whoever runs the host that nothing runs on it unless a signer
said yes to exactly that, from that publisher.

A release is a Legible Records bundle (`@legiblerecords/legible`) signed
with the publisher's key, as the CLI's `release` packs one
(`cli/release.mjs`): the app's bundle (the app contract's § The bundle and
its hash) and its static files as attachments, and a software-release
record, Legible Records' `org.legiblerecords.software.release` v1, naming
the app (`product`), a whole-number `sequence` and the release's text,
with where it was built from in `code` and its notes in `notes`. A runtime
refuses a release whose record isn't valid against that type's schema. The record's `platform` is `{ "name": "legible-app",
"contract": 2 }`, and a runtime refuses a release for another platform or
contract, saying `needs app contract <n>`; its `artifact` is the bundle, with the media type
`application/vnd.legibleapps.app+json`, and a fixture the release carries
has `application/vnd.legibleapps.fixture+json`. The runner packs the cases' releases itself, so a runtime
needs no tooling of its own. The record also names an `sbom` attachment
(CycloneDX, from the CLI's `build`); the reference runtime refuses a release
without one, and checks it against OSV for the approval page. That is
not part of `releases/1`: no conformance case depends on it.

It needs no other profile, but it needs the adapter's `install`
(conformance/README.md, § An adapter): `releases-bound` deploys over a
released app with it, and a runtime that claims `releases/1` without it
fails that case rather than skipping it.

### Parameters

None.

### The surface

On the host's own hostname, for a signer signed in there. Staff get
`401` on every `/api/` request listed here, as on every admin request below the
signer tier, and `403` on a release's page; a write from a page on any other
origin is refused with `403`. Statuses, the JSON
fields named here, the form's action, the outcome codes and the words a
guarantee quotes are fixed. The pages' markup, the rest of each answer and
the other words of a refusal are the runtime's own.

| Request | Answer |
|---|---|
| `PUT /api/publishers/<domain>`, `{ "keys": [{ "id", "publicKey" }] }` | Pins those keys for the publisher (an `ml-dsa-65` or `ed25519` public key, as Legible Records writes one; its length says which), replacing what was pinned: `200` |
| `POST /api/releases`, the release's zip as the body, with `content-type: application/zip` | `201` and `{ id, publisher, product, sequence }` for a new release, kept pending; the same release again, `200` and the same. A refusal is `{ errors: [...] }`, below |
| `GET /api/releases`, `?status=pending` | The releases kept (all, or those pending), as a JSON list, each naming its `product` |
| `GET /releases/<id>` | The release's page: `200` for a signer, `403` for staff. While the release can be approved, the page has a form whose `action` is `/releases/<id>/approve`; a signer approves by sending its `input`s, as a browser would |
| `POST /releases/<id>/approve` | The form, URL-encoded, with the host's origin: `200` once approved and installed. Staff get `403` |
| `GET /api/records?type=org.legibleapps.app-approval` | The host's records export: `{ records: [...] }`, each a record as the app contract's § Records gives it |

An upload is refused with:

| Status | When | First of `errors` |
|---|---|---|
| `400` | It has no signature | `unsigned` |
| `400` | It is signed by a key that isn't pinned, for a publisher that has keys pinned | `unknown_key` |
| `400` | It is signed for a publisher with no keys pinned | the runtime's own |
| `400` | It doesn't verify: an attachment changed or swapped for another, or the signature isn't one | an outcome code where there is one (`bad_bundle`, `bad_signature`), else the runtime's own |
| `409` | It conflicts with the app as installed: the app is installed from another publisher, or the release's sequence or its app's `version` doesn't rise above what is installed | the runtime's own |

An approval is refused with `409` when the release can't replace the app
as it is installed now (it is installed already or superseded, or its
sequence or version doesn't rise above what is installed), or when the page
it came from was shown with another app installed than now. A refused
approval changes nothing, with one exception: a refusal at the install,
after the approval was signed ("approved, but not installed"), leaves the
approval record, which says what the signer approved, not what runs. Only
something that changes the app between the approval's checks and its
install, such as a race with another approval, reaches it.

### Guarantees

| Guarantee | Cases |
|---|---|
| Only a signer pins a publisher's keys. A release is taken only if its bundle verifies and a key a signer pinned for its publisher signed it; an unsigned, changed or unpinned one is refused, and nothing of it is kept | [releases-signed-only](../conformance/cases/releases-signed-only.json) |
| A release whose record names another version of the app contract than the runtime's is refused, saying `needs app contract <n>` | [releases-contract](../conformance/cases/releases-contract.json) |
| Nothing from a release runs or is served until a signer approves it from its page: its app's hostname is no app's until then, staff can't approve it, and neither can a page on another origin | [releases-pending-until-approved](../conformance/cases/releases-pending-until-approved.json) |
| An approval is an `org.legibleapps.app-approval` record (its schema in `spec/schemas/`), from the runtime itself (`produced_by.app` `host`), with the signer who approved stamped as `by`, naming the `app`, `publisher`, `sequence` and `bundle_hash`. Its `signature` verifies against the host's key set, as the app contract's § A record's signature says | [releases-approval-record](../conformance/cases/releases-approval-record.json) |
| A release's sequence and its app's `version` must rise above what is installed when it is uploaded; installing a release supersedes every pending release of that app with a lower sequence, and its app's `version` must still rise when it is approved; a release of an app installed from another publisher is refused | [releases-rising](../conformance/cases/releases-rising.json) |
| An approval from a page shown while another app was installed than now is refused, and nothing changes; from the page shown again, it is approved | [releases-page-binding](../conformance/cases/releases-page-binding.json) |
| An app installed from a release is replaced only by another approved release: a deploy over it is refused, with a message that includes `install a release` | [releases-bound](../conformance/cases/releases-bound.json) |

A runtime in development may deploy over an app installed from a release
(the reference runtime's does); the adapter's `install` is a real deploy, not that.

The cases pin keys and upload as `sam`, a signer, signed in the way the
adapter signs people in, and approve as a browser would: they read the
page's form and send it back. Each case releases an app of its own, so they
don't depend on one another's order.

## node-loss/1

What survives losing the whole node: the runtime rebuilt from its off-node
storage, with the keys the operator keeps to rebuild, has every write it
answered more than `lossSeconds` before the loss. A crash on a node that
stays is `durability/1`; a runtime with nothing off the node claims that and
not this.

### Parameters

| Parameter | Meaning |
|---|---|
| `lossSeconds` | How long before the loss a write may have been answered and still be lost with the node, in seconds. A whole number from 0: 0 when every answer waits for the write to be off the node. It is the worst case, under any load the runtime accepts, not the usual lag |

### Guarantees

| Guarantee | Cases |
|---|---|
| A write answered `lossSeconds` or more before the node is lost comes back: an app's own storage (key-value and SQL), `STATE`, a record, a stream's set; and the apps are installed and answer | [node-loss-answered-writes](../conformance/cases/node-loss-answered-writes.json) |
| People sign in again after the loss; sessions from before it may be lost | [node-loss-answered-writes](../conformance/cases/node-loss-answered-writes.json) |
| A record signed before the loss still verifies against the host's key set after it | *not yet a case* |

The case needs the adapter's `loseNode()`: everything on the node deleted
but its off-node storage, and the runtime started again from that, with the
keys an operator keeps (the sealing key, and through it the record-signing
key). The runner forgets every session afterwards. On the reference runtime in development, celld's
`.celld/dev/runtime` (each Durable Object's database and log) is deleted and
its local bucket, `objects.sqlite3`, kept; celld acknowledges a write only
once the bucket has it, so `lossSeconds` is 0.

`lossSeconds` bounds the worst case, but the case can only show a quiet
one: it waits `lossSeconds` once, on an idle runtime, then loses the node.
A runtime whose off-node copy lags a second when idle and a minute under
load would pass while declaring two; declaring two would be untrue. A
runtime that copies off the node behind its answers declares its lag under
load, with room for a slow upload.

Nothing is promised across stores for writes answered less than
`lossSeconds` before the loss. A runtime that copies several databases off
the node apart (the registry, each app's own) may bring each back from a
different moment, so a record and the app's own row written in the same
request may not come back together. Writes answered `lossSeconds` or more
before the loss all come back. With `lossSeconds` 0, as on the reference runtime in development,
every answered write is off the node before its answer, so there is no
such window.

Conformance can only lose a node it can rebuild in a test. That a real
host comes back from its bucket and its sealing key is for each
implementation's own rebuild drill to show.

## offnode-encrypted/1

What someone who can read the off-node storage learns: nothing an app
stored, and nothing they changed is served. The copy that `node-loss/1`
rebuilds from is encrypted before it leaves the node, with a key kept apart
from it. Claimed only with `node-loss/1`, whose `lossSeconds` the cases
wait for.

### Parameters

None.

### Guarantees

| Guarantee | Cases |
|---|---|
| Nothing an app stored is readable in the off-node copy, as text, base64, base64url or hex, and no object's name carries an app's id | [offnode-encrypted-unreadable](../conformance/cases/offnode-encrypted-unreadable.json) |
| A copy with a byte of an object changed is never served from: reading what it held fails, or gives what was written | [offnode-encrypted-flip](../conformance/cases/offnode-encrypted-flip.json) |
| A copy with an older object put in place of a newer is never served from as if current | [offnode-encrypted-substitute](../conformance/cases/offnode-encrypted-substitute.json) |
| The key that opens the copy is never readable with it: it may be stored there only sealed to a key that isn't (the host's sealing key, which the operator keeps) | *by review* |
| The cipher is authenticated, with a fresh nonce per object, or per chunk derived from it; a standard construction, named where the runtime documents its format | *by review* |

The cases need the adapter's `offNode()`, giving the copy twice: `raw`, its
objects' bytes and names as the bucket holds them, and `plain`, the same
objects as the runtime reads them back. The value an app stored must be in
`plain`, the control (a value of random hex, which compression keeps as it
is), and in no form in `raw`. Then a restore through `loseNode()` must bring
it back, so the copy scanned is the one the runtime rebuilds from. And
`tamperOffNode(kind, app)`, on the app's own database (not the registry,
which every request writes): `flip` changes one byte of its newest object;
`substitute` puts an older object's bytes in place of the newest's. A
runtime that rightly refuses such a copy may not come back at all, so the
adapter's `recover()` gives the next case a fresh one.

The tamper cases check the outcome, a changed copy never served from, not
how it is caught. A runtime may catch it by its cipher's authentication or
by its own checks of the files it copies (the Rust runtime, on Litestream:
with its encryption switched off, Litestream's checksums and transaction
order still refused both changes, and only the unreadable case failed).
That a cipher is authenticated is by review for that reason.

What may stay readable: objects' sizes, their count and when they are
written, the shape of the tree they are named in (a database's layout of
levels and ranges shows, though not its names), and that one name under
one key always encrypts the same. A runtime that hides more says so; this
version doesn't require it.

Out of scope for `/1`: a rollback by deletion, the newest objects removed so
an older, consistent copy is what remains. Nothing inside the bucket can
show it was there; detecting it needs a record kept elsewhere (the latest
position, held by the operator or a second store) or objects that can't be
deleted. Authentication of a whole object, against one cut short at a chunk
boundary or put under another name, isn't required either.

## native-apps/1

Native apps: programs on people's computers that call an app with nobody
signed in, enrolled and authenticated by the runtime, never by the app (app
contract § Native apps). A promise to whoever runs the host that no request
reaches an app's code without the runtime having said who sent it, and that
nothing new is reachable until a signer turns it on for an app. And a
promise to whoever writes a native app that it enrolls and signs the same
way with every runtime that claims this.

Everything a native app sends goes to the app's own hostname, under
`/_legible/native/` or to one of the app's declared paths.
`cli/lib/native.js` implements the signatures, proofs and tokens below, and
`test/native.test.mjs` has vectors for another implementation.

It needs the adapter's `install`, `enableNativeApps`, `disableNativeApps`,
`enrollmentToken`, `revokeEnrollmentToken` and `revokeNativeApp`
(conformance/README.md, § An adapter): what a signer of the host does, in
whatever way the runtime has them do it. And its `signOutEverywhere`: what
a person does when they sign out.

### Parameters

None.

### Turning it on

A signer of the host turns native apps on for one app that declares
`nativeApps`, and may turn them off again. While they are off, which they
are until first turned on:

- every path under `/_legible/native/` on the app's hostname gets `404`;
- a signed request to the app gets `403`, with a body that includes
  `native apps are off`; the native apps enrolled before stay enrolled, and
  are let in again once a signer turns them back on.

A signer creates enrollment tokens for an app, each with a label, and
revokes them. How is the runtime's own; the token's form isn't.

### Keys and enrollment tokens

- **A native app's key** is a pair, and everything it signs it signs with
  both: an ECDSA P-256 key and an ML-DSA-65 key (FIPS 204). P-256 is what
  hardware key stores hold on every platform, so a key that can't be copied
  off the machine is possible anywhere; ML-DSA-65 is what a quantum computer,
  or a better attack on 256-bit curves, doesn't break, and is held in
  hardware only where the platform offers it. Forging a native app's
  signature takes both. It sends the public halves as
  `{ "p256": <JWK>, "mlDsa65": "<base64url>" }`, exactly those members: the
  JWK with exactly `kty` (`EC`), `crv` (`P-256`), `x` and `y`, and the
  ML-DSA-65 key's 1,952 bytes in canonical base64url without padding. A key
  may be enrolled with one app once: a pair either of whose keys was
  enrolled before, with any app, is refused (`409`), so a program makes both
  keys afresh for each enrollment. The P-256 key's thumbprint is RFC 7638's;
  the ML-DSA-65 key's is the SHA-256 of its bytes.
- **An enrollment token** is `lan1_<secret>@<app's hostname>`: the secret
  32 random bytes in base64url (43 characters). A native app learns from
  the token alone where to enroll. A token enrolls only with the app it was
  made for, as many native apps as it is used for, until it is revoked;
  revoking it doesn't touch the native apps it enrolled.
- **A proof** is `{ "p256": "<base64url>", "mlDsa65": "<base64url>" }`,
  exactly those members: each key's signature over
  `legible-native-enroll/v1\n` followed by the code or the token it enrolls
  with, in canonical base64url without padding. The P-256 one is ECDSA with
  SHA-256, `r || s`, 64 bytes; the ML-DSA-65 one is FIPS 204's pure form with
  an empty context, 3,309 bytes. Both must verify: proof that whoever sends
  the public keys holds both private ones.

### The surface

On the app's hostname. A request to any of these with an `Origin` header is
refused with `403`, except the two a person's browser makes. Statuses, the
JSON fields named here, the form's action, the redirect's form and the
words a guarantee quotes are fixed; the pages' markup and the other words
of a refusal are the runtime's own.

| Request | Answer |
|---|---|
| `GET /_legible/native/enroll?state=&challenge=&port=&label=` (or `paste=1` in place of `port`) | For a person signed in at the app (a `GET` from nobody is redirected to sign in, as any is), at its audience tier or above: a page asking them to confirm that they want the native app called `label` enrolled with this app as themselves, with a form whose `action` is `/_legible/native/enroll`. `state` is 16 to 64 characters of `A-Za-z0-9_-`; `challenge` the PKCE `S256` challenge (RFC 7636) of a verifier only the native app knows, 43 characters; `port` a port from 1024, where the native app listens on `127.0.0.1`; `label` at most 100 characters. Any of them wrong: `400` |
| `POST /_legible/native/enroll` | The form, URL-encoded, from the app's own origin (another origin: `403`; nobody signed in, or a session that signing out ended: `401`): a `302` to `http://127.0.0.1:<port>/callback?state=<state>&code=<code>`, or with `paste=1`, a page showing the code for the person to paste. A browser holds a form's redirects to the page's `form-action` policy, so the page's policy, if it has one, lets its form lead to `http://127.0.0.1`. The code works once, within 60 seconds, and only with its verifier |
| `POST /_legible/native/code`, JSON `{ code, verifier, publicKey, proof }` | `201` and `{ id }`: the native app is enrolled, `via` `person`, as the person who confirmed, with the label they were shown. A code spent, expired or not this app's, or a verifier that isn't the challenge's: `400`. A bad proof or key: `400` |
| `POST /_legible/native/token`, JSON `{ token, publicKey, label, proof }` | `201` and `{ id }`: the native app is enrolled, `via` `token`, with the token's label and the one it gave (at most 100 characters). A token unknown, revoked or another app's: `401`. A bad proof or key: `400` |
| `DELETE /_legible/native/self`, signed | `204`: the native app that signed it is revoked. A program that is uninstalled, or leaves, sends it |

An `id` is `na_` and then at least 16 characters of `A-Za-z0-9_-`.

### Signed requests

Every request after enrollment carries two HTTP Message Signatures
(RFC 9421), one by each key, in exactly this form:

```
Signature-Input: p256=("@method" "@authority" "@path" "@query" "content-digest");created=<seconds>;nonce="<16 to 64 of A-Za-z0-9_->";keyid="<id>";alg="ecdsa-p256-sha256", mldsa65=("@method" "@authority" "@path" "@query" "content-digest");created=<seconds>;nonce="<the same>";keyid="<id>";alg="ml-dsa-65"
Signature: p256=:<base64 of r || s>:, mldsa65=:<base64 of the ML-DSA-65 signature>:
Content-Digest: sha-256=:<base64 of the body's SHA-256>:
```

`p256` comes first and `mldsa65` second, each on one line as above, with
the same components, `created`, `nonce` and `keyid`; each is over its own
signature base, whose `@signature-params` names its own `alg`.
`"content-digest"` is covered, and `Content-Digest` sent, when the request
has a body, and neither when it doesn't. The runtime refuses a request that
signs anything else, or in another form, or with one signature alone. It
then checks, in this order:

1. **It came from no browser.** A request with an `Origin` header, or with a
   cookie, and a signature: `403`.
2. **Native apps are on for the app:** else `403`, as above.
3. **The native app is known**, enrolled with this app: else `401`, and a
   native app that gets it enrolls again.
4. **The signatures hold:** each verifies with its key of the pair enrolled
   for `keyid`; `@authority` is the app's hostname as the runtime was reached;
   `Content-Digest` is the body's; `created` is within 300 seconds of the
   runtime's clock; and the nonce hasn't been seen from this native app in
   that time. Else `401`.
5. **It isn't revoked:** else `403`, with a body that includes `revoked`,
   and it stays out.
6. **The path is declared** in `nativeApps.paths`: else `404`, without
   waking the app.

Then the request reaches the app, as the app contract's § Native apps says.
A runtime may limit how often a native app, or an enrollment token, is
used; over the limit is `429`.

### Guarantees

| Guarantee | Cases |
|---|---|
| Native apps are off for an app until a signer turns them on: no enrollment route answers and no signed request reaches it. Turned off, the native apps enrolled stay enrolled and are refused; turned on again, they are let back in | [native-apps-off-until-enabled](../conformance/cases/native-apps-off-until-enabled.json) |
| An enrollment token a signer made for the app enrolls a key with a proof, at once, as `via` `token` with its label. A token revoked or made for another app is refused, and so is an enrollment without a good proof (both its signatures), or of a key pair either of whose keys was enrolled before; revoking a token leaves the native apps it enrolled | [native-apps-enroll-token](../conformance/cases/native-apps-enroll-token.json) |
| A person signed in at the app enrolls a native app by confirming it, only from the app's own pages: the code works once, only with its verifier and a proof, and the native app is enrolled as that person | [native-apps-enroll-person](../conformance/cases/native-apps-enroll-person.json) |
| A session that signing out ended (app contract § A request) enrolls nothing: its enrollment page is a redirect to sign in, and its confirmation is refused with `401` and no code | [native-apps-enroll-signed-out](../conformance/cases/native-apps-enroll-signed-out.json) |
| An app's `enroll` decides the ways: one without `person` answers no enrollment page, and one without `token` takes no token | [native-apps-enroll-ways](../conformance/cases/native-apps-enroll-ways.json) |
| A request is let in only with both signatures in the profile's form, each verifying with its key of the native app's pair, for this app's hostname, over its body, made within 300 seconds, and never seen before; one signature by another key, or an unknown key, gets `401` | [native-apps-signatures](../conformance/cases/native-apps-signatures.json) |
| A signed request from a browser, with an `Origin` or a cookie, is refused | [native-apps-signatures](../conformance/cases/native-apps-signatures.json) |
| A native app reaches only the paths the app declares, never its static files; any other path is refused without waking the app | [native-apps-declared-paths](../conformance/cases/native-apps-declared-paths.json) |
| The app learns who sent a request from the runtime alone: a native app's request carries `legible-native-app` and no `legible-user` or `legible-actor`, a person's never carries `legible-native-app`, and neither's own `legible-*`, `Signature` or `Authorization` headers reach the app | [native-apps-identity](../conformance/cases/native-apps-identity.json) |
| A native app can't sign a record | [native-apps-identity](../conformance/cases/native-apps-identity.json) |
| A native app enrolled with one app is unknown to every other | [native-apps-one-app](../conformance/cases/native-apps-one-app.json) |
| A native app revoked by a signer, by its app (`NATIVE_APPS.revoke`) or by itself (`DELETE /_legible/native/self`) is refused from its next request | [native-apps-revoked](../conformance/cases/native-apps-revoked.json) |
| `NATIVE_APPS` lists this app's native apps, and only its, with how each enrolled and when it last called | [native-apps-binding](../conformance/cases/native-apps-binding.json) |

## typst/1

Rendering PDFs with Typst, for apps that declare `typst` (app contract
§ Rendering). An app names this profile in its manifest, and a runtime that
doesn't claim it refuses the app, so the app's binding is always there
where it runs.

- **Typst 0.15.1.** The language, its standard library and its layout are
  Typst 0.15.1's, so a document renders the same, to the byte, on every
  runtime that claims `typst/1`. A later Typst is a later version of this
  profile; a runtime may claim several, and each app names the one it was
  written for.
- **The base fonts** are these files, Typst 0.15.1's own (`typst-assets`
  0.15.1), and every render has them, in this order, which is
  `typst-assets`' own: the rows top to bottom, each row's faces left to
  right. An app's own come from its Typst files, after them (app contract
  § Rendering).

| Family | Faces | SHA-256 of each file, in that order |
|---|---|---|
| Libertinus Serif | Regular, Bold, Italic, Bold Italic, Semibold, Semibold Italic | `fcf06307a77367394fcb0ccb241e59eea70dba3d732be309647611224679c733`, `0264914210ed51b3231ebc92ce529e9f2e166ba9eebf0cd4a579558690a27b64`, `9a393d63d6e05f620d3dc0190dfd35a8ede58c0808cf0fc9de7fcb9c723e4c24`, `47a665259f09f554f5d133d7718cdad43ff462c6a6b2328f38023465e62d57ce`, `a4b3f28e85881db34695c1f005e4c79233a6caf3a2bd286c9b418c025fb99308`, `397f0d7aba35ae6a988948ae046c14c6b1e0d270fcc6e292b8bc29fd625c6101` |
| NewComputerModern Math | Bold, Book, Regular | `c6c0e060da57d4f44274705afb956013047231dc62be5a4b02a351ab0dc43f2f`, `2ea09ebc9167b1e1a66f31390dc917f2d4004ecfca72d51b28010e4ad6becd95`, `d66ac1cc91c55c24d3636ae2df1238076debdff51841f9893fc5419cc2df3df7` |
| NewComputerModern | 10 Regular, 10 Bold, 10 Italic, 10 BoldItalic | `328698d764ccdf7acf6bc1088aefd83a237f6a1d8b812de1e77ac5e4483bf3d1`, `40b0b32b63655fe802679ee4a14adb29c762a4712095d9c84cf7df7852b5152e`, `a55d07607eec48889b6e7e7d51d7703c3beb915a39690f34fe01b4e2a744a9d6`, `fb53f43500c8ffbcc6dfdea5a519961d475543174ea2a0dcbe16c08510299fdf` |
| DejaVu Sans Mono | Bold, Bold Oblique, Oblique, Book | `bce60f1b4421acd9ea51ba6623d7024ecbe6817a953e3654df62a5e6bdf8f769`, `91713a71d550bba22c2a6b2bb2a9ad8f9a159e12e4e9f0a5b2677998ba21213e`, `742097840c541870e8d6dc5c9b37bb1ceeea6c0dedd1d475faf903ef9df734b0`, `b4a6c3e4faab8773f4ff761d56451646409f29abedd68f05d38c2df667d3c582` |

### Parameters

| Parameter | Meaning |
|---|---|
| `renders` | How many renders run at once on the host; the rest wait their turn. A whole number from 1 |
| `cpuMs` | The CPU time, in milliseconds, one render may take. A whole number from 1000 |
| `memoryMb` | The memory, in MiB, one render may hold: its document, the files it reads, its fonts, its PDF. A whole number from 128 |

### Guarantees

| Guarantee | Cases |
|---|---|
| A render gives the PDF of the app's Typst files and the call's own, with `main` either; the same call gives the same bytes | [typst-render](../conformance/cases/typst-render.json) |
| Two runtimes give the same call the same bytes: the document's identifier is the call's identity and the fonts are in the order app contract § Rendering gives | *not yet a case* |
| A deploy with a Typst file under `call/` is refused | *not yet a case* |
| `datetime.today()` is the call's `today` and `sys.inputs` its `inputs`; a call without `today`, or with an input that isn't a string, is refused as invalid | [typst-today-and-inputs](../conformance/cases/typst-today-and-inputs.json) |
| A render reads nothing but the app's Typst files and the call's: a package, a path outside them and a path with `..` above `/` are each a compile error, saying which | [typst-reads-nothing-else](../conformance/cases/typst-reads-nothing-else.json) |
| A document's errors reject the render with `typst: compile failed`, then each error with its place | [typst-compile-errors](../conformance/cases/typst-compile-errors.json) |
| The base fonts are there: a document set in each base family is set in it | [typst-base-fonts](../conformance/cases/typst-base-fonts.json) |
| A font file among the app's Typst files is a font a document can use; a font in a call's files is not | [typst-app-fonts](../conformance/cases/typst-app-fonts.json) |
| A render that runs past `cpuMs` is stopped promptly with `typst: stopped at its CPU limit`; the app, and its next render, go on | [typst-cpu-limit](../conformance/cases/typst-cpu-limit.json) |
| A render that holds more than `memoryMb` is stopped with `typst: stopped at its memory limit`; the app, and its next render, go on | [typst-memory-limit](../conformance/cases/typst-memory-limit.json) |
| With `renders` renders running, another waits for its turn, then renders | [typst-waits-its-turn](../conformance/cases/typst-waits-its-turn.json) |
| A render that hasn't started within 30 seconds is refused with `typst: busy` | [typst-busy](../conformance/cases/typst-busy.json) |
| The apps waiting take turns: one app's renders don't hold another's back by more than one render of each app ahead of it | [typst-turns](../conformance/cases/typst-turns.json) |
| A call whose files and inputs come to more than 16 MiB is refused with `typst: too large` | [typst-too-large](../conformance/cases/typst-too-large.json) |
| An app's Typst files are never served: a request for one's path reaches the app | [typst-files-not-served](../conformance/cases/typst-files-not-served.json) |
| A render runs outside the app: no other app's memory or CPU limit is spent on it, and it can't reach the app's storage, the host's keys or another app's anything | *by review* |

The cases need `cpuMs` of at least a second and at most 15:
`typst-waits-its-turn` keeps every render busy that long, `typst-turns`
three rounds of renders in one case's 60 seconds, and `typst-memory-limit`
holds memory by
doubling an array, which reached 1 GiB in 0.7 s in the prototype below, so
a `memoryMb` far larger than that may need more CPU to reach.

The Rust runtime's prototype (`outposts/proto/typst`) measured a renderer
for this profile: one WebAssembly build of Typst 0.15.1, with no imports,
gave the same PDF as native Typst, byte for byte, in Wasmtime, V8 and
celld. In Wasmtime, about twice native's time: a letter in 9 ms, a 32-page
report with 96 tables in about 500 ms, in 105 MiB. A process running it,
the module compiled ahead of time, held 14 MiB loaded and 137 MiB at its
peak, and each render's memory was freed as it ended.

## cli-sign-in/1

The CLI signs in as a person: `legible-app login` gets a token that calls
the host's API as whoever approved it in their browser, so what the CLI
does (a deploy, a pin, an export) is logged under a name, not the deploy
token's nobody. A promise to whoever runs the host that the token is
handed only to a program on the computer of the person who approved it,
only once they have said yes on the host's own page, and that it ends
when they sign out. And a promise to whoever writes a CLI that it signs
in the same way with every runtime that claims this. `cli/login.mjs` is
the CLI's side.

It needs the adapter's `signOutEverywhere` (conformance/README.md, § An
adapter): what a person does when they sign out.

### Parameters

None.

### The surface

On the host's own hostname. Statuses, the JSON fields named here, the
form's action, the redirect's form, the token's prefix and the words a
guarantee quotes are fixed; the pages' markup and the other words of a
refusal are the runtime's own.

| Request | Answer |
|---|---|
| `GET /auth/cli?state=&challenge=&port=` (or `paste=1` in place of `port`) | For a person signed in at the host (a `GET` from nobody is redirected to sign in, coming back here): a page asking them to confirm that the CLI on their computer may act as them at this host, with a form whose `action` is `/auth/cli`. `state` is 16 to 64 characters of `A-Za-z0-9_-`; `challenge` the PKCE `S256` challenge (RFC 7636) of a verifier only the CLI knows, 43 characters; `port` a port from 1024, where the CLI listens on `127.0.0.1`. Any of them wrong, or neither `port` nor `paste=1`: `400` |
| `POST /auth/cli` | The form, URL-encoded, from the host's own origin (another origin: `403`; nobody signed in, or a session that signing out ended: `401`): a `302` to `http://127.0.0.1:<port>/callback?state=<state>&code=<code>`, or with `paste=1`, a page showing the code for the person to paste. A browser holds a form's redirects to the page's `form-action` policy, so the page's policy, if it has one, lets its form lead to `http://127.0.0.1`. The code works once, within five minutes, and only with its verifier |
| `POST /auth/cli/token`, JSON `{ code, verifier }` | With no `Origin` header (with one: `403`): `200` and `{ token, exp, user }`. `token` starts `cli.`; `exp` is when it ends, in seconds since 1970, at most 12 hours on; `user` is `{ sub, tier, name, email }`, `email` `null` where there is none. A code spent, expired or unknown, or a verifier that isn't the challenge's: `400` |

The token is sent as `Authorization: Bearer <token>` on the host's
`/api/` requests, and stands for the person who approved it, at their
tier, as their own session there would: a signer's token does what a
signer may, staff's what staff may. A write with it needs no `Origin`.
It is never a session anywhere else: not on the host's pages, and not on
any app's hostname.

### Guarantees

| Guarantee | Cases |
|---|---|
| A signed-in person who confirms on the host's page gets a code at `127.0.0.1` on the CLI's port, or on the page with `paste=1`, which the CLI trades with its verifier for a `cli.` token that calls the host's API as them | [cli-sign-in-exchange](../conformance/cases/cli-sign-in-exchange.json), [cli-sign-in-paste](../conformance/cases/cli-sign-in-paste.json) |
| A person's browser follows the confirmation to the CLI: nothing on the page stops the way to `127.0.0.1` | [cli-sign-in-browser](../conformance/cases/cli-sign-in-browser.json) |
| A code works once and only with its verifier | [cli-sign-in-code-once](../conformance/cases/cli-sign-in-code-once.json) |
| Nothing is handed out without the person confirming on the host's page: the page needs them signed in, refuses a malformed request, and its form is refused from another origin or from nobody | [cli-sign-in-confirm](../conformance/cases/cli-sign-in-confirm.json) |
| A write to the API with the token needs no `Origin` | [cli-sign-in-writes](../conformance/cases/cli-sign-in-writes.json) |
| The token is traded only by a program: a request with an `Origin` gets `403`, whatever its code | [cli-sign-in-not-a-browser](../conformance/cases/cli-sign-in-not-a-browser.json) |
| The token is the person's, at their tier: staff's gets `401` where staff would, and a token that isn't one gets `401` | [cli-sign-in-tier](../conformance/cases/cli-sign-in-tier.json) |
| Signing out everywhere ends the person's tokens too | [cli-sign-in-sign-out](../conformance/cases/cli-sign-in-sign-out.json) |
| A token lasts at most 12 hours, and a code at most five minutes | *by review* |
| A token is never a session on the host's pages or on an app's hostname | *by review* |

## cli-deploy/1

The CLI deploys an app straight to a host: `legible-app deploy` sends the
bundle `legible-app build` wrote, whole, in one request, and the host
installs all of it or nothing. A promise to whoever writes a CLI that a
deploy is the same request at every runtime that claims this, and to
whoever runs the host that a deploy is one act by one signer, with nothing
stored apart from the app it belongs to. Apps are small, so a deploy sends
every file every time. `cli/deploy.mjs` is the CLI's side.

### Parameters

None.

### The surface

On the host's own hostname, with what `/api/` takes: a signer's session
(writes from the host's own origin), a signer's `cli.` token
(cli-sign-in/1), or the host's deploy token.

| Request | Answer |
|---|---|
| `POST /api/apps`, JSON `{ bundle, files }` | `bundle` is `bundle.json` as `legible-app build` writes it (contract § The bundle and its hash); `files` holds every static and Typst file the bundle names, once each, base64, under its SHA-256 in hex. Installed: `200` and `{ installed: true, id, version, bundleHash }`, and the app runs at that version. Refused: `400` and `{ installed: false, message }`, and nothing changes: not the app installed, and no file kept. A file the bundle names that isn't in `files`, or whose bytes aren't its hash, is refused, whatever the host already holds. Nobody signed in, or below signer: `401` |

The checks a deploy makes of the bundle itself (its manifest, its version
rising, its files' sizes) are the contract's, and its refusals say which
failed.

### Guarantees

| Guarantee | Cases |
|---|---|
| A signer's CLI deploys an app and its files in one request, and nobody signed in can't | [cli-deploy-whole](../conformance/cases/cli-deploy-whole.json) |
| A deploy is whole or refused: one missing a file, or with a file that isn't its hash, installs nothing | [cli-deploy-whole](../conformance/cases/cli-deploy-whole.json) |

## guests/1

Some of the people who use a host are from outside the organization:
consultants, an auditor, a vendor's reviewer. A host that claims this
profile signs them in as **guests**. A guest reaches only the apps named
for them, and only until a set date. This is a promise to whoever runs the
host that inviting someone for one engagement gives them that engagement
and nothing more, and that their access ends without anyone having to
remember to remove them.

Who is a guest, who names their apps and sets their end, and how they
sign in are the host's own (in outpostd, an admin, with a passkey invite:
outposts' `docs/experiments/passkeys.md`). Apps never see any of it:
`legible-user` is the app contract's, the same for a guest as for anyone,
so an app keeps no rule about guests and runs the same on a host that
doesn't claim this profile.

It needs the adapter's `session(person, app)` to sign in a person given
as a guest, or as from outside (conformance/README.md, § An adapter).

### Parameters

None.

### Words

- **A guest** is a person the host signs in as one. Each guest has the
  apps named for them, and an end: the moment their access stops. A guest
  always has an end.
- **Outside** is a person with no identity from the organization's
  identity provider, who signs in by another means, such as a passkey.
  The host works it out from whether the person has such an identity, not
  from how they signed in this time: a member with one who signs in with a
  passkey isn't outside. Nobody sets it. Every
  guest is outside. A person who isn't a guest can be outside too, such as
  the organization's consultant who keeps its host.
- **A guest's tier** is `staff` or `signer`, as anyone's is, and an app
  sees it as it would anyone's. A guest who is a signer signs only in the
  apps named for them.

### Guarantees

| Guarantee | Cases |
|---|---|
| A guest reaches only the apps named for them: the host gives them no session at any other app | [guests-named-apps](../conformance/cases/guests-named-apps.json) |
| An app can't tell a guest from anyone else: `legible-user` holds the app contract's members alone, the tier among them as for anyone | [guests-unseen](../conformance/cases/guests-unseen.json) |
| A guest can't sign in after their end, by any means, and nothing they hold lasts past it: a session at the host or an app, a CLI token (`cli-sign-in/1`), a native app they enrolled (`native-apps/1`) | *not yet a case* |
| A change to the apps named for a guest, or to their end, signs them out everywhere | *not yet a case* |
| A guest who is a signer approves no release and trusts no publisher (`releases/1`) | *not yet a case* |
| A runtime that claims `archive/1` tells the archive, each time a person signs in to it, whether they are a guest and whether they are outside, as they are at that moment | *by review* |

The cases for a guest's end, and for changing their apps, wait on an
adapter that can move a host's clock and name a guest's apps between steps.
A guest who is a signer needs a person the conformance cases don't have
yet.

## Coming next

Each as its own pull request, with its cases:

- **`catalogs/1`:** apps from a publisher's catalog, which the host
  polls, and updates within what was approved. Claimed only with
  `releases/1`.
- **`archive/2`:** deliveries (uploads, feeds, what the host sends),
  intents with files, filed into folders with their files, read from the
  journal (`journal/1` § Reading the journal); and redaction, once
  `journal/1` has it.
