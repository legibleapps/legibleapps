// cli/lib/native.js: the native-apps/1 signatures, proofs and tokens, checked
// against themselves, against a fixed key (so another implementation has a
// vector), and against each change that must break them.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  contentDigest, enrollProof, generateKeyPair, importPublicJwk, newEnrollmentToken, parseEnrollmentToken,
  pkceChallenge, publicJwk, signatureBase, signRequest, thumbprint, verifyEnrollProof, verifyRequest,
} from "../cli/lib/native.js";

const URL_ = "https://probe-native.outpost.example/report?day=2026-12-02";
const NOW = 1_796_000_000;

async function signed(body = '{"ok":true}', extra = {}) {
  const { privateKey, publicKey } = await generateKeyPair();
  const h = await signRequest({ method: "POST", url: URL_, body, privateKey, keyId: "na_test", created: NOW, ...extra });
  return { publicKey, headers: new Headers(h), body };
}

test("a signed request verifies, with or without a body", async () => {
  const { publicKey, headers, body } = await signed();
  assert.equal(headers.get("content-digest"), await contentDigest(body));
  const r = await verifyRequest({ method: "POST", url: URL_, headers, body, publicKey, now: NOW });
  assert.equal(r.ok, true, r.why);
  assert.equal(r.keyId, "na_test");

  const { privateKey, publicKey: pk } = await generateKeyPair();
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
  const other = await generateKeyPair();
  assert.match(await fails({ publicKey: other.publicKey }, "another key"), /verify/);
  const noDigest = new Headers(headers);
  noDigest.set("signature-input", headers.get("signature-input").replace(' "content-digest"', ""));
  assert.match(await fails({ headers: noDigest }, "the digest left out"), /cover/);
  const otherAlg = new Headers(headers);
  otherAlg.set("signature-input", headers.get("signature-input").replace("ecdsa-p256-sha256", "ed25519"));
  assert.match(await fails({ headers: otherAlg }, "another algorithm"), /alg/);
});

test("the signature base is RFC 9421's, for the profile's components", () => {
  const base = signatureBase({
    method: "post", url: "https://App.Example:8443/r?x=1", digest: "sha-256=:abc=:",
    covered: ["@method", "@authority", "@path", "@query", "content-digest"], created: 1, nonce: "n".repeat(16), keyId: "na_1",
  });
  assert.equal(base, [
    '"@method": POST',
    '"@authority": app.example:8443',
    '"@path": /r',
    '"@query": ?x=1',
    '"content-digest": sha-256=:abc=:',
    `"@signature-params": ("@method" "@authority" "@path" "@query" "content-digest");created=1;nonce="${"n".repeat(16)}";keyid="na_1";alg="ecdsa-p256-sha256"`,
  ].join("\n"));
  const empty = signatureBase({ method: "GET", url: "https://a.example/", covered: ["@query"], created: 1, nonce: "n".repeat(16), keyId: "k" });
  assert.match(empty, /^"@query": \?$/m);
});

test("a fixed key's signature verifies, as a vector for other implementations", async () => {
  // P-256, made once for this test; the signature below is over the base of
  // GET https://probe-native.outpost.example/whoami at created 1796000000.
  const jwk = {
    kty: "EC", crv: "P-256",
    x: "UoikKOiTiNvZ0HdMjODiB0cLJDdD_je30UcZ6xPffjc",
    y: "sm7sb3u4w71YLATcoZVjE9KWTxM3MOnBiKfaXSyAG5g",
  };
  const publicKey = await importPublicJwk(jwk);
  assert.ok(publicKey);
  assert.equal(await thumbprint(jwk), "T71Cc1N2yq4b1vSU2JQopiPu9xBpvQyk3ZytFF4xbM4");
  const headers = new Headers({
    "signature-input": 'sig=("@method" "@authority" "@path" "@query");created=1796000000;nonce="AAAAAAAAAAAAAAAAAAAAAA";keyid="na_vector";alg="ecdsa-p256-sha256"',
    signature: "sig=:z5D11ZSkHkd2givgTAebpI7AdnXSP32HkQmNhAdUWTJNBItof3kscD51VmnSVbtWreMMWJFfGHOF5AymxeVU7w==:",
  });
  const r = await verifyRequest({ method: "GET", url: "https://probe-native.outpost.example/whoami", headers, publicKey, now: NOW });
  assert.equal(r.ok, true, r.why);
});

test("only a public P-256 JWK is accepted as a key", async () => {
  const { publicKey, privateKey } = await generateKeyPair(true);
  const jwk = await publicJwk(publicKey);
  assert.deepEqual(Object.keys(jwk).sort(), ["crv", "kty", "x", "y"]);
  assert.ok(await importPublicJwk(jwk));
  assert.equal(await importPublicJwk({ ...jwk, crv: "P-384" }), null);
  assert.equal(await importPublicJwk(await crypto.subtle.exportKey("jwk", privateKey)), null, "a private key is refused");
  assert.equal(await importPublicJwk({ kty: "OKP", crv: "Ed25519", x: "AA" }), null);
});

test("an enrollment proof is bound to its key and to the code or token", async () => {
  const { privateKey, publicKey } = await generateKeyPair();
  const proof = await enrollProof(privateKey, "the-code");
  assert.equal(await verifyEnrollProof(publicKey, "the-code", proof), true);
  assert.equal(await verifyEnrollProof(publicKey, "another-code", proof), false);
  assert.equal(await verifyEnrollProof((await generateKeyPair()).publicKey, "the-code", proof), false);
  assert.equal(await verifyEnrollProof(publicKey, "the-code", "not a proof"), false);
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
