// A record's own signature, checked (app contract § A record's signature):
// the algorithms of Legible Records (records.md § Algorithms). A host signs
// with ml-dsa-65 (ML-DSA-65, FIPS 204, pure, empty context); ed25519 still
// verifies what was signed with it. A signature verifies only with a key of
// its own alg. Node has no ML-DSA, so that is @noble/post-quantum.
import { createPublicKey, verify } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

// Each alg's public key and signature lengths, in bytes.
export const ALGS = {
  "ml-dsa-65": { publicKey: 1952, signature: 3309 },
  ed25519: { publicKey: 32, signature: 64 },
};

// The bytes of canonical base64url (no padding, unused low bits zero) of
// `length` bytes, or null.
function canonical(text, length) {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const bytes = Buffer.from(text, "base64url");
  return bytes.length === length && bytes.toString("base64url") === text ? bytes : null;
}

// True when `value` (base64url) is a signature by `key` ({ alg, public_key },
// as a key set lists it) over `message` (a string, as UTF-8), made with
// `alg`. False for an alg other than the key's, one this doesn't know, or a
// key or signature not of its alg's length.
export function verifiesWith(key, alg, message, value) {
  const lengths = Object.hasOwn(ALGS, alg) ? ALGS[alg] : null;
  if (!lengths || key?.alg !== alg) return false;
  const pub = canonical(key.public_key, lengths.publicKey);
  const sig = canonical(value, lengths.signature);
  if (!pub || !sig) return false;
  const msg = Buffer.from(message, "utf8");
  try {
    if (alg === "ml-dsa-65") return ml_dsa65.verify(sig, msg, pub);
    return verify(null, msg, createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key.public_key }, format: "jwk" }), sig);
  } catch {
    return false; // a public key that isn't one
  }
}
