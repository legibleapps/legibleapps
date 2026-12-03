// cli/lib/native.js: the native-apps/1 signatures, proofs and tokens, checked
// against themselves, against a fixed key pair (test/native-vector.json, so
// another implementation has a vector), and against each change that must
// break them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  contentDigest, enrollProof, generateKeyPair, importPublicKey, newEnrollmentToken, parseEnrollmentToken,
  pkceChallenge, publicKeyJson, signatureBase, signRequest, thumbprints, verifyEnrollProof, verifyRequest,
} from "../cli/lib/native.js";

const URL_ = "https://probe-native.outpost.example/report?day=2026-12-02";
const NOW = 1_796_000_000;
const VECTOR = JSON.parse(readFileSync(new URL("native-vector.json", import.meta.url), "utf8"));

// A key pair as a verifier holds it: the private halves, and the public ones
// as they travel and are imported.
async function pair() {
  const { privateKey, publicKey } = await generateKeyPair();
  return { privateKey, publicKey: await importPublicKey(await publicKeyJson(publicKey)) };
}

async function signed(body = '{"ok":true}', extra = {}) {
  const { privateKey, publicKey } = await pair();
  const h = await signRequest({ method: "POST", url: URL_, body, privateKey, keyId: "na_test", created: NOW, ...extra });
  return { privateKey, publicKey, headers: new Headers(h), body };
}

test("a signed request carries both signatures and verifies, with or without a body", async () => {
  const { publicKey, headers, body } = await signed();
  assert.equal(headers.get("content-digest"), await contentDigest(body));
  assert.match(headers.get("signature-input"), /^p256=\(.*alg="ecdsa-p256-sha256", mldsa65=\(.*alg="ml-dsa-65"$/);
  assert.match(headers.get("signature"), /^p256=:[A-Za-z0-9+/]{86}==:, mldsa65=:[A-Za-z0-9+/]{4412}:$/);
  const r = await verifyRequest({ method: "POST", url: URL_, headers, body, publicKey, now: NOW });
  assert.equal(r.ok, true, r.why);
  assert.equal(r.keyId, "na_test");

  const { privateKey, publicKey: pk } = await pair();
  const h = new Headers(await signRequest({ method: "GET", url: URL_, privateKey, keyId: "na_test", created: NOW }));
  assert.equal(h.has("content-digest"), false);
  assert.equal((await verifyRequest({ method: "GET", url: URL_, headers: h, publicKey: pk, now: NOW })).ok, true);
});

test("each change to what was signed breaks it", async () => {
  const { publicKey, headers, body } = await signed();
  const fails = async (over, why) => {
    const r = await verifyRequest({ method: "POST", url: URL_, headers, body, publicKey, now: NOW, ...over });
    assert.equal(r.ok, false, `${why}: should fail`);
    return r.why;
  };
  await fails({ method: "PUT" }, "another method");
  await fails({ url: URL_.replace("probe-native", "other") }, "another app's hostname");
  await fails({ url: URL_.replace("/report", "/reports") }, "another path");
  await fails({ url: URL_.replace("2026-12-02", "2026-12-03") }, "another query");
  assert.match(await fails({ body: '{"ok":false}' }, "another body"), /content-digest/);
  assert.match(await fails({ now: NOW + 301 }, "too late"), /created/);
  assert.match(await fails({ now: NOW - 301 }, "too early"), /created/);
  const other = await pair();
  assert.match(await fails({ publicKey: other.publicKey }, "another key pair"), /p256 signature/);
  assert.match(await fails({ publicKey: { ...publicKey, p256: other.publicKey.p256 } }, "another P-256 key"), /p256 signature/);
  assert.match(await fails({ publicKey: { ...publicKey, mlDsa65: other.publicKey.mlDsa65 } }, "another ML-DSA-65 key"), /mldsa65 signature/);
  const set = (name, value) => { const h = new Headers(headers); h.set(name, value); return { headers: h }; };
  const input = headers.get("signature-input");
  const [p256Sig, mlSig] = headers.get("signature").split(", ");
  assert.match(await fails(set("signature-input", input.replaceAll(' "content-digest"', "")), "the digest left out"), /cover/);
  assert.match(await fails(set("signature-input", input.replace("ecdsa-p256-sha256", "ed25519")), "another algorithm"), /alg/);
  assert.match(await fails(set("signature-input", input.split(", ")[0]), "the P-256 signature alone"), /form/);
  assert.match(await fails(set("signature", p256Sig), "only one signature"), /form/);
  assert.match(await fails(set("signature-input", input.split(", ").reverse().join(", ")), "the signatures the other way round"), /form/);
  assert.match(await fails(set("signature-input", input.replace(/(mldsa65=.*nonce=")[^"]+/, "$1BBBBBBBBBBBBBBBBBBBBBBB")), "a nonce of its own in one"), /same/);
  assert.match(await fails(set("signature-input", input.replace(/(mldsa65=.*created=)[0-9]+/, `$1${NOW + 1}`)), "a created of its own in one"), /same/);
  // Each signature swapped for the same key's over another request.
  const again = new Headers(await signRequest({ method: "POST", url: URL_.replace("report", "other"), body, privateKey: (await signed()).privateKey, keyId: "na_test", created: NOW }));
  assert.match(await fails(set("signature", `${again.get("signature").split(", ")[0]}, ${mlSig}`), "another P-256 signature"), /p256 signature/);
  assert.match(await fails(set("signature", `${p256Sig}, ${again.get("signature").split(", ")[1]}`), "another ML-DSA-65 signature"), /mldsa65 signature/);
});

test("the signature base is RFC 9421's, for the profile's components, naming its own alg", () => {
  const base = signatureBase({
    method: "post", url: "https://App.Example:8443/r?x=1", digest: "sha-256=:abc=:",
    covered: ["@method", "@authority", "@path", "@query", "content-digest"], created: 1, nonce: "n".repeat(16), keyId: "na_1", alg: "ml-dsa-65",
  });
  assert.equal(base, [
    '"@method": POST',
    '"@authority": app.example:8443',
    '"@path": /r',
    '"@query": ?x=1',
    '"content-digest": sha-256=:abc=:',
    `"@signature-params": ("@method" "@authority" "@path" "@query" "content-digest");created=1;nonce="${"n".repeat(16)}";keyid="na_1";alg="ml-dsa-65"`,
  ].join("\n"));
  const empty = signatureBase({ method: "GET", url: "https://a.example/", covered: ["@query"], created: 1, nonce: "n".repeat(16), keyId: "k", alg: "ecdsa-p256-sha256" });
  assert.match(empty, /^"@query": \?$/m);
});

test("the fixed key pair's request and proof verify, as a vector for other implementations", async () => {
  const publicKey = await importPublicKey(VECTOR.publicKey);
  assert.ok(publicKey);
  assert.deepEqual(await thumbprints(VECTOR.publicKey), VECTOR.thumbprints);
  const { method, url, body, now, headers } = VECTOR.request;
  const r = await verifyRequest({ method, url, body, headers: new Headers(headers), publicKey, now });
  assert.equal(r.ok, true, r.why);
  assert.equal(await verifyEnrollProof(publicKey, VECTOR.proof.token, VECTOR.proof.proof), true);
  // The private halves make the same public ones.
  const seed = Uint8Array.from(Buffer.from(VECTOR.privateKey.mlDsa65Seed, "hex"));
  const remade = await generateKeyPair(true, seed);
  assert.equal((await publicKeyJson(remade.publicKey)).mlDsa65, VECTOR.publicKey.mlDsa65);
  const { d, ...p256Public } = VECTOR.privateKey.p256;
  assert.deepEqual(p256Public, VECTOR.publicKey.p256);
});

test("only the profile's public key form is accepted", async () => {
  const { publicKey, privateKey } = await generateKeyPair(true);
  const json = await publicKeyJson(publicKey);
  assert.deepEqual(Object.keys(json).sort(), ["mlDsa65", "p256"]);
  assert.deepEqual(Object.keys(json.p256).sort(), ["crv", "kty", "x", "y"]);
  assert.equal(json.mlDsa65.length, 2603);
  assert.ok(await importPublicKey(json));
  assert.equal(await importPublicKey(json.p256), null, "the P-256 key alone");
  assert.equal(await importPublicKey({ p256: json.p256 }), null, "no ML-DSA-65 key");
  assert.equal(await importPublicKey({ ...json, extra: 1 }), null, "another member");
  assert.equal(await importPublicKey({ ...json, p256: { ...json.p256, crv: "P-384" } }), null);
  assert.equal(await importPublicKey({ ...json, p256: await crypto.subtle.exportKey("jwk", privateKey.p256) }), null, "a private key is refused");
  assert.equal(await importPublicKey({ ...json, p256: { kty: "OKP", crv: "Ed25519", x: "AA" } }), null);
  assert.equal(await importPublicKey({ ...json, mlDsa65: json.mlDsa65.slice(0, -4) }), null, "an ML-DSA-65 key too short");
  assert.equal(await importPublicKey({ ...json, mlDsa65: `${json.mlDsa65}=` }), null, "padded");
  // 1,952 bytes leave the last character two unused bits; setting one is
  // another spelling of the same key, which isn't canonical.
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const lastBitSet = json.mlDsa65.replace(/.$/, (c) => ALPHABET[ALPHABET.indexOf(c) | 1]);
  assert.equal(await importPublicKey({ ...json, mlDsa65: lastBitSet }), null, "not canonical");
});

test("an enrollment proof is bound to both keys and to the code or token", async () => {
  const { privateKey, publicKey } = await pair();
  const proof = await enrollProof(privateKey, "the-code");
  assert.deepEqual(Object.keys(proof).sort(), ["mlDsa65", "p256"]);
  assert.equal(await verifyEnrollProof(publicKey, "the-code", proof), true);
  assert.equal(await verifyEnrollProof(publicKey, "another-code", proof), false);
  const other = await pair();
  assert.equal(await verifyEnrollProof(other.publicKey, "the-code", proof), false);
  const otherProof = await enrollProof(other.privateKey, "the-code");
  assert.equal(await verifyEnrollProof(publicKey, "the-code", { ...proof, p256: otherProof.p256 }), false, "the P-256 half another key's");
  assert.equal(await verifyEnrollProof(publicKey, "the-code", { ...proof, mlDsa65: otherProof.mlDsa65 }), false, "the ML-DSA-65 half another key's");
  assert.equal(await verifyEnrollProof(publicKey, "the-code", { p256: proof.p256 }), false, "one half alone");
  assert.equal(await verifyEnrollProof(publicKey, "the-code", proof.p256), false, "the old form");
  assert.equal(await verifyEnrollProof(publicKey, "the-code", "not a proof"), false);
});

test("thumbprints: RFC 7638's for the P-256 key, SHA-256 of the ML-DSA-65 key", async () => {
  // RFC 7638 § 3.1's example is RSA; this P-256 JWK's is checked against
  // outposts-rust's, which computes it apart from this code.
  const json = { p256: { kty: "EC", crv: "P-256", x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0" }, mlDsa65: VECTOR.publicKey.mlDsa65 };
  const t = await thumbprints(json);
  assert.equal(t.p256, "oKIywvGUpTVTyxMQ3bwIIeQUudfr_CkLMjCE19ECD-U");
  assert.equal(t.mlDsa65, VECTOR.thumbprints.mlDsa65);
});

test("PKCE challenges and enrollment tokens", async () => {
  // RFC 7636 appendix B.
  assert.equal(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  const token = newEnrollmentToken("Probe-Native.Outpost.Example");
  assert.match(token, /^lan1_[A-Za-z0-9_-]{43}@probe-native\.outpost\.example$/);
  assert.equal(parseEnrollmentToken(token).host, "probe-native.outpost.example");
  assert.equal(parseEnrollmentToken("lan1_short@x.example"), null);
  assert.equal(parseEnrollmentToken("chk_dev_abc"), null);
});
