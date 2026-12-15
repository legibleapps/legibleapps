# Conformance

The checks a runtime has to pass to run Legible Apps: one case for each
guarantee in the [app contract](../spec/app-contract.md), and for each in a
[runtime profile](../spec/runtime-profiles.md) the runtime claims. They test the
runtime, not an app. Any runtime that implements the contract should pass
them; the reference runtime (on celld) and the Rust one each run them on
every change.

```sh
CONFORMANCE_ADAPTER=./my-adapter.mjs node --test --test-reporter=tap conformance/run.test.mjs
```

The output is [TAP](https://testanything.org/): one test per case, named
`<id>: <title>`, and for a failure the step that failed and why. Each
guarantee the contract marks *not yet a case* is reported as a TODO, so a
run says what it doesn't cover; a case whose actions the adapter can't do is
reported as skipped, not passed.

A case the adapter declares a known gap of its runtime (`knownGaps`, §
An adapter) still runs: failing, it is reported as a TODO that says why,
and passing, as a failure, so a gap is never counted as a pass and never
outlives its fix.

A guarantee of a claimed profile marked `*by review*` (one no case can see
from outside) is reported as `by review: <profile>: <guarantee>`, skipped,
never passed.

A case of a profile the runtime doesn't claim is skipped as `not claimed:
<profile>`, and each profile has a line of its own, `profile <name>`, that
says whether it is claimed and with which parameters. A case of a profile
the runtime does claim always runs: if the adapter lacks what it needs, it
fails rather than being skipped.

## What's here

| Path | What it is |
|---|---|
| `cases/<id>.json` | One case per file, named for its id |
| `apps/probe` | A staff app with no files and a daily job: it serves a page with a form, reports what reached it, answers `legible:time`'s calls one at a time and says what it finds of `Intl`, tries what the runtime must refuse, hands out and keeps its own actor token, keeps records by key, applies the two intents it declares (`probe.pair` at `staff`, `probe.decide` at `signer`) and the reserved ones, reports a record's content hash and whether it is the one Legible Records defines, accepts WebSockets, waits on another request or a timer, runs past its CPU limit, and exercises its storage (key-value, transactions, the SQL cursor, refused SQL, writes to the schema table and to an FTS5 index's own tables, `blockConcurrencyWhile` waiting on a call to the runtime) |
| `apps/probe-files` | A staff app with static files, for the policies an app with files gets; it also tries to sign with a token it's given |
| `apps/probe-icon` | Never installed at start: the icon cases install it, each under an id of its own with an `icon` of its own (it has none). Its files are a page, `icon.svg` and `icon.png` (each 32×32, the SVG holding the text `probe-icon-svg`), and `big.svg`, over 64 KiB, holding `probe-big-svg`. It answers its fallback page |
| `apps/probe-egress` | A staff app that declares one credential and streams of two types of its own, with their schemas: `observations` and `copies`, which several cases share, and one stream for each case that needs its own (`results`, `pages`, `written`, `w-refused`, `w-later` and the rest). It publishes through `replace` and through writers |
| `apps/probe-job` | A staff app with a daily scheduled job (its module's default export): the job keeps what it was given in `STATE` and what `legible:time` answered it and can run code without awaiting for a while; `App` reads that back, counts in memory, and exercises `STATE` |
| `apps/probe-memory` | A staff app with a daily job and one stream, for `memory-limit/1` and `streams-bounded/1`: it holds as much memory as a case asks, as JavaScript objects or `ArrayBuffer`s, in a request, a transaction or its job; and its job publishes a set of almost 16 MiB through a writer while holding all but `headroomMb` of its limit |
| `apps/clash-one`, `apps/clash-two` | Installed by `feed-ids-at-deploy`, never at start: their streams would share a feed stream id |
| `apps/probe-app-scheduled`, `apps/probe-no-job` | Installed by `scheduled-is-a-job`, never at start: one has `App.scheduled()`, the other a schedule and no job, and a deploy refuses both |
| `apps/probe-emits-approval`, `apps/probe-emits-trust`, `apps/probe-id-host` | Installed by `emit-reserved-types` and `reserved-app-ids`, never at start: one emits `org.legibleapps.app-approval` v2, one `org.legibleapps.publisher-trust` v3, the third has the id `host`, names the runtime keeps for itself, and a deploy refuses each |
| `apps/probe-no-schema`, `apps/probe-stamp-ref` | Installed by `records-deploy-refused`, never at start: one declares a record type with no schema, the other a type whose schema stamps a `ref(person)` field, which a runtime can't fill, and a deploy refuses each |
| `apps/probe-typst` | Never installed at start: a staff app that renders with `typst/1`, which each of its cases installs under an id of its own (a runtime that doesn't claim the profile refuses it, which `typst-unavailable` checks). Its Typst files (`typst/`) are a template, an image and a font of its own (Atkinson Hyperlegible, OFL, with its licence), and documents that fail on purpose: one that shows its `today` and `inputs` in its error, one that loops, one that holds more and more memory, and ones that read a package, a path outside its files and one above `/`. Its code carries a second font (Atkinson Hyperlegible Mono, OFL), which it gives in a call's files to show a call can't add one. It answers with the PDF it got (whether it is one, its SHA-256 and the fonts it names) or the render's error as text, `422` |
| `apps/probe-native` | Never installed at start: the `native-apps/1` cases install it, each under an id of its own (some with `nativeEnroll` in place of its `enroll`), and a runtime that doesn't claim the profile refuses it (`native-apps-unavailable`). Native apps may call five of its paths; people any. It reports who reached it and with what headers, remembers every path that woke it, has a file whose path it also answers itself, tries to sign a record, and lists, gets and revokes its native apps |
| `apps/probe-release` | Never installed at start: the `releases/1` cases pack it as a signed release, each under an id of its own (and `releases-bound` tries to deploy it over one), and it answers with its id and version, so a case sees which release runs |
| `run.test.mjs` | The runner |
| `profiles.mjs` | Reads the profiles, their parameters and their cases from `spec/runtime-profiles.md`, for the runner and `test/contract.test.mjs` |

The probe apps use only the app contract. A runtime installs them as it
installs any app.

Cases run one at a time, in file name order, against one runtime, and some
change it (`egress-rules` sets a credential, `feed-ids-at-deploy` installs
an app). A case that relies on a state sets it up itself.

## A case

```json
{
  "id": "sign-only-on-non-get",
  "title": "A record is signed only in a request other than GET or HEAD",
  "steps": [
    { "app": "probe", "as": "sam", "path": "/emit?type=example.probe.note",
      "says": "so an emit in a GET is refused",
      "expect": { "status": 403, "bodyIncludes": "no actor token" } }
  ]
}
```

A case of a runtime profile says so, and may use the parameters the runtime
declared for it:

```json
{ "id": "memory-limit-within", "requires": ["memory-limit/1"], "steps": [
  { "app": "probe-memory", "as": "alice", "path": "/hold?mb={param:memoryMb}&times=0.5", "expect": { "status": 200 } }
] }
```

A case may instead be for a runtime *without* a profile, which must then
do something else, such as refuse an app that needs it. It lists the
profile under `unless`, and a runtime that claims it skips the case as
`claimed: <profile>`:

```json
{ "id": "typst-unavailable", "unless": ["typst/1"], "steps": [
  { "action": "install", "appDir": "probe-typst", "id": "typst-unavailable", "version": 1,
    "expect": { "installed": false, "messageIncludes": "typst/1 is not available here" } }
] }
```

A case under the app contract requires nothing; a profile's cases require
it. `test/contract.test.mjs` checks both, and that each `{param:<name>}`
is a parameter of a profile the case requires.

Steps run in order. Most are one request:

| Field | Meaning |
|---|---|
| `app` | The app's id, whose hostname the request goes to; `archive`, the archive's (`archive/1`). Absent: the host's own hostname |
| `as` | Who makes it, signed in: `alice` (staff), `sam` (signer), `gail` (staff, a guest named for `probe` alone, for `guests/1`), `gwen` (a signer, a guest named for `probe` alone, for `archive/1`), or `otto` (staff, a member from outside the organization, for `archive/1`). Absent: nobody |
| `sessionAt` | Use the person's session at this other app instead (to show it isn't accepted) |
| `priorSession` | `true`: use the session the person had there before the case's `signOutEverywhere` (to show it no longer opens). Without it, a step after the sign-out signs in again |
| `method` | Default `GET` |
| `path` | Path and query |
| `headers` | Extra request headers. In a value, `{app}` is the app's origin, `{challenge:<key>}` the PKCE challenge of a native app key's verifier and `{nativeId:<key>}` the id it enrolled as (`native-apps/1`), `{host}` the host's, `{app:<id>}` another app's, `{param:<name>}` a parameter the runtime declared for a profile the case requires, and `{publicKey:<publisher>/<id>}` the public key of the runner's publisher key of that name (in `path` and `body` too) |
| `body` | A request body, sent as `text/plain` unless `headers` says otherwise |
| `release` | The body is a signed release the runner packs (below), sent as `application/zip` |
| `says` | What the step shows, for the report |
| `expect` | What must be true of the response, below |
| `saveBodyAs` | Save the response body under a name; `{var:<name>}` in a later step's `path`, `headers` or `body` is that body |
| `saveJson` | `{ "<name>": "<key>" }`: save a top-level key of a JSON body, as text, under a name, used as `{var:<name>}` is. The key may instead be a path of keys and list indexes joined by dots, a negative index counting from the end: `"entries.0.log.seq"` |
| `saveQuery` | `{ "<name>": "<parameter>" }`: a query parameter of the redirect's `Location`, saved under a name |
| `native` | Sign the request as a native app (`native-apps/1`): a key's name, or `{ key, tamper, signFor }`. The runner makes a key pair (P-256 and ML-DSA-65) for each name the first time a case names it, kept for that case. `tamper`: `skew` (made ten minutes ago), `body` (a body signed other than the one sent), `unenrolled` (a key never enrolled), or `p256` or `mldsa65` (that one of the two signatures made with another key); `signFor`, an app id whose hostname the signature names instead |
| `enroll` | In place of `path`, `method` and `body`: the key enrolls, as the profile says, `{ key, via, with, label }`: `via` `token` or `code`, `with` the token or code (placeholders filled). To see refusals: `proof` `wrong` (another key pair's), `p256` or `mldsa65` (that signature another key's) or `none`, `verifier` `wrong`, and `shares` `{ from, half }` for a new pair whose `p256` or `mlDsa65` key is the named key's. A `201` makes the key enrolled, as the id the answer gave |
| `replay` | In place of `path`, `method` and `body`: a key's name, whose last signed request is sent again exactly as it was |
| `saveForm` | `{ "<name>": "<path>" }`: from an HTML body, the form whose `action` is that path, as a browser would send it: each `input`'s `name` and `value`, URL-encoded, saved under a name. Nothing else of the page's markup is read |
| `retrySeconds` | Try again until `expect` holds or this many seconds pass, for what a runtime does in the background |
| `delayMs` | Wait this long before sending |
| `delaySeconds` | Wait this many seconds first, on any step; may be a declared parameter (`"{param:lossSeconds}"`) |
| `background` | Send it and go on to the next step at once, under this name; its `expect` is checked at the step `{ "await": "<name>" }`, which every case with a `background` step has |
| `mayFail` | A request a crash may cut off: no answer at all passes (signing in included); an answer is checked against `expect`. On an action, the action's failure passes, for one the runtime may refuse to come back from |

`expect` may hold any of:

| Field | Passes when |
|---|---|
| `status` | the status is exactly this |
| `statusAtLeast` | the status is at least this |
| `headers` | each named header has exactly this value (placeholders as above) |
| `headersAbsent` | none of these headers is present |
| `headerStartsWith` | each named header starts with this |
| `bodyIncludes`, `bodyExcludes` | the body does, or doesn't, contain this text (placeholders filled) |
| `minSeconds` | the answer took at least this long (for a call that has to wait) |
| `maxSeconds` | the answer took at most this long (for a limit that must stop something in time) |
| `json` | the body is JSON, and each top-level key named has this value |
| `jsonAbsent` | the body is JSON, and has none of these top-level keys |
| `either` | a list of expects: any one of them holds, as a whole |
| `entries` | the body is an access-log page (`access-log/1`), and for each object listed, some entry has everything it names: each key, recursively, and text equal to a value's text (`{var:<name>}` filled) |
| `entriesAbsent` | no entry has everything one of these names |
| `entriesHave` | every entry has each of these keys |
| `entriesCount` | the page has exactly this many entries |
| `records` | the body is the host's records export (`{ records: [...] }`, `releases/1`), and for each object listed, some record has everything it names, as `entries` |
| `recordsVerified` | `true`: every record on that page has its own `signature` that verifies, as the contract's § A record's signature says, by a key in the host's key set at `/.well-known/legible-records/keys.json` |
| `signedRecord` | the body is JSON, and its member of this name is a record whose own `signature` verifies the same way, and covers its stamped `by` |
| `journal` | `true`, or `{ after, newest, entries, files }`: the body is a page of the journal (`journal/1`), or of the archive's own history (`archive/1`), checked whole, below |
| `filed` | `true`: the body is a folder's page of items (`archive/1`), each checked, below |
| `bundle` | `true`, or `{ intents, intentsAbsent, bodies, bodiesAbsent }`: the body is an export from the archive (`archive/1`), checked, below |

A `minSeconds` or `maxSeconds` may instead be `{ "param", "times", "plus" }`:
a parameter of a profile the case requires, times `times` (1 if absent),
plus `plus` seconds (0), for a time that depends on what the runtime
declared. `{ "param": "cpuMs", "times": 0.002, "plus": 1 }` is twice
`cpuMs` in seconds, and one more.

`journal` checks every entry on the page, as `journal/1` defines it: an
`org.legiblerecords.intent` v1, `produced_by.app` `host`, its `id` ending
in its `output`'s app id; numbered one more than the entry before it on
the page, and its `log.prev` that entry's content hash (its canonical line
without `produced_by`, `source` and any op's `body`, SHA-256); its `sig`
verifying, by a key in the host's key set, over `legible-records/v1
intent\n` and its canonical line without `sig` and bodies, and not under
another context; each remove naming the hash it removed; and each put's
body on the page, its bytes' SHA-256 its attachment's, the record's
canonical line and `\n`, of the op's type and key, its content hash the
op's; and each file the page lists for an entry named by a member
`sha256` in one of its puts' bodies. The runner remembers each entry a case reads, so an entry read in a
later step is checked against it, and against the one before it read
earlier: a chain across pages. `after` is the `seq` the first entry
follows, and `newest` the page's `newest` (each a number, or text with
placeholders filled); `entries` holds one object for each entry on the
page, in order, each matched as `entries` matches but with `null` for a
member that must be absent (an op's `previous`, on a create). A list is
matched by its indexes, and `length`: `{ "length": 1, "0": { … } }`. `files`
holds one list for each entry on the page, in order: the SHA-256s of the
files the page lists for it, in the order given, `[]` for none.

`filed` checks each item of `entries`, as `archive/1` defines one: its
`entry` an intent signed by a key in the host's key set under the
`intent` context, with no op's `body`, its `seq` the entry's; one of the
entry's puts the item's type, key and content hash; and its `body` that
record's canonical line and `\n`, its content hash the item's.

`bundle` opens the body's bytes as a Legible Records bundle and checks it
with the Legible Records tools: its signature by a key in the archive's
key set (`/.well-known/legible-records/keys.json` on the archive's
hostname), the publisher that hostname; the bundle sound (hashes, file
list); `records/intent.ndjson` sorted by `id`, each intent's `sig` by the
host's key set as above; and each body an op points at in the bundle, its
bytes' SHA-256 the attachment's and its content hash the op's. `intents`
are matched as `entries` matches; `bodies` are record keys whose put
carries its body, and `bodiesAbsent` keys whose put is named without one.

Messages a runtime gives (such as `record type not granted`) are part of
the contract where a case checks them; the contract says which.

A step with `browser` opens a page in a real browser (Chromium, through
Playwright), for what only a browser shows: which script a page actually
runs, whatever headers it was sent.

| Field | Meaning |
|---|---|
| `browser` | The path to open, at `app`'s hostname |
| `as` | Who opens it: the browser signs in at the host first (the adapter's `browserSignIn`), then goes through the runtime's own exchange with the app |
| `click` | *Optional.* A CSS selector to press once the page has loaded, as a person would (a form's button); the rest of the step reads the page it leads to |
| `listen` | *Optional.* A port the runner listens on at `127.0.0.1` while the step runs, answering every request with an empty page, as a program on the person's computer would (a CLI waiting for its sign-in) |
| `waitMs` | How long to let the page run after it loads (default 300) |
| `expect.status` | The page's status |
| `expect.evaluate`, `expect.equals` | A JavaScript expression evaluated in the page, and the value it must equal |

Without Playwright installed, a case with a browser step is skipped, and
says so.

A step with `action` asks the runtime to do something a person or a clock
would, rather than answering a request:

| `action` | Fields | Does |
|---|---|---|
| `runSchedule` | `app` | Runs the app's job now, as its schedule would |
| `setCredential` | `credential`: `{ name, host, auth, allow, rate, apps }` (below) | A signer sets an egress credential with these rules. Its secret is the runner's, and the runner's mock vendor checks it |
| `install` | `appDir`, `id`, `version`, `nativeEnroll`, `icon`, `expect: { installed, messageIncludes }` | Deploys `apps/<appDir>`, as a signer's real deploy would, and checks whether it was refused and why. `nativeEnroll` replaces its manifest's `nativeApps.enroll`, and `icon` its manifest's `icon` |
| `enableNativeApps`, `disableNativeApps` | `app` | A signer turns native apps on, or off, for the app (`native-apps/1`) |
| `enrollmentToken` | `app`, `label`, `saveAs` | A signer creates an enrollment token for the app, with the label; the runner saves it under `saveAs` |
| `revokeEnrollmentToken` | `app`, `token` | A signer revokes the token (placeholders filled) |
| `revokeNativeApp` | `app`, `key` | A signer revokes the native app that key enrolled as |
| `cliDeploy` | `appDir`, `id`, `version`, `token`, `tamper`, `expect: { deployed, messageIncludes }` | Deploys `apps/<appDir>` with `token` through the CLI's own code (`cli/deploy.mjs`, `cli-deploy/1`), and needs no adapter method. `tamper` changes the request first: `dropFile` leaves a file the bundle names out, `alterFile` sends other bytes under a file's hash |
| `signOutEverywhere` | `who` | The person (`alice` or `sam`) signs out at the host. The runner keeps the sessions it held for them as their prior sessions, for `priorSession`, until the case ends, and signs them in again when a later step needs it |
| `exchangeSession` | `who`, `app`, `priorSession`, `expect: { session }` | The person's session at the host (with `priorSession`, the one from before they signed out) is traded for one at the app, as signing in at an app does: `session` says whether the host gives one |
| `crash` | | The runtime stops without warning, as a killed process does, and starts again on what it had stored (`durability/1`) |
| `scanOffNode` | `find`, `absent` | The off-node copy (the adapter's `offNode()`): each of `find` is in it as the runtime reads it back (`plain`, the control), and none of `absent` is in its bytes or its objects' names (`raw`), as text, base64, base64url or hex (`offnode-encrypted/1`) |
| `tamperOffNode` | `kind`, `app` | Someone with the bucket changes the off-node copy of `app`'s own database: `flip` one byte of its newest object, or `substitute` an older object's bytes for the newest's (`offnode-encrypted/1`). After the case, pass or fail, the runner calls the adapter's `recover()` |
| `loseNode` | | The node is lost: everything on it but the runtime's off-node storage, and the runtime is rebuilt from that (`node-loss/1`). The runner forgets every session, so later steps sign in again |
| `scanAtRest`, `scanLogs`, `scanAnswers` | `find`, `absent` | What the runtime keeps (the adapter's `atRest()`), what it logged (`logs()`), or every answer the case's requests have got so far (status, headers and body; no adapter member) holds each of `find`, a control that shows the scan sees it, and none of `absent` as text, base64, base64url or hex. `{secret}` is the token the cases' bearer credentials carry, `{clientSecret}` the OAuth client secret (`sealed-secrets/1`) |

`setCredential`'s fields, as a case writes them:

| Field | Form | Example |
|---|---|---|
| `name` | the credential's name | `"probe-vendor"` |
| `host` | a DNS name with a dot | `"vendor.test"` |
| `auth` | the kind (contract § Calling out): `"bearer"`, `"oauth-client-credentials"` or `"github-app"`. The runner gives the secrets, which its mock vendor checks | `"bearer"` |
| `tokenPath` | for `oauth-client-credentials`: where the token is minted, on `host` | `"/oauth/token"` |
| `clientSecret` | for `oauth-client-credentials`, only to replace the runner's: a secret the vendor refuses | `"not-the-vendors-secret"` |
| `allow` | a list of `"METHOD /path"`, each one rule | `["GET /allowed"]` |
| `rate` | `"<n>/minute"` or `"<n>/hour"` | `"6/minute"` |
| `apps` | the app ids the credential names | `["probe-egress"]` |

An adapter turns these into its runtime's own credential, sealed as a signer
would seal it. Besides the case's fields, `setCredential` gets the runner's
secrets: `token` (for `bearer`), `clientId` and `clientSecret` (for
`oauth-client-credentials`), and `appId`, `installationId` and
`privateKey`, an RSA key in PKCS #1 PEM made for the run (for
`github-app`). The mock vendor mints tokens at `POST /oauth/token` and
`POST /app/installations/<id>/access_tokens`, and says in each answer
which kind's token a call carried and which of them it was, so a case sees
a token reused and minted again; `GET /revoke` makes it refuse every token
it has minted.

`install` may also give `id` and `version`: the app is deployed with its
manifest's `id` and `version` set to these.

A `release`, for the [`releases/1`](../spec/runtime-profiles.md#releases1)
cases, is packed by the runner as a publisher would with the CLI's `release`
(`cli/release.mjs`), so a runtime needs no tooling of its own:

| Field | Meaning |
|---|---|
| `app` | The folder under `apps/`; `probe-release` if absent |
| `id`, `version` | The manifest's `id` and `version`, set in a copy of it |
| `sequence` | The release's sequence. Its text is `<id> <sequence>` |
| `key` | `<publisher>/<id>`, such as `acme.example/k1`: signed with the runner's key of that name, made the first time a case names it and kept for the run. Absent: unsigned |
| `damage` | `tamper`: one byte of the app's bundle changed after signing. `substitute`: the app's bundle replaced, after signing, by the bundle of another build of the app (its version 100 higher), whole and consistent, so only the signed manifest's hashes tell. Both through `release-damage.mjs` |
| `bundleHashAs` | Save the app's bundle hash (the contract's § The bundle and its hash) under a name, used as `{var:<name>}` is |

## An adapter

An adapter is an ES module whose `start({ apps, bundles, vendor })` gets a
runtime running with those apps installed, and returns the members below.

- `apps` are the apps' folders.
- `bundles` are the same apps already built, in the same order, as the
  contract defines a bundle (§ The bundle and its hash): each
  `{ dir, manifest, code, assets, typst }`, with each static file, and
  each Typst file of an app that renders, at `dir/files/<sha256>`. The runner builds them with this repository's
  the CLI's `build`, so a runtime can install bundles and needs no build tool
  of its own.
- `vendor` is the origin of the runner's mock vendor: the runtime's egress
  calls, whatever host a credential names, go there. This is for tests only.
  A runtime checks a call against the credential's host and rules exactly
  as it would without it, and only then sends it to `vendor` instead of
  `https://<host>`. Nothing an app sends can choose it, and a production
  runtime refuses it (as the egress proxy refuses `EGRESS_TEST_UPSTREAM`
  outside tests).

| Member | Does |
|---|---|
| `name` | The runtime's name, for the report |
| `url(app)` | The origin of an app's hostname, or of the host's for `null`. For `archive/1`, `url("archive")` is the archive's |
| `session(person, app)` | Signs `person` (`{ sub, name, tier, guest?, apps?, outside? }`) in, as a guest named for the apps listed in `apps` (their ids) when `guest` is `true` (`guests/1`), their end after the run, and as from outside the organization (with no identity from its identity provider, as every guest is) when `outside` is `true`, and returns the `Cookie` header a browser would then send to that app (or to the host, for `null`; for `archive/1`, to the archive, for `"archive"`, through the host's exchange) |
| `subject(person)` | For `archive/1`: `person`'s subject id, as the host names them and a signer gives it in `{ "kind": "person", "id": … }` to make them a member or a reader. A case gets it with the action `subject` (`who`, and `saveAs`, the name of the value it saves) |
| `request(url, { method, headers, body })` | Makes one request (`body` a string, or bytes for a release), following no redirects, with the path exactly as the URL has it (`.` and `..` segments not resolved), and returns `{ status, headers, body }`, with header names in lowercase; an accepted WebSocket handshake is `101`. For `archive/1`, it also returns `bytes`, the body as bytes, which an export (a zip) needs |
| `signOutEverywhere(person)` | *Optional.* The person signs out at the host, as its own sign-out page has them do it (the reference runtime: `POST /auth/logout` from the host's origin, with their session there). Sessions the adapter keeps for them are forgotten: the next `session` signs in again |
| `appSession(hostCookie, app)` | *Optional.* The second half of `session`: trades a session at the host (its `Cookie` header, as `session(person, null)` gave it) for one at the app, without signing anyone in. Resolves to the app's `Cookie` header, or to `null` if the host gives none |
| `runSchedule(app)` | *Optional.* Starts the app's job now. It resolves once the run has started, whether or not the run then succeeds: a case reads what the job did from the app |
| `setCredential({ name, host, auth, token, clientId, clientSecret, tokenPath, appId, installationId, privateKey, allow, rate, apps })` | *Optional.* Sets an egress credential as a signer would, of any of the three kinds above |
| `install(appDir, bundle)` | *Optional.* Deploys the app (its folder, and the same app built), and returns `{ installed, message }` |
| `atRest()` | *Optional, for `sealed-secrets/1`.* Everything the runtime keeps, as `[{ name, bytes }]`: its storage's files, or their contents as they would read if the runtime compresses or encrypts them as a whole |
| `logs()` | *Optional, for `sealed-secrets/1`.* Everything the runtime's services have logged, as text |
| `offNode()` | *Optional, for `offnode-encrypted/1`.* The off-node copy as `{ raw, plain }`, each `[{ name, bytes }]`: `raw` its objects as the bucket holds them, names included; `plain` the same objects as the runtime reads them back |
| `tamperOffNode(kind, app)` | *Optional, for `offnode-encrypted/1`.* Changes the off-node copy of the app's own database as someone with the bucket could: `"flip"` one byte of its newest object, `"substitute"` an older object's bytes for the newest's |
| `recover()` | *Optional, for `offnode-encrypted/1`.* A fresh runtime after a case that tampered with its copy, which it may rightly refuse to start from: nothing stored, the apps installed as at `start`; resolves once it answers. Keys the operator keeps (the sealing key) carry over, as across a rebuild. Every later case runs on it |
| `loseNode()` | *Optional, for `node-loss/1`.* Deletes everything the runtime kept on the node but its off-node storage, and starts it again from that, with the keys an operator keeps to rebuild; resolves once it answers again |
| `crash()` | *Optional, for `durability/1`.* Stops the runtime without warning (no shutdown it could use to save anything) and starts it again on what it had stored; resolves once it answers again. The runner goes on using the sessions it had, so they must survive a crash |
| `enableNativeApps(app)`, `disableNativeApps(app)` | *Optional, for `native-apps/1`.* Turns native apps on, or off, for an app, as a signer would |
| `enrollmentToken(app, label)` | *Optional, for `native-apps/1`.* Creates an enrollment token for the app as a signer would, and resolves to it: `lan1_<secret>@<app's hostname>` |
| `revokeEnrollmentToken(app, token)`, `revokeNativeApp(app, id)` | *Optional, for `native-apps/1`.* Revokes a token, or a native app, as a signer would |
| `browserSignIn(person)` | *Optional, for browser steps.* A URL that, opened in a browser, signs `person` in at the host |
| `browserLaunchOptions` | *Optional.* Options for launching Chromium, such as how to reach the runtime's hostnames |
| `profiles` | *Optional.* The [runtime profiles](../spec/runtime-profiles.md) the runtime claims, each with the parameters it declares: `{ "memory-limit/1": { memoryMb: 128 } }`. None, if absent. A claim of a profile that isn't defined, or without its parameters, fails the run |
| `knownGaps` | *Optional.* The cases the runtime knowingly doesn't meet yet, each with why: `{ "storage-sql-schema": "celld's SQLite isn't in defensive mode" }`. Such a case still runs. While it fails it is reported as a todo, `known gap: <why>`, with what failed: not passed, and not a failure of the run. Once it passes it fails, until the adapter stops declaring it. A gap that names no case, or gives no reason, fails the run. It is for a guarantee the runtime's own documentation says it doesn't keep, never for a case that is merely inconvenient |
| `stop()` | Stops the runtime and removes what it made |

A case needing an optional member the adapter lacks is skipped. A runtime
that doesn't do something yet should leave the member out, so its cases
are reported as skipped, rather than fake it to pass.

**What an adapter decides for itself:**

- **How it signs people in.** A person is only `{ sub, name, tier }`; the
  runtime gives them an `iss` and an `email` of its own (the reference runtime in development:
  `dev` and `<sub>@example.test`), and no case checks either. A dev sign-in
  that a test can drive is fine, as long as it lives on the host's
  hostname, never an app's, and the app's own sign-in exchange still runs.
- **How it installs, sets credentials and runs a schedule.** The members
  above are the interface; what they send to the runtime is the adapter's
  business, and what survives a restart of a dev runtime isn't part of the
  contract.
- **How a browser keeps its cookies.** A dev runtime served over
  `http://localhost` still has to mark its `__Host-` cookies `Secure`:
  Chromium accepts a `Secure` cookie from `localhost` without TLS, and drops
  a `__Host-` one without `Secure`, so browser steps would never be signed
  in.
- **How long it takes to start,** up to the runner's 180 seconds for
  `start` (the reference runtime's adapter allows it 120). Each case has 60.

The runner caches each session, and runs the cases one at a time.

`archive/1` needs no member of its own beyond `url("archive")`,
`session(person, "archive")`, for `gail` and `gwen` as guests and `otto` as from
outside, `subject(person)` (which gives `gus`'s id without signing him in)
and `request`'s `bytes`: its cases use the archive's HTTP surface, which
the profile defines, and write through the probe app.

The archive's key set names its hostname as its publisher, and Legible
Records takes a publisher only as a domain of two labels or more: a
runtime run on `localhost` runs these cases at a host such as
`outpost.localhost`, which a browser treats as `localhost` too, so its
`Secure` cookies still hold over `http`. `archive-sign-in-return` is a
browser step at the archive's hostname, so `browserLaunchOptions` must
reach it.

`releases/1` needs no member of its own: its cases use the host's own
HTTP surface, which the profile defines, signed in as `sam`.

Each runtime keeps its own adapter and names it in `CONFORMANCE_ADAPTER`:
the runner has no default. The reference runtime's is beside it, and says
in its own header how it starts the runtime, crashes it and loses its node.

## Adding a case

A guarantee in the app contract names the cases that check it, and
`test/contract.test.mjs` fails when a case isn't named there or a name has
no case. So: add the guarantee (or the case under an existing one), add the
case, and probe in `apps/probe` only through the app contract. Then run it
against the code before the change, and see it fail.

## Not yet

- **An actor token's expiry,** which would take five minutes, or a token
  lifetime the adapter can shorten.
- **A mutation check.** A runtime's authors should break each rule it
  enforces, one at a time, and see a case fail; a rule that can be broken
  with every case passing is a gap in the suite. A clean-room runtime's check
  found four, each now a case or listed here: a CPU limit ten times too
  high, `blockConcurrencyWhile` not awaited, waiting counted as CPU time, and
  this token expiry.
