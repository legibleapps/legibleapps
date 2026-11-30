// A stand-in for OSV (api.osv.dev): querybatch and vulns/<id>, over invented data.
//
//   POST /__mock  { vulns?, down?, garbage?, delayMs?, shortResults?, missing?, reset? }
//     vulns         { "<purl without version>": [vuln objects] }; a vuln matches every version
//                   unless an affected[] entry lists `versions`
//     down          true: hang up on every request
//     garbage       true: answer 200 with text that is not JSON
//     delayMs       wait this long before answering
//     shortResults  true: querybatch answers one result too few
//     missing       ids that GET /v1/vulns/<id> answers 404 for
//     reset         forgets everything, requests included
//   GET  /__mock  { requests: [{ method, path, body }] }
//
// Run as a script (`node tests/mock-osv.mjs <port>`) it prints its origin.
import http from "node:http";

export function startMockOsv(port = 0) {
  let vulns = {};
  let sw = {};
  let requests = [];

  const json = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  // The configured vulns that apply to this versioned purl.
  function matching(purl) {
    const at = purl.lastIndexOf("@");
    const version = purl.slice(at + 1);
    return (vulns[purl.slice(0, at)] ?? []).filter((v) => {
      const listed = (v.affected ?? []).flatMap((a) => a.versions ?? []);
      return listed.length === 0 || listed.includes(version);
    });
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const path = new URL(req.url, "http://mock").pathname;
      if (path === "/__mock") {
        if (req.method === "GET") return json(res, 200, { requests });
        const s = JSON.parse(raw || "{}");
        if (s.reset) { vulns = {}; sw = {}; requests = []; }
        if (s.vulns) vulns = { ...vulns, ...s.vulns };
        for (const k of ["down", "garbage", "delayMs", "shortResults", "missing"]) if (k in s) sw[k] = s[k];
        return json(res, 200, { ok: true });
      }
      let body = raw;
      try { body = JSON.parse(raw); } catch { /* keep the text */ }
      requests.push({ method: req.method, path, body });
      if (sw.down) return req.socket.destroy();
      if (sw.delayMs) await new Promise((r) => setTimeout(r, sw.delayMs));
      if (sw.garbage) { res.writeHead(200, { "content-type": "application/json" }); return res.end("<html>not json"); }
      if (req.method === "POST" && path === "/v1/querybatch") {
        const results = body.queries.map((q) => ({ vulns: matching(q.package.purl).map((v) => ({ id: v.id, modified: "2026-11-01T00:00:00Z" })) }));
        if (sw.shortResults) results.pop();
        return json(res, 200, { results });
      }
      const m = path.match(/^\/v1\/vulns\/(.+)$/);
      if (req.method === "GET" && m) {
        const id = decodeURIComponent(m[1]);
        const v = (sw.missing ?? []).includes(id) ? null : Object.values(vulns).flat().find((x) => x.id === id);
        return v ? json(res, 200, v) : json(res, 404, { code: 5, message: "Bug not found" });
      }
      return json(res, 404, { message: "not found" });
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({ base, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { base } = await startMockOsv(Number(process.argv[2] ?? 0));
  console.log(base);
}
