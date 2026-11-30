# Benchmark

The same fixed workloads on any Legible Apps runtime, timed from outside, so
runtimes can be compared: the reference runtime (on celld), the Rust one, or
plain Node for the engine alone. Each runtime is reached through its
conformance adapter.

```sh
node bench/run.mjs --adapter ./their-adapter.mjs --out celld.json
node bench/run.mjs --adapter ./my-adapter.mjs --out mine.json
node bench/node.mjs --out node.json                      # plain Node: CPU, JSON and the pull
node bench/run.mjs --compare celld.json mine.json node.json
```

A runtime is reached through its [conformance adapter](../conformance/README.md#an-adapter):
`start`, `session`, `url`, `request` and `stop` are all the benchmark uses.
The benchmark app (`apps/bench`) uses only the app contract.

## What it measures

| Row | Work | Shown as |
|---|---|---|
| `first` | The first request after start: loading the app | ms |
| `hello` | A request that does nothing, 200 times, one at a time: the runtime's own path (routing, the session, rebuilding headers, the policies) | requests a second |
| `parallel` | The same, 16 at a time, 20 each | requests a second |
| `cpu` | 20 million iterations of integer arithmetic | iterations a second |
| `json` | `JSON.stringify` and `JSON.parse` of 100,000 small objects | items a second |
| `sql` | 2,000 single-row `INSERT`s, each its own `exec`, then a `COUNT` and `SUM` | inserts a second |
| `kv` | 2,000 `kv.put`s of a small object, then 2,000 `kv.get`s | puts and gets a second |
| `pull` | A fetcher's pull, less the network: 5,000 invented issues from an invented security scanner, as JSON text, parsed, mapped to alerts (skipping what is closed or ignored, normalising fields and dates, one alert per key, sorted), and the alerts serialized as they cross to `STREAMS.replace` | issues a second |
| `emit` | One signed record through `RECORDS.emit`, replacing the last: the runtime's signer | ms per request (the whole request: one record is too close to a request that does nothing to subtract it) |
| `start` | The adapter's `start`, installing the app included | ms |

Each workload is run once to warm up, then seven times (`--runs`). A rate is
of the work alone: the median request, less the median request that does
nothing, so a runtime with a slow front door isn't shown as a slow engine
(that shows in `hello`).

**Nothing is timed inside the app.** A Workers runtime's clock doesn't move
while the app's code runs (celld's doesn't), so an app can't time its own
work. **Each workload answers with a check value** that depends on all of its
work; the runner refuses a runtime whose value differs, since it didn't do the
same work.

**What a number is worth:** two runs of the reference runtime on one machine differ
by up to about 10%. Compare runtimes on the same machine, and runs on
different machines only roughly; the table names each run's machine.

## Not yet

- Static files, calls out (`EGRESS`), streams and WebSockets.
- Memory: what a runtime holds per app.
- Load beyond 16 requests at once.
