// The two helpers apps may use (docs/app-development.md § Two helpers).
import assert from "node:assert/strict";
import { test } from "node:test";
import { html, markdown, raw } from "../sdk/index.js";

test("html escapes interpolated values", () => {
  assert.equal(String(html`<p>${`<script>alert("x")</script> & 'y'`}</p>`),
    "<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;</p>");
});

test("html leaves the template's own markup alone", () => {
  assert.equal(String(html`<b class="a">hi</b>`), `<b class="a">hi</b>`);
});

test("html does not escape a nested template twice", () => {
  const item = html`<li>${"a & b"}</li>`;
  assert.equal(String(html`<ul>${item}</ul>`), "<ul><li>a &amp; b</li></ul>");
});

test("html renders arrays item by item, escaping plain strings in them", () => {
  const items = ["<x>", html`<i>y</i>`];
  assert.equal(String(html`<p>${items}</p>`), "<p>&lt;x&gt;<i>y</i></p>");
});

test("html renders null, undefined and false as nothing, and 0 as 0", () => {
  assert.equal(String(html`<p>${null}${undefined}${false}${0}</p>`), "<p>0</p>");
});

test("html quotes a value used as an unquoted attribute, so it cannot add attributes", () => {
  assert.equal(String(html`<a href=${"/p/x onmouseover=alert(1)"}>x</a>`),
    `<a href="/p/x onmouseover=alert(1)">x</a>`);
});

test("html escapes inside a quoted attribute", () => {
  assert.equal(String(html`<input value="${`a"b`}">`), `<input value="a&quot;b">`);
});

test("raw passes trusted markup through", () => {
  assert.equal(String(html`<div>${raw("<em>ok</em>")}</div>`), "<div><em>ok</em></div>");
});

test("markdown renders ordinary Markdown", () => {
  assert.equal(String(markdown("# Title\n\nSome *text*.")).trim(), "<h1>Title</h1>\n<p>Some <em>text</em>.</p>");
});

test("markdown output is not escaped again by html", () => {
  assert.match(String(html`<article>${markdown("**b**")}</article>`), /<article><p><strong>b<\/strong><\/p>/);
});

test("markdown shows raw HTML as text", () => {
  const out = String(markdown("Hi <script>alert(1)</script>\n\n<div onclick=x>y</div>"));
  assert.doesNotMatch(out, /<script|<div/);
  assert.match(out, /&lt;script&gt;/);
});

test("markdown keeps http, https, mailto and relative links", () => {
  for (const href of ["https://example.test/a", "http://example.test", "mailto:a@example.test", "/apps/policies/p/x", "other-page", "#section"]) {
    assert.match(String(markdown(`[x](${href})`)), new RegExp(`<a href="${href.replace(/[/#.]/g, "\\$&")}"`), href);
  }
});

test("markdown drops the link, and keeps the text, for any other scheme", () => {
  for (const href of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<b>", "vbscript:x", "file:///etc/passwd"]) {
    const out = String(markdown(`[click *me*](${href})`));
    assert.doesNotMatch(out, /<a /, href);
    assert.match(out, /click <em>me<\/em>/, href);
  }
});

test("markdown does not link a scheme hidden behind entities or control characters", () => {
  for (const src of ["[x](&#106;avascript:alert(1))", "[x](java&#9;script:alert(1))", "[x](<java\tscript:alert(1)>)", "<javascript:alert(1)>",
    "[x](javascript&colon;alert(1))", "[x](&#x6A;avascript&#58;alert(1))", "[x](&#0000106avascript:alert(1))"]) {
    assert.doesNotMatch(String(markdown(src)), /<a /, src);
  }
});

test("markdown keeps a link whose query string has ampersands", () => {
  assert.match(String(markdown("[x](https://example.test/a?b=1&c=2&amp;d=3)")), /<a href="https:\/\/example.test\/a\?b=1&c=2/);
});

test("markdown drops images that are not http, https or relative", () => {
  assert.doesNotMatch(String(markdown("![alt](javascript:alert(1))")), /<img/);
  assert.match(String(markdown("![alt](/logo.png)")), /<img src="\/logo.png" alt="alt"/);
});
