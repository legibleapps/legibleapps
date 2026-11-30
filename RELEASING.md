# Releasing

Three packages are published to npm, together and at one version:

| Package | Folder | What it is |
|---|---|---|
| `@legibleapps/sdk` | `sdk/` | Helpers an app may bundle |
| `@legibleapps/cli` | `cli/` | The `legible-app` command; takes the SDK |
| `@legibleapps/conformance` | `conformance/` | The cases, the probe apps and the `legible-app-conformance` runner; takes the CLI |

Each depends on the others at exactly the shared version, and
`test/pack.test.mjs` fails if they disagree. The same test lists every file
each package packs.

## Cutting a release

1. In a pull request, set `version` in `sdk/`, `cli/` and `conformance/`'s
   `package.json` to the new version, and the CLI's and the suite's
   dependencies on the other two to it. Run `npm install` to update
   `package-lock.json`, then `mise run test` and `mise run publish-check`.
2. Merge it.
3. Tag the merge commit `v<version>` and push the tag:
   `git tag v0.2.0 origin/main && git push origin v0.2.0`.

The tag starts `.github/workflows/release.yml`. It runs the tests, checks
that the tag matches the packages' version, and publishes the SDK, then the
CLI, then the suite. Each gets a provenance statement naming this repository
and the commit.

While the version is below 1, any release may change names and rules.

## How the workflow publishes

It uses npm's trusted publishing, so no npm token is stored here. Each
package on npmjs.com names this repository and `release.yml` as a trusted
publisher (the package's Settings, Trusted Publisher, GitHub Actions).

npm only lets you add a trusted publisher to a package that exists. So the
first release, 0.1.0, is published by hand by an owner of the `@legibleapps`
scope, from a clean checkout of the `v0.1.0` tag:

```sh
npm ci
npm publish --workspace sdk --provenance=false
npm publish --workspace cli --provenance=false
npm publish --workspace conformance --provenance=false
```

Provenance needs a CI run, so these three go out without it. Then add the
trusted publisher to each package, and every later release comes from the
workflow.
