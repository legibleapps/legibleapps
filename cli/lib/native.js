// Native apps (spec/runtime-profiles.md § native-apps/1): the signed requests
// a native app sends, its enrollment proofs and tokens. Web Crypto only, so a
// runtime on Workers, the conformance runner and a native app's tests can all
// use the same code. A native app in another language follows the profile;
// test/native.test.mjs holds vectors it can check itself against.

const enc = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const b64url = (bytes) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (text) => unb64(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4));

export const ALG = "ecdsa-p256-sha256";
const ECDSA = { name: "ECDSA", namedCurve: "P-256" };
const SIGN = { name: "ECDSA", hash: "SHA-256" };
// The components a signature covers, in this order; content-digest only when
// the request has a body.
const COMPONENTS = ["@method", "@authority", "@path", "@query"];
export const ENROLL_CONTEXT = "legible-native-enroll/v1\n";

// A P-256 key pair, extractable only where a test needs it.
export function generateKeyPair(extractable = false) {
  return crypto.subtle.generateKey(ECDSA, extractable, ["sign", "verify"]);
}

// A public key as the JWK the profile sends: { kty, crv, x, y }, nothing else.
export async function publicJwk(publicKey) {
  const { kty, crv, x, y } = await crypto.subtle.exportKey("jwk", publicKey);
  return { kty, crv, x, y };
}

// A JWK the profile accepts as a public key, imported; or null.
export async function importPublicJwk(jwk) {
  if (!jwk || typeof jwk !== "object" || jwk.kty !== "EC" || jwk.crv !== "P-256") return null;
  if (typeof jwk.x !== "string" || typeof jwk.y !== "string" || "d" in jwk) return null;
  try {
    return await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, ECDSA, true, ["verify"]);
  } catch {
    return null;
  }
}

// A public key's thumbprint (RFC 7638), base64url: how the runtime knows two
// enrollments carry the same key.
export async function thumbprint(jwk) {
  const canonical = `{"crv":"P-256","kty":"EC","x":"${jwk.x}","y":"${jwk.y}"}`;
  return b64url(await crypto.subtle.digest("SHA-256", enc.encode(canonical)));
}

// Content-Digest (RFC 9530) of a body: `sha-256=:<base64>:`.
export async function contentDigest(body) {
  const bytes = typeof body === "string" ? enc.encode(body) : new Uint8Array(body);
  return `sha-256=:${b64(await crypto.subtle.digest("SHA-256", bytes))}:`;
}

const hasBody = (body) => body !== undefined && body !== null && (typeof body === "string" ? body.length : body.byteLength) > 0;

// The signature parameters as Signature-Input writes them after the label.
function paramsText({ covered, created, nonce, keyId }) {
  return `(${covered.map((c) => `"${c}"`).join(" ")});created=${created};nonce="${nonce}";keyid="${keyId}";alg="${ALG}"`;
}

// The signature base (RFC 9421 § 2.5) of a request, for the components covered.
export function signatureBase({ method, url, digest, covered, created, nonce, keyId }) {
  const u = new URL(url);
  const values = {
    "@method": method.toUpperCase(),
    "@authority": u.host.toLowerCase(),
    "@path": u.pathname,
    "@query": u.search === "" ? "?" : u.search,
    "content-digest": digest,
  };
  const lines = covered.map((c) => `"${c}": ${values[c]}`);
  lines.push(`"@signature-params": ${paramsText({ covered, created, nonce, keyId })}`);
  return lines.join("\n");
}

// The headers that sign one request: signature-input, signature, and
// content-digest when there's a body. created is in seconds; nonce is fresh
// for each request unless given.
export async function signRequest({ method, url, body, privateKey, keyId, created, nonce }) {
  created ??= Math.floor(Date.now() / 1000);
  nonce ??= b64url(crypto.getRandomValues(new Uint8Array(16)));
  const digest = hasBody(body) ? await contentDigest(body) : undefined;
  const covered = digest ? [...COMPONENTS, "content-digest"] : COMPONENTS;
  const base = signatureBase({ method, url, digest, covered, created, nonce, keyId });
  const sig = await crypto.subtle.sign(SIGN, privateKey, enc.encode(base));
  const headers = {
    "signature-input": `sig=${paramsText({ covered, created, nonce, keyId })}`,
    signature: `sig=:${b64(sig)}:`,
  };
  if (digest) headers["content-digest"] = digest;
  return headers;
}

// Whether a request carries a native app's signature at all.
export const isSigned = (headers) => headers.has("signature-input") || headers.has("signature");

// A request's signature read from its headers (a Headers): { keyId, created,
// nonce, covered, signature } or { error }. Only the profile's one form is
// accepted: label sig, these parameters in this order, this algorithm.
const INPUT = /^sig=\(((?:"[a-z@-]+"(?: |(?=\))))*)\);created=([0-9]{1,12});nonce="([A-Za-z0-9_-]{16,64})";keyid="([A-Za-z0-9_-]{1,64})";alg="([a-z0-9-]+)"$/;
export function readSignature(headers) {
  const input = INPUT.exec(headers.get("signature-input") ?? "");
  if (!input) return { error: "signature-input is not the profile's form" };
  if (input[5] !== ALG) return { error: `alg must be ${ALG}` };
  const covered = [...input[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const sig = /^sig=:([A-Za-z0-9+/]+={0,2}):$/.exec(headers.get("signature") ?? "");
  if (!sig) return { error: "signature is not the profile's form" };
  return { covered, created: Number(input[2]), nonce: input[3], keyId: input[4], signature: unb64(sig[1]) };
}

// A request's signature checked against the native app's public key: the
// components it must cover, the digest of the body, the time, and the
// signature itself. { ok: true } or { ok: false, why }. The nonce is the
// caller's to check against the ones it has seen within maxSkew.
export async function verifyRequest({ method, url, headers, body, publicKey, now = Date.now() / 1000, maxSkew = 300 }) {
  const read = readSignature(headers);
  if (read.error) return { ok: false, why: read.error };
  const digest = hasBody(body) ? await contentDigest(body) : undefined;
  const covered = digest ? [...COMPONENTS, "content-digest"] : COMPONENTS;
  if (read.covered.join(" ") !== covered.join(" ")) return { ok: false, why: `the signature must cover ${covered.join(" ")}` };
  if (digest && headers.get("content-digest") !== digest) return { ok: false, why: "content-digest does not match the body" };
  if (Math.abs(now - read.created) > maxSkew) return { ok: false, why: `created is more than ${maxSkew} seconds from the runtime's clock` };
  const base = signatureBase({ method, url, digest, covered, created: read.created, nonce: read.nonce, keyId: read.keyId });
  const good = read.signature.length === 64 && await crypto.subtle.verify(SIGN, publicKey, read.signature, enc.encode(base));
  return good ? { ok: true, ...read } : { ok: false, why: "the signature does not verify" };
}

// An enrollment's proof that its sender holds the key: a signature over the
// context and the code or token it enrolls with, base64url.
export async function enrollProof(privateKey, codeOrToken) {
  return b64url(await crypto.subtle.sign(SIGN, privateKey, enc.encode(ENROLL_CONTEXT + codeOrToken)));
}
export async function verifyEnrollProof(publicKey, codeOrToken, proof) {
  if (typeof proof !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(proof)) return false;
  return crypto.subtle.verify(SIGN, publicKey, unb64url(proof), enc.encode(ENROLL_CONTEXT + codeOrToken));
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
