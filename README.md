# Legible Apps

A specification for small web apps that run on a host someone else
operates, and whose authority can be read before they run: what an app may
do is declared in its manifest, what it can't do is the same for every app,
which code ran is on every record it makes, who published it and who let it
in are signed, and what it produces is [Legible Records](https://legiblerecords.org).

**A draft, below version 1.** Names and rules may still change.

| Folder | What it is |
|---|---|
| [`spec/`](spec/) | The app contract, the runtime profiles, and the Workers API an app may use |
| [`conformance/`](conformance/) | The cases a runtime must pass, the probe apps, and the runner |
| [`bench/`](bench/) | The same workloads on any runtime, timed from outside |
| [`sdk/`](sdk/) | `@legibleapps/sdk`: helpers an app may bundle (`html`, `markdown`) |
| [`cli/`](cli/) | `@legibleapps/cli`: `outpost build`, `release`, `publish`, `dev`, `check`, and the commands that speak a host's own API |
| [`test/`](test/) | This repository's own tests: `mise run test` |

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
itself (`CONFORMANCE_ADAPTER=… mise run conformance`). `outpost dev` and
`outpost check` start a runtime to run an app against; today that is the
reference runtime's, from an outposts checkout (`OUTPOST_RUNTIME_DIR`).

## Licences

Everything here but `spec/` is under the Apache License 2.0 ([LICENSE](LICENSE)).
The licence of the specification's text in `spec/` is not chosen yet.
