import { tlsFetch } from "./tls";

export interface WebPageResult {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  title?: string;
  content: string;
  truncated: boolean;
  links?: Array<{ text: string; href: string }>;
}

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function extractLinks(html: string, baseUrl: string, limit = 25): Array<{ text: string; href: string }> {
  const out: Array<{ text: string; href: string }> = [];
  const seen = new Set<string>();
  const re = /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null && out.length < limit) {
    const rawHref = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:")) continue;
    let resolved: string;
    try {
      resolved = new URL(rawHref, baseUrl).toString();
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(resolved) || seen.has(resolved)) continue;
    const text = stripTags(m[4]);
    if (!text) continue;
    seen.add(resolved);
    out.push({ text: text.slice(0, 120), href: resolved });
  }
  return out;
}

export function htmlToReadableText(html: string): { title?: string; text: string } {
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : undefined;

  let clean = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");

  clean = clean
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|header|footer|aside|main|blockquote|tr|pre)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl, inner) => {
      const hashes = "#".repeat(Number(lvl));
      return `\n${hashes} ${stripTags(inner)}\n`;
    })
    .replace(/<[^>]+>/g, " ");

  const lines = decodeEntities(clean)
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter((l, idx, arr) => l.length > 0 || (idx > 0 && arr[idx - 1].length > 0));

  return { title: title || undefined, text: lines.join("\n").trim() };
}

export async function fetchWebPage(
  rawUrl: string,
  opts: { maxChars?: number; includeLinks?: boolean; signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<WebPageResult> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`URL tidak valid: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Hanya mendukung protokol http/https (diterima: ${parsed.protocol})`);
  }

  const maxChars = Math.max(500, Math.min(50_000, opts.maxChars ?? 12_000));
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onParentAbort = () => ctrl.abort();
  opts.signal?.addEventListener("abort", onParentAbort, { once: true });

  try {
    const res = await tlsFetch(parsed.toString(), {
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.8",
      },
      redirect: "follow",
      signal: ctrl.signal,
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }

    const contentType = res.headers.get("content-type") ?? "text/plain";
    const rawBody = await res.text();
    const finalUrl = res.url || parsed.toString();

    let title: string | undefined;
    let bodyText: string;
    let links: Array<{ text: string; href: string }> | undefined;

    if (contentType.includes("text/html") || /<html[\s>]/i.test(rawBody.slice(0, 500))) {
      const parsedHtml = htmlToReadableText(rawBody);
      title = parsedHtml.title;
      bodyText = parsedHtml.text;
      if (opts.includeLinks) {
        links = extractLinks(rawBody, finalUrl);
      }
    } else if (contentType.includes("application/json")) {
      try {
        bodyText = JSON.stringify(JSON.parse(rawBody), null, 2);
      } catch {
        bodyText = rawBody;
      }
    } else {
      bodyText = rawBody.trim();
    }

    const truncated = bodyText.length > maxChars;
    const content = truncated ? bodyText.slice(0, maxChars) : bodyText;

    return {
      url: parsed.toString(),
      finalUrl,
      status: res.status,
      contentType,
      title,
      content,
      truncated,
      links,
    };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onParentAbort);
  }
}

function unwrapDdgUrl(href: string): string {
  try {
    const full = href.startsWith("//") ? `https:${href}` : href;
    const u = new URL(full, "https://duckduckgo.com");
    const uddg = u.searchParams.get("uddg");
    return uddg ? decodeURIComponent(uddg) : u.toString();
  } catch {
    return href;
  }
}

export function parseDuckDuckGoHtml(html: string, limit = 8): SearchHit[] {
  const hits: SearchHit[] = [];
  const blocks = html.split(/<div\b[^>]*class="[^"]*results_links[^"]*"[^>]*>/i).slice(1);

  for (const block of blocks) {
    if (hits.length >= limit) break;
    const linkMatch = block.match(
      /<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i
    );
    if (!linkMatch) continue;
    const url = unwrapDdgUrl(decodeEntities(linkMatch[1]));
    const title = stripTags(linkMatch[2]);
    const snipMatch = block.match(
      /<(?:a|div)\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i
    );
    const snippet = snipMatch ? stripTags(snipMatch[1]) : "";
    if (title && url) {
      hits.push({ title, url, snippet });
    }
  }
  return hits;
}

function unwrapBingUrl(href: string): string {
  try {
    const u = new URL(href, "https://www.bing.com");
    if (u.hostname.endsWith("bing.com") && u.pathname.startsWith("/ck/a")) {
      const encoded = u.searchParams.get("u");
      if (encoded && encoded.startsWith("a1")) {
        const b64 = encoded.slice(2).replace(/-/g, "+").replace(/_/g, "/");
        const decoded = Buffer.from(b64, "base64").toString("utf8");
        if (/^https?:\/\//i.test(decoded)) return decoded;
      }
    }
    return u.toString();
  } catch {
    return href;
  }
}

export function parseBingHtml(html: string, limit = 8): SearchHit[] {
  const hits: SearchHit[] = [];
  const blocks = html.split(/<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>/i).slice(1);

  for (const block of blocks) {
    if (hits.length >= limit) break;
    const h2Match = block.match(/<h2\b[^>]*>[\s\S]*?<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!h2Match) continue;
    const url = unwrapBingUrl(decodeEntities(h2Match[1]));
    const title = stripTags(h2Match[2]);
    const snipMatch = block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = snipMatch ? stripTags(snipMatch[1]) : "";
    if (title && /^https?:\/\//i.test(url)) {
      hits.push({ title, url, snippet });
    }
  }
  return hits;
}

export async function searchWeb(
  query: string,
  opts: { limit?: number; signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<SearchHit[]> {
  const q = query.trim();
  if (!q) throw new Error("Query pencarian tidak boleh kosong");
  const limit = Math.max(1, Math.min(20, opts.limit ?? 8));
  const timeoutMs = opts.timeoutMs ?? 15_000;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onParentAbort = () => ctrl.abort();
  opts.signal?.addEventListener("abort", onParentAbort, { once: true });

  const engines: Array<{ url: string; parse: (html: string, lim: number) => SearchHit[] }> = [
    {
      url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
      parse: parseDuckDuckGoHtml,
    },
    {
      url: `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en`,
      parse: parseBingHtml,
    },
  ];

  const errors: string[] = [];
  try {
    for (const eng of engines) {
      try {
        const res = await tlsFetch(eng.url, {
          headers: {
            "User-Agent": DEFAULT_UA,
            Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
          },
          signal: ctrl.signal,
        });
        if (!res.ok) {
          errors.push(`HTTP ${res.status} (${new URL(eng.url).hostname})`);
          continue;
        }
        const html = await res.text();
        const hits = eng.parse(html, limit);
        if (hits.length > 0) return hits;
      } catch (e: any) {
        if (ctrl.signal.aborted && opts.signal?.aborted) throw e;
        errors.push(e?.message || String(e));
      }
    }
    if (errors.length > 0) {
      throw new Error(errors[errors.length - 1]);
    }
    return [];
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onParentAbort);
  }
}

export function formatWebPage(res: WebPageResult): string {
  const lines: string[] = [];
  if (res.title) lines.push(`# ${res.title}`);
  lines.push(`URL: ${res.finalUrl}`);
  lines.push("");
  lines.push(res.content || "(halaman kosong)");
  if (res.truncated) {
    lines.push("");
    lines.push("… [konten dipotong karena melebihi batas maxChars]");
  }
  if (res.links && res.links.length > 0) {
    lines.push("");
    lines.push("## Tautan di Halaman");
    for (const l of res.links) {
      lines.push(`- ${l.text}: ${l.href}`);
    }
  }
  return lines.join("\n");
}

export function formatSearchHits(query: string, hits: SearchHit[]): string {
  if (hits.length === 0) {
    return `Tidak ada hasil pencarian untuk: "${query}"`;
  }
  const lines = [`# Hasil Pencarian: ${query}`, ""];
  hits.forEach((h, i) => {
    lines.push(`${i + 1}. **${h.title}**`);
    lines.push(`   ${h.url}`);
    if (h.snippet) lines.push(`   ${h.snippet}`);
    lines.push("");
  });
  return lines.join("\n").trim();
}
