// A record's own signature, checked (cli/lib/signature.js): ml-dsa-65 and
// ed25519, each only with a key of its own alg and of its alg's lengths.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { verifiesWith } from "../cli/lib/signature.js";

const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
const MESSAGE = 'example.note v1\n{"id":"n-1"}';

const ml = ml_dsa65.keygen(new Uint8Array(32).fill(7));
const mlKey = { alg: "ml-dsa-65", public_key: b64(ml.publicKey) };
const mlSig = b64(ml_dsa65.sign(Buffer.from(MESSAGE), ml.secretKey));

const ed = generateKeyPairSync("ed25519");
const edKey = { alg: "ed25519", public_key: ed.publicKey.export({ format: "jwk" }).x };
const edSig = b64(sign(null, Buffer.from(MESSAGE), ed.privateKey));

test("an ml-dsa-65 signature verifies with its key, over its message only", () => {
  assert.equal(Buffer.from(mlSig, "base64url").length, 3309);
  assert.equal(verifiesWith(mlKey, "ml-dsa-65", MESSAGE, mlSig), true);
  assert.equal(verifiesWith(mlKey, "ml-dsa-65", `${MESSAGE} `, mlSig), false);
  const other = ml_dsa65.keygen(new Uint8Array(32).fill(8));
  assert.equal(verifiesWith({ alg: "ml-dsa-65", public_key: b64(other.publicKey) }, "ml-dsa-65", MESSAGE, mlSig), false);
});

test("an ml-dsa-65 signature with FIPS 204's own context set doesn't verify: the context stays empty", () => {
  const withCtx = b64(ml_dsa65.sign(Buffer.from(MESSAGE), ml.secretKey, { context: Buffer.from("legible-records") }));
  assert.equal(verifiesWith(mlKey, "ml-dsa-65", MESSAGE, withCtx), false);
});

test("an ed25519 signature still verifies with its key", () => {
  assert.equal(verifiesWith(edKey, "ed25519", MESSAGE, edSig), true);
  assert.equal(verifiesWith(edKey, "ed25519", `${MESSAGE} `, edSig), false);
});

test("a signature verifies only with a key of its own alg", () => {
  assert.equal(verifiesWith(edKey, "ml-dsa-65", MESSAGE, mlSig), false);
  assert.equal(verifiesWith(mlKey, "ed25519", MESSAGE, edSig), false);
  // A key set entry that names the wrong alg for its key's length.
  assert.equal(verifiesWith({ ...mlKey, alg: "ed25519" }, "ed25519", MESSAGE, mlSig), false);
  assert.equal(verifiesWith({ ...edKey, alg: "ml-dsa-65" }, "ml-dsa-65", MESSAGE, edSig), false);
});

test("an unknown alg, or a value that isn't canonical base64url of its alg's length, doesn't verify", () => {
  assert.equal(verifiesWith({ ...mlKey, alg: "ml-dsa-87" }, "ml-dsa-87", MESSAGE, mlSig), false);
  assert.equal(verifiesWith(mlKey, "ml-dsa-65", MESSAGE, mlSig.slice(0, -4)), false);
  assert.equal(verifiesWith(mlKey, "ml-dsa-65", MESSAGE, `${mlSig}=`), false);
  const last = edSig.at(-1);
  const nonCanonical = edSig.slice(0, -1) + ({ A: "B", Q: "R", g: "h", w: "x" })[last];
  assert.equal(verifiesWith(edKey, "ed25519", MESSAGE, nonCanonical), false);
  assert.equal(verifiesWith({ ...mlKey, public_key: mlKey.public_key.slice(1) }, "ml-dsa-65", MESSAGE, mlSig), false);
  assert.equal(verifiesWith(null, "ml-dsa-65", MESSAGE, mlSig), false);
});
