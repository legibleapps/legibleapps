# Legible Apps

Legible Apps is a specification for small web apps that run on a host
someone else operates. It is written so that you can tell what an app is
able to do before you let it run:

- **The manifest declares what an app may do.** The record types it emits
  and reads, the outside services it calls, its schedule and its limits are
  all listed there, and the runtime refuses the rest.
- **Every app is held to the same limits.** No app has a network connection
  of its own, sees a credential, or reads another app's storage.
- **Every record names the code that made it:** the app, its version and
  the hash of its bundle.
- **Releases are signed.** The publisher signs a release, and one of the
  host's signers approves it before it runs.
- **What an app produces is [Legible Records](https://legiblerecords.org).**

**A draft, below version 1.** Names and rules may still change.

| Folder | What it is |
|---|---|
| [`spec/`](spec/) | The app contract, the runtime profiles, and the Workers API an app may use |
| [`conformance/`](conformance/) | `@legibleapps/conformance`: the cases a runtime must pass, the probe apps, and the runner |
| [`bench/`](bench/) | The same workloads on any runtime, timed from outside |
| [`sdk/`](sdk/) | `@legibleapps/sdk`: helpers an app may bundle (`html`, `markdown`) |
| [`cli/`](cli/) | `@legibleapps/cli`: `legible-app build`, `release`, `publish`, `dev`, `check`, and the commands that speak a host's own API |
| [`test/`](test/) | This repository's own tests: `mise run test` |

The SDK, the CLI and the conformance suite are published to npm as
`@legibleapps/sdk`, `@legibleapps/cli` and `@legibleapps/conformance`, at one
version ([RELEASING.md](RELEASING.md)).

A host is what runs apps and keeps an identity: a hostname, a key set, its
signers and its records. A runtime is the software a host runs, which the
conformance cases test. A node is the machine a host runs on.

## Working here

```sh
mise install      # Node, as mise.toml pins it
mise run test     # npm ci, then the tests
```

## Runtimes

Each runtime keeps its own conformance adapter and runs the suite against
itself: from a checkout, `CONFORMANCE_ADAPTER=… mise run conformance`; from the
package, `npx legible-app-conformance ./adapter.mjs`. `legible-app dev` and
`legible-app check` start a runtime to run an app against; today that is the
reference runtime's, from an outposts checkout (`OUTPOST_RUNTIME_DIR`).

## Licences

Everything here but `spec/` is under the Apache License 2.0 ([LICENSE](LICENSE)).
The licence of the specification's text in `spec/` is not chosen yet.
