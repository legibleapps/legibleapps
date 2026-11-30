// markdown: Markdown to HTML for text people wrote. Raw HTML in the source is
// shown as text, and links and images go only to http:, https:, mailto: or a
// relative address; any other scheme (javascript:, data:, ...) is dropped and
// the link's text kept.
import { Marked } from "marked";
import { escapeHtml, raw } from "./html.js";

const LINK_SCHEMES = new Set(["http", "https", "mailto"]);
const IMAGE_SCHEMES = new Set(["http", "https"]);

function allowed(href, schemes) {
  // The browser decodes character references in an attribute before it reads
  // the URL, so "&#106;avascript:" is a script URL. Decode the numeric ones,
  // and refuse a named one ("javascript&colon;") anywhere a scheme could be.
  let url = String(href ?? "").replace(/&#(x[0-9a-f]+|[0-9]+);?/gi, (_, n) =>
    String.fromCodePoint(Math.min(n[0].toLowerCase() === "x" ? parseInt(n.slice(1), 16) : parseInt(n, 10), 0x10ffff)));
  if (/&[a-z][a-z0-9]*;/i.test(url.split(/[/?#]/)[0])) return false;
  // Browsers also ignore tabs, newlines and control characters in a URL.
  url = url.replace(/[\u0000-\u0020\u007f-\u009f]/g, "");
  const scheme = url.match(/^([a-z][a-z0-9+.-]*):/i);
  return !scheme || schemes.has(scheme[1].toLowerCase());
}

const marked = new Marked({
  renderer: {
    html: ({ text }) => escapeHtml(text),
    link(token) {
      return allowed(token.href, LINK_SCHEMES) ? false : this.parser.parseInline(token.tokens);
    },
    image(token) {
      return allowed(token.href, IMAGE_SCHEMES) ? false : escapeHtml(token.text);
    },
  },
});

export function markdown(text) {
  return raw(marked.parse(String(text ?? "")));
}
