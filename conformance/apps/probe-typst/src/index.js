// The conformance probe for rendering (typst/1, app contract § Rendering).
// Never installed at start: each typst case installs it under an id of its
// own, since a runtime that doesn't claim typst/1 refuses it. It renders
// what a case asks and reports the PDF it got, or the render's error as
// text (422). Uses only the app contract.
import { LegibleApp } from "legible:app";
import MONO from "./mono-font.js";

const TODAY = "2026-12-01";

async function sha256hex(bytes) {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The fonts a PDF names (`/BaseFont/ABCDEF+Name`), without the subset tag.
function fontsOf(pdf) {
  let text = "";
  for (let i = 0; i < pdf.length; i += 8192) text += String.fromCharCode(...pdf.subarray(i, i + 8192));
  return [...new Set([...text.matchAll(/\/BaseFont\s*\/[A-Z]{6}\+([A-Za-z0-9-]+)/g)].map((m) => m[1].replace(/-Identity-H$/, "")))].sort();
}

async function report(pdf) {
  const head = String.fromCharCode(...pdf.subarray(0, 5));
  return { pdf: head === "%PDF-", bytes: pdf.length, sha256: await sha256hex(pdf), fonts: fontsOf(pdf).join(" ") };
}

// The render's PDF as JSON, or its error as text, 422.
async function answer(render) {
  try {
    return Response.json(await report(await render()));
  } catch (e) {
    return new Response(String(e?.message ?? e), { status: 422 });
  }
}

export class App extends LegibleApp {
  async fetch(request) {
    const url = new URL(request.url);
    const q = (k) => url.searchParams.get(k);
    const T = this.env.TYPST;
    switch (url.pathname) {
      case "/ping":
        return new Response("pong");

      // ?main=/letter.typ: one of the app's own documents.
      case "/render":
        return answer(() => T.render({ main: q("main"), today: TODAY }));

      // A main from the call's files, which reads the app's template and
      // the call's data.
      case "/call":
        return answer(() => T.render({
          main: "/call/main.typ", today: TODAY,
          files: {
            "main.typ": '#import "/template.typ": letter\n#show: letter\n#let d = json("/call/data.json")\nTo #d.name, from a main the call gave.\n',
            "data.json": new TextEncoder().encode(JSON.stringify({ name: "Sam Example" })),
          },
        }));

      // callfont.typ asks for Atkinson Hyperlegible Mono, which only this
      // call's files have: a call's file is no font, so the PDF can't use it.
      case "/callfont": {
        const font = Uint8Array.from(atob(MONO), (c) => c.charCodeAt(0));
        return answer(() => T.render({ main: "/callfont.typ", today: TODAY, files: { "fonts/AtkinsonHyperlegibleMono-Regular.ttf": font } }));
      }

      // The same call twice: are the PDFs the same bytes?
      case "/twice": {
        const call = { main: q("main"), today: TODAY, inputs: { name: "Sam Example" } };
        try {
          const [a, b] = [await T.render(call), await T.render(call)];
          return Response.json({ same: (await sha256hex(a)) === (await sha256hex(b)), sha256: await sha256hex(a) });
        } catch (e) {
          return new Response(String(e?.message ?? e), { status: 422 });
        }
      }

      // today.typ fails on purpose, saying the day and the name it was
      // given. ?today= and ?name= give them; ?omit=today leaves today out;
      // ?bad=input gives an input that isn't a string.
      case "/today": {
        const call = { main: "/today.typ", today: q("today") ?? TODAY, inputs: { name: q("name") ?? "Sam Example" } };
        if (q("omit") === "today") delete call.today;
        if (q("bad") === "input") call.inputs.name = 3;
        return answer(() => T.render(call));
      }

      // ?n= renders of loop.typ at once (times ?times=, 1 if absent), each
      // until the CPU limit stops it; answers once they all have.
      case "/hold": {
        const n = Math.max(1, Number(q("n")) || 1) * Math.max(1, Number(q("times")) || 1);
        const results = await Promise.allSettled(Array.from({ length: n }, () => T.render({ main: "/loop.typ", today: TODAY })));
        return Response.json({ stopped: results.filter((r) => r.status === "rejected").length });
      }

      // ?renders=&cpuMs=, the profile's: enough renders of loop.typ to keep
      // every slot busy for over 30 seconds, then one more, asked for in
      // the same turn, so it is last in this app's line. That one can't
      // start within 30 seconds; it answers as soon as it is refused. (The
      // renders of loop.typ still waiting then are refused with it; those
      // running end at the CPU limit.)
      case "/busy": {
        const renders = Number(q("renders")), cpuMs = Number(q("cpuMs"));
        if (!(renders >= 1) || !(cpuMs >= 1)) return new Response("renders and cpuMs?", { status: 400 });
        const n = renders * Math.ceil(32_000 / cpuMs);
        for (let i = 0; i < n; i++) T.render({ main: "/loop.typ", today: TODAY }).catch(() => {});
        return answer(() => T.render({ main: "/letter.typ", today: TODAY }));
      }

      // A call over 16 MiB: one file of 17 MiB.
      case "/big":
        return answer(() => T.render({ main: "/letter.typ", today: TODAY, files: { "big.txt": new Uint8Array(17 << 20).fill(120) } }));

      // Anything else reached the app, not a file: a Typst file's path
      // among them, which is never served.
      default:
        return Response.json({ reached: url.pathname });
    }
  }
}
