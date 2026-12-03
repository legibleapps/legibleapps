// Native apps (spec/runtime-profiles.md § native-apps/1): the signed requests
// a native app sends, its enrollment proofs and tokens. A native app holds two
// keys and signs everything with both: ECDSA P-256, which hardware key stores
// hold everywhere, and ML-DSA-65, which a quantum computer doesn't break. Web
// Crypto for P-256 and SHA-256, and @noble/post-quantum for ML-DSA-65 (Web
// Crypto has none), so a runtime on Workers, the conformance runner and a
// native app's tests can all use the same code. A native app in another
// language follows the profile; test/native.test.mjs holds vectors it can
// check itself against.

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

const enc = new TextEncoder();
const b64 = (bytes) => {
  const u = new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const b64url = (bytes) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (text) => unb64(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4));
// Canonical base64url of exactly `bytes` bytes, decoded; or null.
function canonicalB64url(text, bytes) {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text)) return null;
  let raw;
  try { raw = unb64url(text); } catch { return null; }
  return raw.length === bytes && b64url(raw) === text ? raw : null;
}

// The two signatures every proof and request carries: their labels, the
// algorithms RFC 9421's alg parameter names them by, and their sizes.
export const P256 = { label: "p256", alg: "ecdsa-p256-sha256", signature: 64 };
export const MLDSA65 = { label: "mldsa65", alg: "ml-dsa-65", publicKey: 1952, signature: 3309 };
const ECDSA = { name: "ECDSA", namedCurve: "P-256" };
const SIGN = { name: "ECDSA", hash: "SHA-256" };
// The components a signature covers, in this order; content-digest only when
// the request has a body.
const COMPONENTS = ["@method", "@authority", "@path", "@query"];
export const ENROLL_CONTEXT = "legible-native-enroll/v1\n";

// A native app's key pair: { privateKey, publicKey }, each { p256, mlDsa65 }.
// The P-256 half is a CryptoKey, extractable only where a test needs it; the
// ML-DSA-65 half is bytes (a native app keeps its secret key where it can).
// seed: 32 bytes, for a fixed ML-DSA-65 key (vectors only).
export async function generateKeyPair(extractable = false, seed) {
  const p256 = await crypto.subtle.generateKey(ECDSA, extractable, ["sign", "verify"]);
  const ml = ml_dsa65.keygen(seed);
  return {
    privateKey: { p256: p256.privateKey, mlDsa65: ml.secretKey },
    publicKey: { p256: p256.publicKey, mlDsa65: ml.publicKey },
  };
}

// A public key as the profile sends it: { p256, mlDsa65 }, the P-256 key a
// JWK with exactly kty, crv, x and y, the ML-DSA-65 key 1,952 bytes in
// base64url.
export async function publicKeyJson(publicKey) {
  const { kty, crv, x, y } = await crypto.subtle.exportKey("jwk", publicKey.p256);
  return { p256: { kty, crv, x, y }, mlDsa65: b64url(publicKey.mlDsa65) };
}

// A public key the profile accepts, imported: { p256, mlDsa65 }; or null.
export async function importPublicKey(json) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  if (Object.keys(json).sort().join() !== "mlDsa65,p256") return null;
  const jwk = json.p256;
  if (!jwk || typeof jwk !== "object" || Array.isArray(jwk) || Object.keys(jwk).sort().join() !== "crv,kty,x,y") return null;
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" || typeof jwk.y !== "string") return null;
  const mlDsa65 = canonicalB64url(json.mlDsa65, MLDSA65.publicKey);
  if (!mlDsa65) return null;
  try {
    const p256 = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, ECDSA, true, ["verify"]);
    return { p256, mlDsa65 };
  } catch {
    return null;
  }
}

// A public key's thumbprints, base64url: the P-256 key's (RFC 7638) and the
// SHA-256 of the ML-DSA-65 key's bytes. A key either of whose thumbprints was
// enrolled before is refused, so each enrollment has keys of its own.
export async function thumbprints(json) {
  const { x, y } = json.p256;
  const p256 = b64url(await crypto.subtle.digest("SHA-256", enc.encode(`{"crv":"P-256","kty":"EC","x":"${x}","y":"${y}"}`)));
  const mlDsa65 = b64url(await crypto.subtle.digest("SHA-256", unb64url(json.mlDsa65)));
  return { p256, mlDsa65 };
}

// Both signatures over a message, as bytes: { p256, mlDsa65 }. ML-DSA-65 is
// FIPS 204's pure form with an empty context, hedged.
async function signBoth(privateKey, message) {
  return {
    p256: new Uint8Array(await crypto.subtle.sign(SIGN, privateKey.p256, message)),
    mlDsa65: ml_dsa65.sign(message, privateKey.mlDsa65),
  };
}

async function verifyP256(publicKey, sig, message) {
  return sig.length === P256.signature && crypto.subtle.verify(SIGN, publicKey.p256, sig, message);
}
function verifyMlDsa65(publicKey, sig, message) {
  if (sig.length !== MLDSA65.signature) return false;
  try { return ml_dsa65.verify(sig, message, publicKey.mlDsa65); } catch { return false; }
}

// Content-Digest (RFC 9530) of a body: `sha-256=:<base64>:`.
export async function contentDigest(body) {
  const bytes = typeof body === "string" ? enc.encode(body) : new Uint8Array(body);
  return `sha-256=:${b64(await crypto.subtle.digest("SHA-256", bytes))}:`;
}

const hasBody = (body) => body !== undefined && body !== null && (typeof body === "string" ? body.length : body.byteLength) > 0;

// One signature's parameters as Signature-Input writes them after its label.
function paramsText({ covered, created, nonce, keyId, alg }) {
  return `(${covered.map((c) => `"${c}"`).join(" ")});created=${created};nonce="${nonce}";keyid="${keyId}";alg="${alg}"`;
}

// The signature base (RFC 9421 § 2.5) of a request, for the components
// covered, under one of the two algorithms.
export function signatureBase({ method, url, digest, covered, created, nonce, keyId, alg }) {
  const u = new URL(url);
  const values = {
    "@method": method.toUpperCase(),
    "@authority": u.host.toLowerCase(),
    "@path": u.pathname,
    "@query": u.search === "" ? "?" : u.search,
    "content-digest": digest,
  };
  const lines = covered.map((c) => `"${c}": ${values[c]}`);
  lines.push(`"@signature-params": ${paramsText({ covered, created, nonce, keyId, alg })}`);
  return lines.join("\n");
}

// The headers that sign one request: signature-input and signature, each
// with the p256 signature and then the mldsa65 one, and content-digest when
// there's a body. created is in seconds; nonce is fresh for each request
// unless given; both signatures share them.
export async function signRequest({ method, url, body, privateKey, keyId, created, nonce }) {
  created ??= Math.floor(Date.now() / 1000);
  nonce ??= b64url(crypto.getRandomValues(new Uint8Array(16)));
  const digest = hasBody(body) ? await contentDigest(body) : undefined;
  const covered = digest ? [...COMPONENTS, "content-digest"] : COMPONENTS;
  const params = { covered, created, nonce, keyId };
  const p256 = await crypto.subtle.sign(SIGN, privateKey.p256, enc.encode(signatureBase({ method, url, digest, ...params, alg: P256.alg })));
  const mlDsa65 = ml_dsa65.sign(enc.encode(signatureBase({ method, url, digest, ...params, alg: MLDSA65.alg })), privateKey.mlDsa65);
  const headers = {
    "signature-input": `${P256.label}=${paramsText({ ...params, alg: P256.alg })}, ${MLDSA65.label}=${paramsText({ ...params, alg: MLDSA65.alg })}`,
    signature: `${P256.label}=:${b64(p256)}:, ${MLDSA65.label}=:${b64(mlDsa65)}:`,
  };
  if (digest) headers["content-digest"] = digest;
  return headers;
}

// Whether a request carries a native app's signature at all.
export const isSigned = (headers) => headers.has("signature-input") || headers.has("signature");

// A request's signatures read from its headers (a Headers): { keyId, created,
// nonce, covered, signatures: { p256, mlDsa65 } } or { error }. Only the
// profile's one form is accepted: the two labels in this order, each with
// these parameters in this order and its own algorithm, and the same
// components, created, nonce and keyid in both.
const ONE_INPUT = String.raw`\(((?:"[a-z@-]+"(?: |(?=\))))*)\);created=([0-9]{1,12});nonce="([A-Za-z0-9_-]{16,64})";keyid="([A-Za-z0-9_-]{1,64})";alg="([a-z0-9-]+)"`;
const INPUT = new RegExp(`^${P256.label}=${ONE_INPUT}, ${MLDSA65.label}=${ONE_INPUT}$`);
const SIGNATURE = new RegExp(`^${P256.label}=:([A-Za-z0-9+/]+={0,2}):, ${MLDSA65.label}=:([A-Za-z0-9+/]+={0,2}):$`);
export function readSignature(headers) {
  const input = INPUT.exec(headers.get("signature-input") ?? "");
  if (!input) return { error: "signature-input is not the profile's form" };
  if (input[5] !== P256.alg || input[10] !== MLDSA65.alg) return { error: `alg must be ${P256.alg}, then ${MLDSA65.alg}` };
  for (let i = 1; i <= 4; i++) if (input[i] !== input[i + 5]) return { error: "the two signatures must cover the same components, created, nonce and keyid" };
  const covered = [...input[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const sig = SIGNATURE.exec(headers.get("signature") ?? "");
  if (!sig) return { error: "signature is not the profile's form" };
  return { covered, created: Number(input[2]), nonce: input[3], keyId: input[4], signatures: { p256: unb64(sig[1]), mlDsa65: unb64(sig[2]) } };
}

// A request's signatures checked against the native app's public key (as
// importPublicKey gives it): the components they must cover, the digest of
// the body, the time, and both signatures. { ok: true } or { ok: false, why }.
// The nonce is the caller's to check against the ones it has seen within
// maxSkew.
export async function verifyRequest({ method, url, headers, body, publicKey, now = Date.now() / 1000, maxSkew = 300 }) {
  const read = readSignature(headers);
  if (read.error) return { ok: false, why: read.error };
  const digest = hasBody(body) ? await contentDigest(body) : undefined;
  const covered = digest ? [...COMPONENTS, "content-digest"] : COMPONENTS;
  if (read.covered.join(" ") !== covered.join(" ")) return { ok: false, why: `the signatures must cover ${covered.join(" ")}` };
  if (digest && headers.get("content-digest") !== digest) return { ok: false, why: "content-digest does not match the body" };
  if (Math.abs(now - read.created) > maxSkew) return { ok: false, why: `created is more than ${maxSkew} seconds from the runtime's clock` };
  const params = { method, url, digest, covered, created: read.created, nonce: read.nonce, keyId: read.keyId };
  if (!(await verifyP256(publicKey, read.signatures.p256, enc.encode(signatureBase({ ...params, alg: P256.alg }))))) {
    return { ok: false, why: "the p256 signature does not verify" };
  }
  if (!verifyMlDsa65(publicKey, read.signatures.mlDsa65, enc.encode(signatureBase({ ...params, alg: MLDSA65.alg })))) {
    return { ok: false, why: "the mldsa65 signature does not verify" };
  }
  const { signatures, ...rest } = read;
  return { ok: true, ...rest };
}

// An enrollment's proof that its sender holds both keys: { p256, mlDsa65 },
// each key's signature, base64url, over the context and the code or token it
// enrolls with.
export async function enrollProof(privateKey, codeOrToken) {
  const s = await signBoth(privateKey, enc.encode(ENROLL_CONTEXT + codeOrToken));
  return { p256: b64url(s.p256), mlDsa65: b64url(s.mlDsa65) };
}
export async function verifyEnrollProof(publicKey, codeOrToken, proof) {
  if (!proof || typeof proof !== "object" || Array.isArray(proof) || Object.keys(proof).sort().join() !== "mlDsa65,p256") return false;
  const p256 = canonicalB64url(proof.p256, P256.signature);
  const mlDsa65 = canonicalB64url(proof.mlDsa65, MLDSA65.signature);
  if (!p256 || !mlDsa65) return false;
  const message = enc.encode(ENROLL_CONTEXT + codeOrToken);
  return (await verifyP256(publicKey, p256, message)) && verifyMlDsa65(publicKey, mlDsa65, message);
}

// PKCE (RFC 7636, S256): the challenge for a verifier.
export async function pkceChallenge(verifier) {
  return b64url(await crypto.subtle.digest("SHA-256", enc.encode(verifier)));
}
export const newVerifier = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

// An enrollment token: `lan1_<secret>@<app hostname>`. The secret is 32
// random bytes, base64url; the hostname tells a native app where to enroll.
export function newEnrollmentToken(appHost) {
  return `lan1_${b64url(crypto.getRandomValues(new Uint8Array(32)))}@${appHost.toLowerCase()}`;
}
export function parseEnrollmentToken(token) {
  const m = /^lan1_([A-Za-z0-9_-]{43})@([a-z0-9.-]+(?::[0-9]{1,5})?)$/.exec(String(token ?? "").trim());
  return m ? { secret: m[1], host: m[2] } : null;
}
