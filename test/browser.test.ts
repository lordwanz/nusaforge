import { afterAll, describe, expect, test } from "bun:test";
import {
  fetchWebPage,
  formatSearchHits,
  htmlToReadableText,
  parseBingHtml,
  parseDuckDuckGoHtml,
} from "../src/browser";
import { ToolRegistry } from "../src/tools";

const server = Bun.serve({
  port: 0,
  fetch(req) {
    const pathname = new URL(req.url).pathname;
    if (pathname === "/page") {
      return new Response(
        `<!doctype html>
        <html>
          <head><title>Halo &amp; Dunia</title><style>body{color:red}</style></head>
          <body>
            <script>console.log("ignore me")</script>
            <h1>Judul Utama</h1>
            <p>Ini adalah paragraf &quot;uji&quot;.</p>
            <ul><li>Item satu</li><li>Item dua</li></ul>
            <a href="/next">Halaman Berikut</a>
          </body>
        </html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } }
      );
    }
    if (pathname === "/data.json") {
      return Response.json({ ok: true, count: 42 });
    }
    return new Response("Not Found", { status: 404, statusText: "Not Found" });
  },
});

afterAll(() => server.stop(true));

describe("browser", () => {
  test("htmlToReadableText strips scripts/styles and extracts title & headings", () => {
    const res = htmlToReadableText(
      `<html><head><title>Docs &amp; Guide</title></head><body><script>bad()</script><h2>Intro</h2><p>Hello world</p></body></html>`
    );
    expect(res.title).toBe("Docs & Guide");
    expect(res.text).toContain("## Intro");
    expect(res.text).toContain("Hello world");
    expect(res.text).not.toContain("bad()");
  });

  test("parseDuckDuckGoHtml extracts real target URLs and snippets", () => {
    const sample = `
      <div class="result results_links results_links_deep web-result">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fbun.sh%2Fdocs">Bun Docs</a>
        <a class="result__snippet">Fast JavaScript runtime &amp; bundler.</a>
      </div>
    `;
    const hits = parseDuckDuckGoHtml(sample, 5);
    expect(hits).toEqual([
      {
        title: "Bun Docs",
        url: "https://bun.sh/docs",
        snippet: "Fast JavaScript runtime & bundler.",
      },
    ]);
    expect(formatSearchHits("bun", hits)).toContain("https://bun.sh/docs");
  });

  test("parseBingHtml extracts direct and ck/a base64-encoded URLs", () => {
    const encoded = "a1" + Buffer.from("https://rumahaicloud.com/docs", "utf8").toString("base64");
    const sample = `
      <li class="b_algo">
        <h2><a href="https://www.bing.com/ck/a?u=${encodeURIComponent(encoded)}">RumahAI Cloud</a></h2>
        <div class="b_caption"><p>Platform AI cloud Indonesia.</p></div>
      </li>
    `;
    const hits = parseBingHtml(sample, 5);
    expect(hits).toEqual([
      {
        title: "RumahAI Cloud",
        url: "https://rumahaicloud.com/docs",
        snippet: "Platform AI cloud Indonesia.",
      },
    ]);
  });

  test("fetchWebPage reads HTML and JSON from local server and rejects non-http URLs", async () => {
    const base = `http://localhost:${server.port}`;
    const page = await fetchWebPage(`${base}/page`, { includeLinks: true });
    expect(page.title).toBe("Halo & Dunia");
    expect(page.content).toContain("# Judul Utama");
    expect(page.content).toContain('Ini adalah paragraf "uji".');
    expect(page.content).not.toContain("ignore me");
    expect(page.links).toEqual([{ text: "Halaman Berikut", href: `${base}/next` }]);

    const jsonPage = await fetchWebPage(`${base}/data.json`);
    expect(jsonPage.content).toContain('"count": 42');

    await expect(fetchWebPage("file:///etc/passwd")).rejects.toThrow("http/https");
  });

  test("ToolRegistry exposes and executes web_fetch", async () => {
    const tools = new ToolRegistry({ cwd: process.cwd(), allowShell: false });
    const names = tools.schemas().map((d: any) => d.function.name);
    expect(names).toContain("web_search");
    expect(names).toContain("web_fetch");

    const out = await tools.execute(
      "web_fetch",
      JSON.stringify({ url: `http://localhost:${server.port}/page`, includeLinks: true })
    );
    expect(out).toContain("# Halo & Dunia");
    expect(out).toContain("Item satu");
    expect(out).toContain("Halaman Berikut");
  });
});
