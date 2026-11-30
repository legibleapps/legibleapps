// outpost access-log: export the outpost's access log as NDJSON, and record a
// break-glass note as the signed-in person. The outpost logs each page read
// as an export (reads within five minutes fold into one entry) and each note.
const PAGE = 500;

async function call(url, token, path, init = {}) {
  const res = await fetch(`${url.replace(/\/$/, "")}${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text}`);
  return JSON.parse(text);
}

// Every entry from `since` (a duration such as 30d), oldest first, one JSON
// object per line, paging on the outpost's `next` cursor.
export async function exportLog(url, token, { since, who, kinds = [], limit = PAGE } = {}, print = (line) => process.stdout.write(`${line}\n`)) {
  const params = new URLSearchParams();
  if (since) params.set("since", since);
  if (who) params.set("who", who);
  for (const k of kinds) params.append("kind", k);
  params.set("limit", String(limit));
  let after = 0;
  for (;;) {
    const { entries, next } = await call(url, token, `/api/access-log?${after ? `after=${after}&` : ""}${params}`);
    for (const e of entries) print(JSON.stringify(e));
    // A short page is the last (the outpost sends as many as asked while it
    // has them): every page read is counted in the export's entry.
    if (entries.length < limit || !Number.isInteger(next) || next <= after) return;
    after = next;
  }
}

export async function note(url, token, reason) {
  await call(url, token, "/api/access-log/note", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason }),
  });
}
