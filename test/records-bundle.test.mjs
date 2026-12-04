// legible-app records --bundle / --dir: records packed as a Legible Records bundle.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Bundle } from "@legiblerecords/legible";
import { packRecords, readSchemas } from "../cli/lib/records-bundle.js";

const here = dirname(fileURLToPath(import.meta.url));
const schemaDir = join(here, "fixtures/schemas");
const schemas = readSchemas([schemaDir]);

// Invented, from the schemas' own examples.
const control = {
  $type: "tech.monorail.controls.control", version: 1, id: "mfa",
  body: "Every company account signs in through SSO with a passkey or authenticator app.",
  owner: "Security lead", status: "active", title: "Multi-factor sign-in",
};
const mapping = {
  $type: "tech.monorail.controls.mapping", version: 1, id: "mfa-soc2-cc6-1",
  by: "organization", control: "control:mfa", criterion: "CC6.1", framework: "soc2",
};

function problemsOf(zip) {
  const b = Bundle.open(zip);
  try { return b.verify(schemas).problems; } finally { b.free(); }
}

test("reads every DIR/<type>/v<n>.json", () => {
  assert.equal(schemas.length, 3);
  assert.ok(schemas.every((s) => typeof s.$id === "string"));
});

test("a control and a mapping naming it make a bundle that verifies", () => {
  const { zip, files } = packRecords([control, mapping], schemas);
  assert.ok(zip instanceof Uint8Array);
  assert.deepEqual(problemsOf(zip), []);
  assert.ok(files.has("tech.monorail.controls.control/mfa.json"));
  assert.equal(
    new TextDecoder().decode(files.get("tech.monorail.controls.mapping/mfa-soc2-cc6-1.json")),
    JSON.stringify(mapping),
  );
});

test("a mapping alone is refused, naming the control it lacks", () => {
  assert.throws(() => packRecords([mapping], schemas), (e) => /control:/.test(e.message) && /mfa/.test(e.message));
});

test("the same records in another order give the same bytes", () => {
  const a = packRecords([control, mapping], schemas).zip;
  const b = packRecords([mapping, control], schemas).zip;
  assert.deepEqual(Buffer.from(a), Buffer.from(b));
});

test("the CLI writes --bundle and --dir from a host's records", async () => {
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ records: [control, mapping], next: 0 }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "records-bundle-"));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const cli = join(here, "../cli/legible-app.mjs");
    const run = (...a) => new Promise((resolve, reject) => {
      import("node:child_process").then(({ execFile }) => execFile(process.execPath, [cli, "records", "--url", url, "--token", "t", "--schemas", schemaDir, ...a],
        (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve(out))));
    });
    await run("--bundle", join(dir, "out.zip"));
    assert.deepEqual(problemsOf(readFileSync(join(dir, "out.zip"))), []);
    await run("--dir", join(dir, "unpacked"));
    const written = readdirSync(join(dir, "unpacked"), { recursive: true });
    assert.ok(written.some((p) => p.endsWith("mfa.json")), `unpacked: ${written}`);
    assert.ok(written.length >= 2, `unpacked: ${written}`);
    await run("--dir", join(dir, "unpacked")).then(
      () => assert.fail("a directory with files in it is refused"),
      (e) => assert.match(e.message, /empty/),
    );
    const out = JSON.parse(await run());
    assert.equal(out.length, 2, "JSON output is unchanged without --bundle or --dir");
    // Without --schemas, a bundle would be packed with nothing checked: refused, writing nothing.
    const bare = (...a) => new Promise((resolve) => {
      import("node:child_process").then(({ execFile }) => execFile(process.execPath, [cli, "records", "--url", url, "--token", "t", ...a],
        (e, stdout, stderr) => resolve({ code: e ? e.code : 0, stderr })));
    });
    for (const a of [["--bundle", join(dir, "bare.zip")], ["--dir", join(dir, "bare")]]) {
      const r = await bare(...a);
      assert.equal(r.code, 1, a[0]);
      assert.match(r.stderr, /^--schemas DIR is required with --bundle or --dir$/m);
      assert.ok(!existsSync(a[1]), `${a[0]} wrote nothing`);
    }
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
