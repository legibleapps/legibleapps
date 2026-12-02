// What an app's `icon` may be: one emoji, or an .svg or .png in the app's files.
// Anything else is ignored with a warning, never refused.
// Pure, with no Node-only imports, and used by the CLI and by the platform
// (a Worker), so both apply the same rules.

export const ICON_MAX_BYTES = 65536;
export const ICON_TYPES = { svg: "image/svg+xml", png: "image/png" };

const NOT_ICON = (v) => `icon: ${JSON.stringify(v)} is neither one emoji nor an .svg or .png in files`;

// One emoji, in the RGI set (a lone character that needs U+FE0F to be an emoji is not).
export function isIconEmoji(value) {
  return typeof value === "string" && /^\p{RGI_Emoji}$/v.test(value);
}

// fileOf(path): { hash, size } of that file in the app's files, or null.
export async function resolveIcon(manifest, fileOf) {
  const value = manifest?.icon;
  if (value === undefined || value === null) return { kind: "none" };
  if (typeof value !== "string") return { kind: "ignored", warning: "icon must be a string: one emoji, or an .svg or .png in files" };
  if (isIconEmoji(value)) return { kind: "emoji", emoji: value };
  const ext = /\.([A-Za-z0-9]+)$/.exec(value)?.[1].toLowerCase();
  const type = ext && Object.hasOwn(ICON_TYPES, ext) ? ICON_TYPES[ext] : null;
  if (!type) {
    if (isIconEmoji(value + "️")) return { kind: "ignored", warning: `icon: ${JSON.stringify(value)} is not one emoji: add U+FE0F after it` };
    return { kind: "ignored", warning: NOT_ICON(value) };
  }
  const file = await fileOf(value);
  if (!file) return { kind: "ignored", warning: `icon: ${value} is not in files` };
  if (file.size > ICON_MAX_BYTES) return { kind: "ignored", warning: `icon: ${value} is over 64 KiB` };
  return { kind: "file", path: value, hash: file.hash, size: file.size, type };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const NUMBER = /^\s*(\d+(?:\.\d+)?|\.\d+)\s*(?:px)?\s*$/;

// A warning if the icon's own size, as far as it can be read, is not square; else null.
export function squareWarning(path, bytes) {
  const size = path.toLowerCase().endsWith(".png") ? pngSize(bytes) : svgSize(bytes);
  if (!size || size[0] === size[1]) return null;
  return `icon: ${path} is not square (${size[0]}×${size[1]})`;
}

function pngSize(bytes) {
  if (bytes.length < 24 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [view.getUint32(16), view.getUint32(20)];
}

function svgSize(bytes) {
  const text = new TextDecoder().decode(bytes);
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (!tag) return null;
  const attr = (name) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).find((v) => v !== undefined);
  const viewBox = attr("viewBox");
  if (viewBox !== undefined) {
    const n = viewBox.trim().split(/[\s,]+/).map(Number);
    return n.length === 4 && n.every(Number.isFinite) ? [n[2], n[3]] : null;
  }
  const w = NUMBER.exec(attr("width") ?? "")?.[1];
  const h = NUMBER.exec(attr("height") ?? "")?.[1];
  return w !== undefined && h !== undefined ? [Number(w), Number(h)] : null;
}
