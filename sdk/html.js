// html: a tagged template that escapes every interpolated value, so an app
// builds pages without calling an escape function by hand.
//
//   html`<h1>${title}</h1><ul>${items.map((i) => html`<li>${i.name}</li>`)}</ul>`
//
// A value is escaped unless it is itself an html result or wrapped in raw().
// Arrays render item by item; null, undefined and false render as nothing.
// A value used as an unquoted attribute (href=${url}) is quoted for you.
// The result is an object: pass String(result) or result.toString() to Response.

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

class Html {
  constructor(text) { this.text = text; }
  toString() { return this.text; }
}

// Markup that is already safe. Every use is a place escaping is switched off.
export function raw(markup) {
  return new Html(String(markup ?? ""));
}

function render(value) {
  if (value instanceof Html) return value.text;
  if (Array.isArray(value)) return value.map(render).join("");
  if (value === null || value === undefined || value === false) return "";
  return escapeHtml(value);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) {
    const unquotedAttribute = /=$/.test(strings[i]);
    out += unquotedAttribute ? `"${render(values[i])}"` : render(values[i]);
    out += strings[i + 1];
  }
  return new Html(out);
}
