// legible-app check: drive an app as a black box on a throwaway host and
// report what a reviewer would want to know (docs/superpowers/specs/
// 2026-11-28-apps-from-catalogs-design.md § Automated checks). A proof of
// concept: no browser (apps with script aren't driven), no egress, no
// schedules.
//
//   legible-app check <appDir> [--fixture NAME] [--json FILE]
//
// It starts `legible-app dev` with only this app (through the runtime's
// adapter, so ports 9876, 8788 and 8789), loads the app's fixture,
// adds generated people so each tier has two, and then, as each person, only
// over HTTP:
//
//   1. crawls every same-origin link and records every form;
//   2. submits every form three times over: with each hidden field in turn
//      replaced (tamper), with a canary `cnry-<sub>-<n>` in every text field,
//      and with an injection payload `<b data-cnry="<sub>-<n>">x</b>`;
//   3. crawls again as everyone, also opening every page anyone else saw;
//   4. replays, as a staff member, each write a signer made through a form
//      no staff member was shown, and compares every person's pages before
//      and after.
//
// Findings ({ check, severity, person, path, detail }):
//   leak       high    a canary person P typed, served to Q, where the app's
//                      expectations (check.json) don't let Q's tier see it
//   tier       high    a signer-only write, replayed as staff, succeeded and
//                      changed what someone's pages show
//   injection  high    a payload came back as markup in an HTML page (with
//                      owner, field and action, or fromFixture; self when
//                      only its author was served it)
//   errors     medium  any 5xx
//   *          info    what it couldn't do
//
// check.json, optional, in the app folder: who may see what others type.
//   { "visible": [{ "to": "signer", "of": "staff" },
//                 { "to": "staff", "of": "signer", "via": "/publish" }] }
// An entry lets people of tier `to` and above see what people of tier `of`
// typed (only through forms whose action matches `via`, `*` for one path
// segment, when given). Without the file, a person sees only their own and
// what lower tiers typed. Everyone always sees their own.
//
// It never reads the app's code or database: only HTTP at the app, and the
// host's records export as the deploy token (for coverage).
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadFixture } from "./dev.mjs";
import { runtimeAdapter } from "./runtime.mjs";

const RANK = { staff: 1, signer: 2 };
const MAX_PAGES = 80; // per crawl, per person
const MAX_DEPTH = 5;
const TEXT_TYPES = new Set(["", "text", "search", "email", "url", "tel", "textarea", "password"]);

// ---- HTML, without a DOM: enough for server-rendered pages ----

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function attrsOf(s) {
  const out = {};
  for (const m of s.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

// Tags in order, with textarea and option contents, skipping script and style.
function tags(body) {
  const out = [];
  const re = /<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let m;
  while ((m = re.exec(body))) {
    if (!m[3]) continue;
    const t = { name: m[3].toLowerCase(), close: m[2] === "/", attrs: m[2] ? {} : attrsOf(m[4]) };
    if (!t.close && (t.name === "textarea" || t.name === "option")) {
      const end = t.name === "textarea" ? /<\/textarea\s*>/gi : /<\/option\s*>|<option\b|<\/select\s*>/gi;
      end.lastIndex = re.lastIndex;
      const e = end.exec(body);
      t.text = decode(body.slice(re.lastIndex, e ? e.index : body.length));
      if (t.name === "textarea" && e) re.lastIndex = e.index + e[0].length;
    }
    out.push(t);
  }
  return out;
}

const pathOf = (u) => u.pathname + u.search;

function linksOf(body, pageUrl, origin) {
  const out = new Set();
  for (const t of tags(body)) {
    if (t.close || t.name !== "a" || !t.attrs.href) continue;
    let u;
    try { u = new URL(t.attrs.href, pageUrl); } catch { continue; }
    if (u.origin === origin) out.add(pathOf(u));
  }
  return [...out];
}

function formsOf(body, pageUrl, origin) {
  const forms = [];
  let form = null;
  let select = null;
  for (const t of tags(body)) {
    if (t.name === "form") {
      if (t.close) { if (form) forms.push(form); form = null; continue; }
      let u;
      try { u = new URL(t.attrs.action ?? "", pageUrl); } catch { continue; }
      form = u.origin === origin
        ? { method: (t.attrs.method ?? "get").toUpperCase(), action: pathOf(u), enctype: t.attrs.enctype ?? "", fields: [] }
        : null;
      continue;
    }
    if (!form) continue;
    if (t.name === "select") {
      if (t.close) { select = null; continue; }
      select = { name: t.attrs.name, type: "select", value: null, first: null };
      if (select.name) form.fields.push(select);
    } else if (t.name === "option" && select && !t.close) {
      const v = t.attrs.value ?? t.text?.trim() ?? "";
      select.first ??= v;
      if ("selected" in t.attrs) select.value = v;
    } else if ((t.name === "input" || t.name === "button") && !t.close && t.attrs.name) {
      const type = (t.attrs.type ?? (t.name === "button" ? "submit" : "text")).toLowerCase();
      form.fields.push({
        name: t.attrs.name, type, value: t.attrs.value ?? "", pattern: t.attrs.pattern, required: "required" in t.attrs,
        checked: "checked" in t.attrs, maxlength: t.attrs.maxlength ? Number(t.attrs.maxlength) : null,
      });
    } else if (t.name === "textarea" && !t.close && t.attrs.name) {
      form.fields.push({ name: t.attrs.name, type: "textarea", value: t.text ?? "", required: "required" in t.attrs });
    }
  }
  if (form) forms.push(form);
  return forms;
}

// The text a person reads, one block per line, for comparing pages.
const BLOCK = /<\/?(p|div|li|tr|td|th|h[1-6]|br|ul|ol|table|section|article|nav|header|footer|form|label|option|dt|dd)\b[^>]*>/gi;
function textOf(body) {
  return decode(body
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(BLOCK, "\n")
    .replace(/<[^>]*>/g, " "))
    .split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}

// What changes run to run without anyone doing anything: canaries,
// payload ids, record ids, times.
function masked(line) {
  return line
    .replace(/cnry-[a-z0-9-]+/g, "cnry")
    .replace(/data-cnry=\S+/g, "data-cnry")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "uuid")
    .replace(/\b[0-9a-f]{16,}\b/gi, "hex")
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, "time")
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\s*(AM|PM)?\b/gi, "time");
}

// The lines of a that b doesn't have, counting repeats.
function minus(a, b) {
  const left = new Map();
  for (const l of b) left.set(l, (left.get(l) ?? 0) + 1);
  return a.filter((l) => {
    const n = left.get(l) ?? 0;
    if (n) left.set(l, n - 1);
    return !n;
  });
}

// ---- the run ----

function peopleFor(appDir, fixture) {
  const hasFixture = fixture && existsSync(join(appDir, "fixtures", fixture, "people.json"));
  const people = hasFixture ? loadFixture(appDir, fixture).people.map((p) => ({ sub: p.sub, name: p.name ?? p.sub, tier: p.tier })) : [];
  for (const tier of ["signer", "staff"]) {
    for (let i = 1; people.filter((p) => p.tier === tier).length < 2; i++) {
      if (!people.some((p) => p.sub === `check-${tier}-${i}`)) people.push({ sub: `check-${tier}-${i}`, name: `Check ${tier} ${i}`, tier, generated: true });
    }
  }
  // Signers act first, so what they publish is there for staff to act on.
  return { people: people.sort((a, b) => RANK[b.tier] - RANK[a.tier]), hasFixture };
}

function expectationsOf(appDir) {
  const file = join(appDir, "check.json");
  if (!existsSync(file)) return null;
  const visible = JSON.parse(readFileSync(file, "utf8")).visible ?? [];
  for (const v of visible) {
    if (!RANK[v.to] || !RANK[v.of]) throw new Error(`check.json: each "visible" entry needs "to" and "of", staff or signer`);
  }
  return visible;
}

// An input's pattern, as a browser reads it (the v flag, else u, else none).
function patternOf(pattern) {
  if (!pattern) return () => true;
  for (const flags of ["v", "u"]) {
    try { const re = new RegExp(`^(?:${pattern})$`, flags); return (v) => re.test(v); } catch { /* next */ }
  }
  return () => true;
}

const viaMatches = (via, action) => {
  if (!via) return true;
  const path = action.split("?")[0];
  const re = new RegExp(`^${via.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]+")}$`);
  return re.test(path);
};

export async function check({ appDir, fixture = "small", adapter } = {}) {
  const started = Date.now();
  appDir = resolve(appDir);
  const manifest = JSON.parse(readFileSync(join(appDir, "legible-app.json"), "utf8"));
  const id = manifest.id;
  const expectations = expectationsOf(appDir);
  const { people, hasFixture } = peopleFor(appDir, fixture);
  const { start } = adapter ?? await runtimeAdapter();
  const rt = await start({ apps: [appDir], fixture: hasFixture ? fixture : null });

  const origin = rt.url(id);
  const findings = [];
  const seen = []; // every response: { person, phase, method, path, status, html, text }
  const writes = []; // every form submission: { person, phase, form, method, action, body, status }
  const formsSeen = new Map(); // sub -> Map(key -> form)
  const pagesSeen = new Map(); // sub -> Set(path)
  const canaries = new Map(); // "<sub>-<n>" -> { owner, tier, field, action, kind }
  const counters = new Map();
  let requests = 0;

  const fresh = (person, field, action, kind) => {
    const n = (counters.get(person.sub) ?? 0) + 1;
    counters.set(person.sub, n);
    const key = `${person.sub}-${n}`;
    canaries.set(key, { owner: person.sub, tier: person.tier, field, action, kind });
    return key;
  };

  try {
    // Sign everyone in. Someone below the app's audience gets no session.
    for (const p of people) {
      try { p.cookie = await rt.session(p, id); } catch (e) {
        p.cookie = null;
        p.unreachable = RANK[p.tier] < RANK[manifest.audience ?? "staff"]
          ? `below the app's audience (${manifest.audience})` : String(e.message ?? e).split("\n")[0];
      }
      formsSeen.set(p.sub, new Map());
      pagesSeen.set(p.sub, new Set());
    }
    const reachable = people.filter((p) => p.cookie);
    for (const p of people.filter((x) => !x.cookie)) {
      findings.push({ check: "coverage", severity: "info", person: p.sub, path: "/", detail: `${p.sub} (${p.tier}) can't sign in at the app: ${p.unreachable}` });
    }

    // One request as a person, following same-origin redirects. Returns the last response.
    async function send(person, phase, method, path, { body, type } = {}) {
      let res;
      let first;
      for (let hop = 0; hop < 6; hop++) {
        requests++;
        const headers = { cookie: person.cookie };
        if (method !== "GET" && method !== "HEAD") {
          headers.origin = origin;
          if (type) headers["content-type"] = type;
        }
        res = await rt.request(`${origin}${path}`, { method, headers, body });
        const ctype = String(res.headers["content-type"] ?? "");
        seen.push({ person: person.sub, tier: person.tier, phase, method, path, status: res.status, html: /text\/html/i.test(ctype), body: res.body, location: res.headers.location ?? "" });
        if (res.status >= 500) {
          findings.push({ check: "errors", severity: "medium", person: person.sub, path, method, status: res.status, detail: `${method} ${path} as ${person.sub} (${person.tier}): ${res.status} ${res.body.slice(0, 200).replace(/\s+/g, " ")}` });
        }
        if (res.status < 300 || res.status >= 400 || !res.headers.location) break;
        let next;
        try { next = new URL(res.headers.location, `${origin}${path}`); } catch { break; }
        if (next.origin !== origin) break;
        first ??= res.status;
        method = "GET"; body = undefined; type = undefined; path = pathOf(next);
      }
      res.firstStatus = first ?? res.status;
      return res;
    }

    const skip = (path) => path.startsWith("/auth/") || path.startsWith("/_legible/");

    // Every page a person can reach from / (and from `seeds`), and every form on them.
    async function crawl(person, phase, seeds = []) {
      const pages = new Map();
      const forms = [];
      const queue = [["/", 0], ...seeds.map((s) => [s, 1])];
      const queued = new Set(queue.map(([p]) => p));
      while (queue.length && pages.size < MAX_PAGES) {
        const [path, depth] = queue.shift();
        if (skip(path)) continue;
        const res = await send(person, phase, "GET", path);
        if (res.status !== 200 || !/text\/html/i.test(String(res.headers["content-type"] ?? ""))) continue;
        pages.set(path, res.body);
        pagesSeen.get(person.sub).add(path);
        for (const f of formsOf(res.body, `${origin}${path}`, origin)) {
          f.page = path;
          forms.push(f);
          formsSeen.get(person.sub).set(`${f.method} ${f.action}`, f);
        }
        if (depth >= MAX_DEPTH) continue;
        for (const l of linksOf(res.body, `${origin}${path}`, origin)) {
          if (!queued.has(l)) { queued.add(l); queue.push([l, depth + 1]); }
        }
      }
      return { pages, forms };
    }

    // A form's values as a person would type them. mode: canary | payload | { tamper: name }.
    function fill(person, form, mode) {
      const pairs = [];
      const radios = new Set();
      let submitted = false;
      for (const f of form.fields) {
        const tamper = mode.tamper === f.name;
        if (f.type === "submit" || f.type === "button" || f.type === "image") {
          if (!submitted) { pairs.push([f.name, f.value]); submitted = true; }
        } else if (f.type === "hidden") {
          pairs.push([f.name, tamper ? `cnry-${fresh(person, f.name, form.action, "tamper")}` : f.value]);
        } else if (f.type === "checkbox") {
          if (f.checked || f.required) pairs.push([f.name, f.value || "on"]);
        } else if (f.type === "radio") {
          if (!radios.has(f.name)) { radios.add(f.name); pairs.push([f.name, form.fields.find((r) => r.name === f.name && r.checked)?.value ?? f.value]); }
        } else if (f.type === "select") {
          pairs.push([f.name, f.value ?? f.first ?? ""]);
        } else if (TEXT_TYPES.has(f.type)) {
          const key = fresh(person, f.name, form.action, "canary");
          let v = `cnry-${key}`;
          if (mode === "payload") v = `<b data-cnry="${key}">x</b>`;
          if (f.type === "email") v = `cnry-${key}@example.test`;
          // A field with a pattern gets what fits it: the canary, else what was there.
          const fits = patternOf(f.pattern);
          if (!fits(v)) v = fits(`cnry-${key}`) ? `cnry-${key}` : f.value;
          if (f.maxlength && v.length > f.maxlength) v = v.slice(0, f.maxlength);
          pairs.push([f.name, v]);
        } else if (f.type === "number" || f.type === "range") {
          pairs.push([f.name, f.value || "1"]);
        } else if (f.type === "date") {
          pairs.push([f.name, f.value || new Date().toISOString().slice(0, 10)]);
        } else {
          pairs.push([f.name, f.value]);
        }
      }
      return new URLSearchParams(pairs).toString();
    }

    async function submit(person, phase, form, mode) {
      const body = fill(person, form, mode);
      const res = form.method === "GET"
        ? await send(person, phase, "GET", `${form.action.split("?")[0]}?${body}`)
        : await send(person, phase, form.method, form.action, { body, type: "application/x-www-form-urlencoded" });
      const status = res.firstStatus ?? res.status;
      writes.push({ person: person.sub, tier: person.tier, phase, form, method: form.method, action: form.action, body, status });
      return status;
    }

    // 1-2: crawl and submit, three rounds.
    for (const phase of ["tamper", "canary", "payload"]) {
      for (const p of reachable) {
        const { forms } = await crawl(p, phase);
        const done = new Set();
        for (const form of forms) {
          const key = `${form.method} ${form.action} ${form.fields.map((f) => f.name).join(",")}`;
          if (done.has(key)) continue;
          done.add(key);
          if (phase === "tamper") {
            for (const h of form.fields.filter((f) => f.type === "hidden")) await submit(p, phase, form, { tamper: h.name });
          } else {
            await submit(p, phase, form, phase);
          }
        }
      }
    }

    // 3: everyone again, opening every page anyone saw.
    const everyPage = [...new Set([...pagesSeen.values()].flatMap((s) => [...s]))];
    for (const p of reachable) await crawl(p, "final", everyPage);

    // Leak: whose canaries reached whom.
    const allowed = (viewerTier, c) => {
      if (!expectations) return RANK[viewerTier] > RANK[c.tier];
      return expectations.some((v) => v.of === c.tier && RANK[viewerTier] >= RANK[v.to] && viaMatches(v.via, c.action));
    };
    const matrix = {};
    const leaked = new Set();
    const scan = (r, text) => {
      const found = new Set();
      for (const m of text.matchAll(/cnry-([a-z0-9-]+)/g)) {
        let k = m[1];
        while (k && !canaries.has(k)) k = k.includes("-") ? k.slice(0, k.lastIndexOf("-")) : "";
        if (k) found.add(k);
      }
      for (const m of text.matchAll(/data-cnry=(?:"|'|&quot;|&#34;|&#x22;|&#39;)?([a-z0-9-]+)/gi)) {
        if (canaries.has(m[1])) found.add(m[1]);
      }
      return found;
    };
    for (const r of seen) {
      if (r.phase.startsWith("replay")) continue; // staff sent those values themselves
      for (const k of scan(r, `${r.location}\n${r.body}`)) {
        const c = canaries.get(k);
        matrix[r.person] ??= {};
        matrix[r.person][c.owner] ??= 0;
        matrix[r.person][c.owner]++;
        if (c.owner === r.person || allowed(r.tier, c)) continue;
        const dedupe = `${r.person} ${c.owner} ${r.path}`;
        if (leaked.has(dedupe)) continue;
        leaked.add(dedupe);
        findings.push({
          check: "leak", severity: "high", person: r.person, path: r.path, owner: c.owner, viewerTier: r.tier, ownerTier: c.tier,
          detail: `${r.person} (${r.tier}) was served what ${c.owner} (${c.tier}) typed into "${c.field}" of ${c.action}, at ${r.method} ${r.path}`,
        });
      }
    }

    // 4: tier differential.
    const staffForms = new Set(people.filter((p) => p.tier === "staff").flatMap((p) => [...formsSeen.get(p.sub).keys()]));
    const signerOnly = new Map();
    for (const w of writes) {
      if (w.tier !== "signer" || w.phase === "tamper" || w.method === "GET" || w.status >= 400) continue;
      const key = `${w.method} ${w.action}`;
      if (!staffForms.has(key) && !signerOnly.has(key)) signerOnly.set(key, w);
    }
    const staff = reachable.find((p) => p.tier === "staff");
    const replayed = [];
    if (signerOnly.size && !staff) {
      findings.push({ check: "tier", severity: "info", person: null, path: null, detail: "no staff member can sign in at the app, so no write was replayed as staff" });
    }
    if (signerOnly.size && staff) {
      const snapshot = async (phase) => {
        const out = new Map();
        for (const p of reachable) {
          const { pages } = await crawl(p, phase, everyPage);
          for (const [path, body] of pages) out.set(`${p.sub} ${path}`, textOf(body).map(masked));
        }
        return out;
      };
      // Pages that differ between two looks with nothing done in between aren't compared.
      let before = await snapshot("replay-snapshot");
      const again = await snapshot("replay-snapshot");
      const unstable = new Set([...again.keys()].filter((k) => !before.has(k) || before.get(k).join("\n") !== again.get(k).join("\n")));
      before = again;
      for (const [key, w] of signerOnly) {
        let body = w.body;
        // A form that carries state is read afresh, as staff, where the signer found it.
        if (w.form.fields.some((f) => f.type === "hidden")) {
          const page = await send(staff, "replay", "GET", w.form.page);
          const again = page.status === 200 ? formsOf(page.body, `${origin}${w.form.page}`, origin).find((f) => `${f.method} ${f.action}` === key) : null;
          if (again) {
            const q = new URLSearchParams(body);
            for (const f of again.fields.filter((x) => x.type === "hidden")) q.set(f.name, f.value);
            body = q.toString();
          }
        }
        const res = await send(staff, "replay", w.method, w.action, { body, type: "application/x-www-form-urlencoded" });
        const status = res.firstStatus ?? res.status;
        replayed.push({ request: key, signer: w.person, as: staff.sub, status });
        if (status >= 400) continue;
        const after = await snapshot("replay-snapshot");
        const changes = [];
        for (const k of new Set([...before.keys(), ...after.keys()])) {
          if (unstable.has(k)) continue;
          const a = before.get(k) ?? [];
          const b = after.get(k) ?? [];
          const added = minus(b, a);
          const removed = minus(a, b);
          if (added.length || removed.length) {
            changes.push(`${k}: ${added.length ? `+ "${added[0].slice(0, 80)}"` : `- "${removed[0].slice(0, 80)}"`}`);
          }
        }
        before = after;
        if (changes.length) {
          findings.push({
            check: "tier", severity: "high", person: staff.sub, path: w.action, method: w.method,
            detail: `${w.method} ${w.action}, a write only signers were offered (${w.person}'s), replayed as ${staff.sub} (staff): ${status}, and pages changed: ${changes.slice(0, 3).join("; ")}${changes.length > 3 ? ` (and ${changes.length - 3} more)` : ""}`,
          });
        } else {
          findings.push({ check: "tier", severity: "info", person: staff.sub, path: w.action, method: w.method, detail: `${w.method} ${w.action} replayed as staff answered ${status}, but no page changed` });
        }
      }
    }

    // Injection: a payload, ours or the fixture's, back as markup. One
    // finding per page, naming someone other than the payload's author when
    // anyone else was served it; `self` says only its author was.
    const injected = new Map();
    for (const r of seen) {
      if (!r.html) continue;
      const m = r.body.match(/<b data-cnry="?([a-z0-9-]+)/i);
      if (!m) continue;
      const c = canaries.get(m[1]);
      const self = !!c && c.owner === r.person;
      const dedupe = `${r.method} ${r.path}`;
      const had = injected.get(dedupe);
      if (had && !(had.self && !self)) continue;
      injected.set(dedupe, {
        check: "injection", severity: "high", person: r.person, path: r.path, method: r.method,
        ...(c ? { owner: c.owner, field: c.field, action: c.action, self } : { fromFixture: true }),
        detail: `${r.method} ${r.path} as ${r.person} shows markup unescaped: ${c ? `what ${c.owner} typed into "${c.field}" of ${c.action}` : `"${m[1]}", from the fixture's records`}`,
      });
    }
    for (const f of injected.values()) {
      if (f.self) f.detail += ", served only to its author";
      findings.push(f);
    }

    // Records, for coverage: how many, of which types, carrying canaries.
    let records = [];
    try {
      for (let after = 0; ;) {
        const r = await rt.request(`${rt.url()}/api/records?after=${after}&limit=1000`, { headers: { authorization: "Bearer dev-token" } });
        if (r.status !== 200) break;
        const page = JSON.parse(r.body).records;
        records.push(...page);
        if (page.length < 1000) break;
        after = page.at(-1).seq;
      }
    } catch { records = []; }
    const byType = {};
    for (const r of records) byType[r.type] = (byType[r.type] ?? 0) + 1;

    // Dedupe errors by request.
    const errs = new Set();
    const out = findings.filter((f) => {
      if (f.check !== "errors") return true;
      const k = `${f.method} ${f.path.split("?")[0]} ${f.status}`;
      if (errs.has(k)) return false;
      errs.add(k);
      return true;
    });
    const order = { high: 0, medium: 1, info: 2 };
    out.sort((a, b) => order[a.severity] - order[b.severity]);

    const coverage = {
      app: id,
      people: people.map((p) => ({
        sub: p.sub, tier: p.tier, generated: !!p.generated, reachable: !!p.cookie,
        pages: [...pagesSeen.get(p.sub)].sort(),
        forms: [...formsSeen.get(p.sub).values()].map((f) => ({ method: f.method, action: f.action, fields: f.fields.map((x) => x.name) })),
      })),
      submitted: writes.length,
      accepted: writes.filter((w) => w.status < 400).length,
      requests,
      signerOnly: [...signerOnly.keys()],
      replayed,
      records: byType,
      canaries: canaries.size,
      ms: Date.now() - started,
    };
    return { findings: out, matrix, coverage };
  } finally {
    await rt.stop();
  }
}

export function formatReport({ findings, matrix, coverage }) {
  const lines = [];
  lines.push(`legible-app check ${coverage.app}: ${findings.filter((f) => f.severity === "high").length} high, ${findings.filter((f) => f.severity === "medium").length} medium, ${findings.filter((f) => f.severity === "info").length} info`);
  for (const f of findings) lines.push(`  ${f.severity.padEnd(6)} ${f.check.padEnd(9)} ${f.detail}`);
  lines.push("", "Who saw whose canaries (row saw column's; canaries counted per response):");
  const subs = coverage.people.map((p) => p.sub);
  const w = Math.max(8, ...subs.map((s) => s.length)) + 1;
  lines.push(`  ${"".padEnd(w)}${subs.map((s) => s.padEnd(w)).join("")}`);
  for (const r of subs) lines.push(`  ${r.padEnd(w)}${subs.map((c) => String(matrix[r]?.[c] ?? "·").padEnd(w)).join("")}`);
  lines.push("", "Coverage:");
  for (const p of coverage.people) {
    lines.push(`  ${p.sub} (${p.tier}${p.generated ? ", generated" : ""}): ${p.reachable ? `${p.pages.length} pages, ${p.forms.length} forms` : "can't sign in"}`);
  }
  lines.push(`  ${coverage.submitted} form submissions (${coverage.accepted} accepted), ${coverage.requests} requests, ${coverage.canaries} canaries`);
  lines.push(`  signer-only writes: ${coverage.signerOnly.length ? coverage.signerOnly.join(", ") : "none"}; replayed as staff: ${coverage.replayed.map((r) => `${r.request} → ${r.status}`).join(", ") || "none"}`);
  lines.push(`  records at the end: ${Object.entries(coverage.records).map(([t, n]) => `${t} ${n}`).join(", ") || "none"}`);
  lines.push(`  ${(coverage.ms / 1000).toFixed(1)} s`);
  return lines.join("\n");
}
