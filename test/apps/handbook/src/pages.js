// The newest record of each page, by title; and a page's id from its title.
export function latest(records) {
  const byId = new Map();
  for (const r of records) byId.set(r.body.pageId, r);
  return [...byId.values()].sort((a, b) => a.body.title.localeCompare(b.body.title));
}

export const pageId = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64) || "page";
