// A release's record is an org.legiblerecords.software.release v1: what the
// CLI packs is valid against the published schema, says where it was built
// from in `code` and its notes in `notes`, and a host refuses one that isn't.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Bundle } from "@legiblerecords/legible";
import { readRelease, releaseRecordProblem, RELEASE_TYPE } from "../cli/lib/release.js";
import { packRelease } from "../cli/release.mjs";

const APP = fileURLToPath(new URL("../conformance/apps/probe-release", import.meta.url));

const good = {
  $type: RELEASE_TYPE, version: 1, id: "hello", product: "hello", release: "1.0", sequence: 1,
  platform: { name: "legible-app", contract: 2 },
  artifact: { sha256: "a".repeat(64), name: "bundle.json", media_type: "application/vnd.legibleapps.app+json" },
  code: { repository: "https://example.test/hello", commit: "9f86d08" },
  notes: "First release.",
};

test("a release record is checked against the published schema", () => {
  assert.equal(releaseRecordProblem(good), null);
  assert.match(releaseRecordProblem({ ...good, sequence: 0 }), /^\/sequence: /);
  assert.match(releaseRecordProblem({ ...good, code: { repository: "https://example.test/hello", commit: "main" } }), /^\/code\/commit: /);
  const { artifact, ...noArtifact } = good;
  assert.notEqual(releaseRecordProblem(noArtifact), null);
});

test("release packs code and notes, and a host reads them back", async () => {
  const zip = await packRelease({ appDir: APP, sequence: 3, release: "1.2", notes: "Fixes.", source: "https://example.test/probe@0123abc" });
  const { record } = readRelease(Bundle.open(zip));
  assert.deepEqual(record.code, { repository: "https://example.test/probe", commit: "0123abc" });
  assert.equal(record.notes, "Fixes.");
  assert.equal(record.source, undefined);
  assert.equal(record.body, undefined);
});

test("release refuses a source that isn't URL@COMMIT", async () => {
  await assert.rejects(packRelease({ appDir: APP, sequence: 1, release: "1.0", source: "https://example.test/probe" }), /URL@COMMIT/);
});
