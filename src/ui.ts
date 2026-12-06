import chalk from "chalk";
import { homedir } from "node:os";
import { Agent, guessContextLimit, UsageStats } from "./agent";
import { Config } from "./config";
import { msg, PALETTE, theme } from "./theme";
import pkg from "../package.json";

/** Layar dipakai spinner untuk tahu tidak boleh menganimasikan diri (declaration hoisting aman) */
let screen: StickyScreen | null = null;

/** Daftarkan layar tetap: spinner ikut tahu harus diam */
export function useScreen(s: StickyScreen): void {
  screen = s;
}

export const VERSION = pkg.version;

const LOGO_LINES = [
  "  ███╗   ██╗██╗   ██╗███████╗ █████╗     ███████╗ ██████╗ ██████╗  ██████╗ ███████╗",
  "  ████╗  ██║██║   ██║██╔════╝██╔══██╗    ██╔════╝██╔═══██╗██╔══██╗██╔════╝ ██╔════╝",
  "  ██╔██╗ ██║██║   ██║███████╗███████║    █████╗  ██║   ██║██████╔╝██║  ███╗█████╗  ",
  "  ██║╚██╗██║██║   ██║╚════██║██╔══██║    ██╔══╝  ██║   ██║██╔══██╗██║   ██║██╔══╝  ",
  "  ██║ ╚████║╚██████╔╝███████║██║  ██║    ██║     ╚██████╔╝██║  ██║╚██████╔╝███████╗",
  "  ╚═╝  ╚═══╝ ╚═════╝ ╚══════╝╚═╝  ╚═╝    ╚═╝      ╚═════╝ ╚═╝  ╚═╝ ╚═════╝ ╚══════╝",
];

export function termWidth(): number {
  return Math.max(20, process.stdout.columns ?? 100);
}

export function renderLogo(): string {
  if (termWidth() < 86) {
    return (
      `  ${theme.brand("⚒ NUSA")} ${theme.subtitle("FORGE")}` +
      ` ${theme.muted(`v${VERSION}`)}`
    );
  }
  return LOGO_LINES.map((line, i) =>
    chalk.bold.hex(PALETTE.flame[i % PALETTE.flame.length])(line)
  ).join("\n");
}

/** Bersihkan layar dan scrollback supaya sesi agent mulai dari layar kosong */
export function clearScreen(): void {
  if (process.stdout.isTTY) {
    process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
  }
}

function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

function charDisplayWidth(cp: number): number {
  if (
    cp === 0x200d ||
    cp === 0xfe0e ||
    cp === 0xfe0f ||
    (cp >= 0x0300 && cp <= 0x036f)
  ) {
    return 0;
  }
  if (
    cp >= 0x1f000 ||
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6)
  ) {
    return 2;
  }
  return 1;
}

/** Hitung lebar visual terminal (menangani ANSI & karakter lebar/emoji) */
export function displayWidth(s: string): number {
  const plain = stripAnsi(s);
  let w = 0;
  for (const ch of plain) {
    w += charDisplayWidth(ch.codePointAt(0) ?? 0);
  }
  return w;
}

/** Potong string dengan aman tanpa merusak ANSI escape sequence */
function truncateVisible(s: string, maxCols: number): string {
  if (displayWidth(s) <= maxCols) return s;
  if (maxCols <= 1) return "…";

  const ansiRe = /\x1b\[[0-9;]*m/g;
  let out = "";
  let vis = 0;
  let idx = 0;
  let hadAnsi = false;

  while (idx < s.length) {
    ansiRe.lastIndex = idx;
    const m = ansiRe.exec(s);
    if (m && m.index === idx) {
      out += m[0];
      hadAnsi = true;
      idx += m[0].length;
      continue;
    }

    const cp = s.codePointAt(idx) ?? 0;
    const ch = String.fromCodePoint(cp);
    const w = charDisplayWidth(cp);
    if (vis + w > maxCols - 1) break;
    out += ch;
    vis += w;
    idx += ch.length;
  }

  return out + "…" + (hadAnsi ? "\x1b[0m" : "");
}

/** Box drawing helpers (mendukung mode fullWidth mengikuti lebar terminal) */
export function box(
  lines: string[],
  opts: {
    title?: string;
    width?: number;
    fullWidth?: boolean;
    color?: (s: string) => string;
  } = {}
): string {
  const title = opts.title ?? "";
  const color = opts.color ?? ((s: string) => s);
  const titleLen = displayWidth(title);

  const naturalMax = Math.max(
    title ? titleLen + 3 : 0,
    ...lines.map((l) => displayWidth(l))
  );
  const targetWidth = opts.fullWidth
    ? Math.max(20, termWidth() - 4)
    : opts.width ?? naturalMax + 2;

  const width = Math.max(targetWidth, title ? titleLen + 2 : 0);

  const top = title
    ? `${color("╭─")} ${title} ${color(`${"─".repeat(Math.max(0, width - titleLen - 1))}╮`)}`
    : color(`╭${"─".repeat(width + 2)}╮`);
  const bot = color(`╰${"─".repeat(width + 2)}╯`);

  const body = lines.map((l) => {
    const fitted = displayWidth(l) > width ? truncateVisible(l, width) : l;
    const visible = displayWidth(fitted);
    const pad = " ".repeat(Math.max(0, width - visible));
    return `${color("│")} ${fitted}${pad} ${color("│")}`;
  });

  return [top, ...body, bot].join("\n");
}

/** Kotak panel standar dengan judul dan warna border tema */
export function panel(
  title: string,
  lines: string[],
  opts: {
    width?: number;
    fullWidth?: boolean;
    color?: (s: string) => string;
  } = {}
): string {
  return box(lines, {
    title: theme.title(`◆ ${title}`),
    fullWidth: opts.fullWidth ?? true,
    width: opts.width,
    color: opts.color ?? theme.border,
  });
}

export function hr(label = "", color = theme.border): string {
  const total = termWidth();
  if (!label) return color("─".repeat(total));
  const labelW = displayWidth(label);
  const rest = Math.max(2, total - labelW - 4);
  return `${color("──")} ${label} ${color("─".repeat(rest))}`;
}

export function progressBar(percent: number, barWidth = 18): string {
  const p = Math.max(0, Math.min(100, percent));
  const filled = Math.round((p / 100) * barWidth);
  const empty = Math.max(0, barWidth - filled);
  const barColor = p >= 85 ? theme.err : p >= 60 ? theme.accent : theme.ok;
  return barColor("█".repeat(filled)) + theme.muted("░".repeat(empty));
}

export function fmtNum(n: number): string {
  return n.toLocaleString("en-US");
}

export function fmtCompactNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function pill(text: string, bg: "red" | "amber"): string {
  const color = bg === "red" ? PALETTE.pillRed : PALETTE.pillAmber;
  return chalk.bgHex(color).white.bold(` ${text} `);
}

export function printBanner(cfg: Config, agent?: Agent): void {
  console.log();
  console.log(renderLogo());
  console.log();
  console.log(
    `  ${pill("NUSA FORGE", "red")} ${pill("CODING AGENT", "amber")} ${theme.muted(`v${VERSION}`)}  ` +
      theme.tagline("forge your code & AI agent, Nusantara style")
  );
  console.log();

  const info = [
    `${theme.subtitle(cfg.model)} ${theme.muted("-")} ${theme.muted(cfg.baseUrl)}`,
    theme.text(process.cwd().replace(homedir(), "~")),
  ];
  console.log(panel("Session & Workspace", info));
  console.log();
}

export function detectProvider(baseUrl: string): string {
  if (baseUrl.includes("openai.com")) return "OpenAI";
  if (baseUrl.includes("openrouter.ai")) return "OpenRouter";
  if (baseUrl.includes("groq.com")) return "Groq";
  if (baseUrl.includes("deepseek.com")) return "DeepSeek";
  if (baseUrl.includes("anthropic.com")) return "Anthropic";
  if (baseUrl.includes("localhost:11434")) return "Ollama";
  if (baseUrl.includes("generativelanguage.googleapis.com")) return "Google";
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return "custom";
  }
}

/** Satu baris status di atas input: model, context, token, limit, shell */
export function makeStatusBar(agent: Agent): string {
  const ctx = agent.getContextStatus();
  const usage = agent.getSessionUsage();
  const rl = agent.getRateLimit();
  const tools = agent.getToolStats();

  const head = truncateVisible(`${theme.diamondEmber} ${theme.value(agent.getModel())}`, termWidth() - 1);
  const segs = [
    theme.accent(agent.getModelLevel().toUpperCase()),
    `${progressBar(ctx.percentUsed, 12)} ${theme.text(`${ctx.percentUsed.toFixed(0)}%`)}`,
    `${theme.muted("ctx")} ${theme.value(fmtCompactNum(ctx.usedTokens))}${theme.muted(
      `/${fmtCompactNum(ctx.limitTokens)}`
    )}`,
  ];
  if (usage.hasTokenData) {
    segs.push(theme.gold(`${fmtCompactNum(usage.totalTokens)} tok`));
  }
  if (tools.totalCalls > 0) {
    segs.push(`${theme.muted("tools")} ${theme.text(tools.totalCalls)}`);
  }
  if (rl?.remainingRequests !== undefined) {
    segs.push(theme.ok(`${rl.remainingRequests} req left`));
  }
  const mcpCount = agent.mcpStatuses().filter((s) => s.status === "connected").length;
  if (mcpCount > 0) {
    segs.push(theme.value(`mcp ${mcpCount}`));
  }
  segs.push(agent.allowShell() ? theme.ok("shell ●") : theme.muted("shell ○"));

  const sep = ` ${theme.muted("│")} `;
  const render = (n: number) => head + (n > 0 ? sep + segs.slice(0, n).join(sep) : "");

  // buang segmen paling kanan dulu sampai muat satu baris
  let n = segs.length;
  while (n > 0 && displayWidth(render(n)) > termWidth() - 1) n--;
  return render(n);
}

/** Gabungkan argumen console.log jadi satu baris (mirip util.format) */
export function format(args: unknown[]): string {
  return args
    .map((a) => (typeof a === "string" ? a : a instanceof Error ? a.message : JSON.stringify(a)))
    .join(" ");
}

/** Baris petunjuk di dalam kotak input */
export function inputHint(agent: Agent): string {
  return ["ketik / untuk menu", "enter kirim", "/mcp", "/skills", "/level " + agent.getModelLevel()].join(" · ");
}

export interface SlashCommandItem {
  cmd: string;
  args?: string;
  desc: string;
  hasArgs?: boolean;
}

/** Render pop-up daftar slash command di atas kotak input */
export function renderSlashPopup(
  items: SlashCommandItem[],
  selectedIdx: number,
  maxVisible = 8
): string[] {
  if (items.length === 0) return [];
  const innerW = Math.max(20, termWidth() - 4);
  const count = Math.min(items.length, Math.max(1, maxVisible));
  const clamped = Math.max(0, Math.min(selectedIdx, items.length - 1));

  let start = 0;
  if (items.length > count) {
    start = Math.max(0, Math.min(clamped - Math.floor(count / 2), items.length - count));
  }
  const visible = items.slice(start, start + count);

  const counter = `${clamped + 1}/${items.length}`;
  const rawTitle = `◆ Slash (${counter}) · ↑↓ pilih · Tab isi · Enter jalan · Esc tutup`;
  const titleText = displayWidth(rawTitle) > innerW - 4
    ? `◆ Slash (${counter})`
    : rawTitle;
  const titleStyled = theme.title(titleText);
  const titleLen = displayWidth(titleStyled);
  const topDashes = Math.max(1, innerW - titleLen - 3);
  const top = `${theme.border("╭─")} ${titleStyled} ${theme.border("─".repeat(topDashes) + "╮")}`;
  const bot = theme.border(`╰${"─".repeat(innerW)}╯`);

  const contentW = Math.max(10, innerW - 2);
  const cmdColW = Math.min(
    26,
    Math.max(12, ...visible.map((it) => displayWidth(it.args ? `${it.cmd} ${it.args}` : it.cmd) + 2))
  );

  const body = visible.map((item, i) => {
    const idx = start + i;
    const isSel = idx === clamped;
    const label = item.args ? `${item.cmd} ${item.args}` : item.cmd;
    const labelPad = label.padEnd(cmdColW);
    const descMax = Math.max(4, contentW - 2 - cmdColW - 1);
    const descFit = displayWidth(item.desc) > descMax ? truncateVisible(item.desc, descMax) : item.desc;

    const line = isSel
      ? `${theme.brand("▸")} ${chalk.bgHex("#3a1f16").hex(PALETTE.gold).bold(labelPad)} ${theme.text(descFit)}`
      : `  ${theme.cmd(labelPad)} ${theme.muted(descFit)}`;

    const fitted = displayWidth(line) > contentW ? truncateVisible(line, contentW) : line;
    const pad = " ".repeat(Math.max(0, contentW - displayWidth(fitted)));
    return `${theme.border("│")} ${fitted}${pad} ${theme.border("│")}`;
  });

  return [top, ...body, bot];
}

export function formatMarkdown(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  const barLen = Math.max(12, termWidth() - 6);
  let inCode = false;

  for (const raw of lines) {
    const fence = raw.match(/^```(.*)$/);
    if (fence) {
      if (!inCode) {
        inCode = true;
        const lang = fence[1].trim();
        const label = lang ? ` ${theme.subtitle(lang)} ` : "";
        const dashes = Math.max(4, barLen - displayWidth(label));
        out.push(`${theme.muted("  ┌──")}${label}${theme.muted("─".repeat(dashes))}`);
      } else {
        inCode = false;
        out.push(theme.muted(`  └${"─".repeat(barLen + 2)}`));
      }
      continue;
    }

    if (inCode) {
      out.push(`${theme.muted("  │")} ${theme.value(raw)}`);
      continue;
    }

    const h = raw.match(/^(#{1,3})\s+(.+)$/);
    if (h) {
      const level = h[1].length;
      const title = formatInline(h[2]);
      if (level === 1) out.push(theme.title(title));
      else if (level === 2) out.push(theme.subtitle(title));
      else out.push(theme.cmd(title));
      continue;
    }

    const bullet = raw.match(/^(\s*)[-*]\s+(.+)$/);
    if (bullet) {
      out.push(`${bullet[1]}${theme.bullet} ${formatInline(bullet[2])}`);
      continue;
    }

    const quote = raw.match(/^>\s?(.*)$/);
    if (quote) {
      out.push(`${theme.muted("  ┃")} ${theme.italicMuted(formatInline(quote[1]))}`);
      continue;
    }

    out.push(formatInline(raw));
  }

  return out.join("\n");
}

function formatInline(s: string): string {
  return s
    .replace(/`([^`]+)`/g, (_m, code) => theme.code(` ${code} `))
    .replace(/\*\*([^*]+)\*\*/g, (_m, bold) => theme.strong(bold));
}

export function formatUsageLine(agent: Agent): string {
  const last = agent.getLastUsage();
  const session = agent.getSessionUsage();
  const ctx = agent.getContextStatus();
  const rl = agent.getRateLimit();
  const budget = agent.getTokenBudget();
  const tools = agent.getToolStats();
  const dur = fmtDuration(last.durationMs);

  const pieces: string[] = [];

  if (last.hasTokenData) {
    pieces.push(
      `${theme.gold("⚡")} ` +
        `${theme.value(fmtNum(last.promptTokens))} ${theme.muted("in")} · ` +
        `${theme.ok(fmtNum(last.completionTokens))} ${theme.muted("out")} · ` +
        `${theme.strong(fmtNum(last.totalTokens))} ${theme.muted("tok")} · ` +
        `${theme.muted(dur)}`
    );
  } else {
    pieces.push(theme.muted(`⚡ ${last.requests} req · ${dur}`));
  }

  const ctxLeftPct = Math.max(0, 100 - ctx.percentUsed).toFixed(0);
  pieces.push(
    `${theme.muted("sisa ctx:")} ${theme.value(fmtCompactNum(ctx.remainingTokens))} ${theme.muted(`(${ctxLeftPct}%)`)}`
  );

  if (budget !== undefined && session.hasTokenData) {
    const left = Math.max(0, budget - session.totalTokens);
    pieces.push(`${theme.muted("sisa budget:")} ${theme.gold(fmtCompactNum(left))}`);
  }

  if (rl?.remainingRequests !== undefined || rl?.remainingTokens !== undefined) {
    const rlParts: string[] = [];
    if (rl.remainingRequests !== undefined) {
      rlParts.push(`${fmtNum(rl.remainingRequests)} req`);
    }
    if (rl.remainingTokens !== undefined) {
      rlParts.push(`${fmtCompactNum(rl.remainingTokens)} tok`);
    }
    pieces.push(`${theme.muted("sisa limit:")} ${theme.ok(rlParts.join(" / "))}`);
  }

  if (tools.totalCalls > 0) {
    pieces.push(`${theme.muted("tools:")} ${theme.text(tools.totalCalls)}`);
  }

  return "  " + pieces.join(`  ${theme.muted("│")}  `);
}

export function printResponse(agent: Agent, out: string): void {
  console.log();
  console.log(hr(`${theme.title("◆ Response")} ${theme.muted(`· ${agent.getModel()}`)}`));
  console.log();
  console.log(formatMarkdown(out));
  console.log();
  console.log(hr());
  console.log(formatUsageLine(agent));
  console.log();
}

export function printHelp(): void {
  console.log();
  const lines: Array<[string, string]> = [
    ["/help, /?", "tampilkan daftar slash commands"],
    ["/status", "info provider, model, workspace & session"],
    ["/limits", "cek sisa context, rate limit API, budget & tool stats"],
    ["/limit <jenis> <n>", "atur limit: context <tok>, tokens <budget>, iter <n>"],
    ["/usage [reset]", "detail pemakaian token & kecepatan"],
    ["/compact [n]", "ringkas history lama (simpan n turn terakhir)"],
    ["/model [name|low|high]", "tampilkan atau ganti model aktif dan level"],
    ["/level [low|high]", "level model: low = jawab tanpa tool, high = agent penuh"],
    ["/mcp [subcmd]", "kelola server MCP (list, add, remove, enable, disable, reload)"],
    ["/skills", "daftar skill di skills/<nama>/SKILL.md"],
    ["/skill <nama>", "muat skill ke system prompt · /skill add <nama> buat baru"],
    ["/system [text]", "tampilkan atau ganti system prompt"],
    ["/shell [on|off]", "cek atau toggle shell tool saat chat"],
    ["/tools", "daftar tool coding aktif beserta deskripsi"],
    ["/agents", "daftar definisi subagent & subagent sesi ini"],
    ["/history", "ringkasan pesan di context saat ini"],
    ["/clear", "bersihkan history percakapan"],
    ["/save [file]", "simpan transcript (.json atau .md)"],
    ["/setup", "jalankan ulang wizard konfigurasi"],
    ["/update [--check]", "cek & pasang versi terbaru dari npm"],
    ["/exit, /quit, /q", "keluar dari Nusa Forge"],
  ];
  const body = lines.map(
    ([cmd, desc]) => `${theme.cmd(cmd.padEnd(24))}${theme.muted(desc)}`
  );
  console.log(panel("Slash Commands", body));
  console.log();
}

export function printStatus(agent: Agent, cfg: Config): void {
  console.log();
  const usage = agent.getSessionUsage();
  const ctx = agent.getContextStatus();
  const tools = agent.getToolStats();
  const tokenText = usage.hasTokenData
    ? `${theme.gold(fmtNum(usage.totalTokens))} ${theme.muted(
        `(${fmtNum(usage.promptTokens)} in / ${fmtNum(usage.completionTokens)} out)`
      )}`
    : theme.muted(usage.requests > 0 ? `${usage.requests} req (n/a)` : "belum ada");

  const body = [
    msg.kv("provider", `${theme.cmd(detectProvider(cfg.baseUrl))} ${theme.muted("·")} ${theme.muted(cfg.baseUrl)}`),
    msg.kv("model", `${theme.subtitle(agent.getModel())} ${theme.accent(agent.getModelLevel().toUpperCase())}`),
    msg.kv("workspace", theme.text(process.cwd())),
    msg.kv("messages", `${theme.value(agent.messageCount())} ${theme.muted(`(max iter: ${agent.getMaxIterations()})`)}`),
    msg.kv("context", `${progressBar(ctx.percentUsed, 14)} ${theme.text(`${ctx.percentUsed.toFixed(1)}%`)} ${theme.muted(`· sisa ${fmtNum(ctx.remainingTokens)} / ${fmtNum(ctx.limitTokens)} tok`)}`),
    msg.kv("session tok", tokenText),
    msg.kv("coding tools", `${theme.text(`${tools.totalCalls} calls`)} ${theme.muted(`(read ${tools.filesRead}, edit ${tools.filesEdited}, write ${tools.filesWritten}, search ${tools.searches}, shell ${tools.commandsRun})`)}`),
    msg.kv("shell", msg.statusDot(agent.allowShell())),
    msg.kv(
      "mcp",
      (() => {
        const list = agent.mcpStatuses();
        if (list.length === 0) return theme.muted("tidak ada server");
        const ok = list.filter((s) => s.status === "connected").length;
        return `${ok > 0 ? theme.okBold(`● ${ok}/${list.length}`) : theme.muted(`○ 0/${list.length}`)} ${theme.muted(`(${agent.mcpToolCount()} tools)`)}`;
      })()
    ),
  ];
  console.log(panel("Status", body));
  console.log();
}

export function printLimits(agent: Agent, cfg: Config): void {
  console.log();
  const ctx = agent.getContextStatus();
  const rl = agent.getRateLimit();
  const sess = agent.getSessionUsage();
  const budget = agent.getTokenBudget();
  const tools = agent.getToolStats();

  const body: string[] = [
    theme.strong("1. Context Window"),
    `  ${progressBar(ctx.percentUsed, 22)} ${theme.strong(`${ctx.percentUsed.toFixed(1)}%`)}${ctx.estimated ? theme.muted(" (estimasi)") : ""}`,
    `  ${msg.kv("terpakai", `${theme.value(fmtNum(ctx.usedTokens))} tok`, 16)}`,
    `  ${msg.kv("kapasitas", `${theme.text(fmtNum(ctx.limitTokens))} tok`, 16)}`,
    `  ${msg.kv("sisa context", `${theme.okBold(fmtNum(ctx.remainingTokens))} tok`, 16)}`,
    "",
    theme.strong(`2. Sisa Rate Limit API (${detectProvider(cfg.baseUrl)})`),
  ];

  if (!rl) {
    body.push(
      `  ${theme.muted("belum ada data (provider belum kirim header x-ratelimit-* atau belum ada request)")}`
    );
  } else {
    if (rl.remainingRequests !== undefined || rl.limitRequests !== undefined) {
      const lim = rl.limitRequests !== undefined ? ` / ${fmtNum(rl.limitRequests)}` : "";
      const rst = rl.resetRequests ? theme.muted(` (reset ${rl.resetRequests})`) : "";
      body.push(
        `  ${msg.kv(
          "sisa requests",
          `${theme.okBold(rl.remainingRequests !== undefined ? fmtNum(rl.remainingRequests) : "?")}${theme.muted(lim)}${rst}`,
          16
        )}`
      );
    }
    if (rl.remainingTokens !== undefined || rl.limitTokens !== undefined) {
      const lim = rl.limitTokens !== undefined ? ` / ${fmtNum(rl.limitTokens)}` : "";
      const rst = rl.resetTokens ? theme.muted(` (reset ${rl.resetTokens})`) : "";
      body.push(
        `  ${msg.kv(
          "sisa tokens/min",
          `${theme.okBold(rl.remainingTokens !== undefined ? fmtNum(rl.remainingTokens) : "?")}${theme.muted(lim)}${rst}`,
          16
        )}`
      );
    }
  }

  body.push(
    "",
    theme.strong("3. Budget Session & Agent"),
    `  ${msg.kv("level", `${theme.accent(agent.getModelLevel().toUpperCase())} ${theme.muted("(low = tanpa tool)")}`, 16)}`,
    `  ${msg.kv("max iterations", `${theme.value(agent.getMaxIterations())} ${theme.muted("step/turn")}`, 16)}`
  );

  if (budget !== undefined) {
    const used = sess.totalTokens;
    const rem = Math.max(0, budget - used);
    const pct = budget > 0 ? Math.min(100, (used / budget) * 100) : 0;
    body.push(
      `  ${msg.kv("token budget", `${progressBar(pct, 16)} ${theme.text(`${pct.toFixed(1)}%`)}`, 16)}`,
      `  ${msg.kv("sisa budget", `${theme.subtitle(fmtNum(rem))} / ${fmtNum(budget)} tok`, 16)}`
    );
  } else {
    body.push(
      `  ${msg.kv("token budget", theme.muted("unlimited (atur via /limit tokens <jumlah>)"), 16)}`
    );
  }

  body.push(
    "",
    theme.strong("4. Aktivitas Coding & Lainnya"),
    `  ${msg.kv("total requests", `${theme.text(fmtNum(sess.requests))} ${theme.muted(`(${fmtDuration(sess.durationMs)})`)}`, 16)}`,
    `  ${msg.kv("tool calls", `${theme.value(fmtNum(tools.totalCalls))} ${theme.muted(`(read ${tools.filesRead} · edit ${tools.filesEdited} · write ${tools.filesWritten} · search ${tools.searches} · shell ${tools.commandsRun})`)}`, 16)}`
  );

  console.log(panel("Sisa Limit & Kuota", body));
  console.log();
}

export function printUsage(agent: Agent): void {
  console.log();
  const last = agent.getLastUsage();
  const sess = agent.getSessionUsage();

  const fmtBlock = (u: UsageStats): string[] => {
    if (u.requests === 0) return [theme.muted("  belum ada request di sesi ini")];
    const tps =
      u.hasTokenData && u.durationMs > 0
        ? ` ${theme.muted(`(${((u.completionTokens / u.durationMs) * 1000).toFixed(1)} tok/s)`)}`
        : "";
    const rows = [
      `  ${msg.kv("requests", theme.text(fmtNum(u.requests)), 16)}`,
      `  ${msg.kv("duration", theme.text(fmtDuration(u.durationMs)), 16)}`,
      `  ${msg.kv("input tokens", u.hasTokenData ? theme.value(fmtNum(u.promptTokens)) : theme.muted("n/a"), 16)}`,
      `  ${msg.kv("output tokens", u.hasTokenData ? theme.ok(fmtNum(u.completionTokens)) + tps : theme.muted("n/a"), 16)}`,
      `  ${msg.kv("total tokens", u.hasTokenData ? theme.subtitle(fmtNum(u.totalTokens)) : theme.muted("n/a"), 16)}`,
    ];
    if (u.cachedTokens > 0) {
      rows.push(`  ${msg.kv("cached", theme.muted(fmtNum(u.cachedTokens)), 16)}`);
    }
    if (u.reasoningTokens > 0) {
      rows.push(`  ${msg.kv("reasoning", theme.muted(fmtNum(u.reasoningTokens)), 16)}`);
    }
    return rows;
  };

  const body = [
    theme.strong("Last Turn"),
    ...fmtBlock(last),
    "",
    theme.strong("Session Total"),
    ...fmtBlock(sess),
  ];

  console.log(panel("Token Usage", body));
  console.log();
}

export function printTools(agent: Agent): void {
  console.log();
  const list = agent.toolList();
  const padW = Math.min(30, Math.max(14, ...list.map((t) => t.name.length + 2)));
  const body = list.map(
    (t) => `${theme.cmd(t.name.padEnd(padW))}${theme.muted(t.description)}`
  );
  console.log(panel(`Tools (${list.length})`, body));
  console.log();
}

export function printMcp(agent: Agent, globalConfigFile: string): void {
  console.log();
  const servers = agent.mcpStatuses();
  if (servers.length === 0) {
    const emptyBody = [
      theme.muted("Belum ada server MCP terkonfigurasi."),
      "",
      `${theme.muted("Tambah stdio:")} ${theme.cmd("/mcp add <nama> <command> [args...]")}`,
      `${theme.muted("Tambah HTTP:")}  ${theme.cmd("/mcp add <nama> <https://url>")}`,
      `${theme.muted("Config:")}       ${theme.muted(globalConfigFile)} ${theme.muted("atau")} ${theme.muted(".mcp.json")}`,
    ];
    console.log(panel("MCP Servers", emptyBody));
    console.log();
    return;
  }

  const body: string[] = [];
  for (const s of servers) {
    const dot =
      s.status === "connected"
        ? theme.okBold("● connected")
        : s.status === "error"
          ? theme.err("✗ error")
          : theme.muted("○ disabled");
    const toolInfo = s.status === "connected" ? theme.value(` (${s.toolCount} tools)`) : "";
    const srcTag = theme.muted(`[${s.source}]`);
    body.push(`${theme.cmd(s.name.padEnd(18))} ${dot}${toolInfo} ${srcTag}`);
    body.push(`  ${theme.muted(`${s.transport}: ${s.target}`)}`);
    if (s.error) {
      body.push(`  ${theme.err(s.error)}`);
    }
  }
  body.push("");
  body.push(
    theme.muted("Perintah: /mcp add <nama> <cmd|url> · /mcp remove <nama> · /mcp enable|disable <nama> · /mcp reload")
  );
  console.log(panel(`MCP Servers (${servers.length})`, body));
  console.log();
}

export function printHistory(agent: Agent): void {
  console.log();
  const msgs = agent.messagesList();
  const previewMax = Math.max(36, termWidth() - 18);
  const body = msgs.map((m, idx) => {
    const tag =
      m.role === "system"
        ? theme.roleSys("sys ")
        : m.role === "user"
          ? theme.value("user")
          : m.role === "assistant"
            ? theme.gold("asst")
            : theme.ok("tool");
    const raw =
      m.content?.replace(/\s+/g, " ").trim() ||
      (m.tool_calls ? `[tool_calls: ${m.tool_calls.map((c) => c.function?.name).join(", ")}]` : "(kosong)");
    const preview = raw.length > previewMax ? raw.slice(0, previewMax) + "…" : raw;
    return `${theme.muted(String(idx).padStart(2))} ${tag} ${theme.muted("·")} ${preview}`;
  });
  console.log(panel(`History (${msgs.length})`, body.length ? body : [theme.muted("(kosong)")]));
  console.log();
}

/** Layar tetap di atas bar input: output menggulir di region atas, status + input di baris bawah */
export class StickyScreen {
  private active = false;
  private top = 0;
  private rows = 0;
  private lastRows = 0;
  private bottomLen = 0;
  private lastStart = 0;
  /** isi layar disimpan agar bisa digambar ulang utuh setelah terminal di-resize */
  private screen: string[] = [];
  /** baris region berikutnya untuk output; menempel di atas input setelah region penuh */
  private cursorRow = 1;
  /** true bila isi layar masih utuh (belum dipotong terminal) */
  private intact = false;
  /** dipanggil saat ukuran terminal berubah: pemilik layar menghitung ulang kotak dan menggambar */
  onLayout: (() => void) | null = null;
  private timer?: ReturnType<typeof setInterval>;

  get isActive(): boolean {
    return this.active;
  }

  enter(): void {
    if (!process.stdout.isTTY) return;
    this.active = true;
    this.rows = process.stdout.rows ?? 24;
    this.lastRows = this.rows;
    this.top = this.rows - 1;
    this.screen = [];
    this.cursorRow = 1;
    this.lastStart = 0;
    this.bottomLen = 0;
    clearScreen();
    this.intact = true;
    this.applyRegion();
    process.stdout.on("resize", this.onResize);
    this.timer = setInterval(() => {
      if (process.stdout.rows !== this.lastRows) this.onResize();
    }, 500);
  }

  leave(): void {
    if (!this.active) return;
    this.active = false;
    if (this.timer) clearInterval(this.timer);
    process.stdout.off("resize", this.onResize);
    // hapus kotak input yang tersisa sebelum scroll region dipulihkan
    const start = Math.max(1, (process.stdout.rows ?? 24) - Math.max(1, this.bottomLen) + 1);
    process.stdout.write(`\x1b[r\x1b[${start};1H\x1b[J\x1b[?25h\x1b[${start};1H`);
  }

  /** Cetak baris ke region atas; baris berikutnya menempel di atas input setelah region penuh */
  write(text: string): void {
    // tab diperlebar agar hitungan lebar baris sama dengan tampilan terminal
    const lines = text.split("\n").map((l) => l.replace(/\t/g, "    "));
    if (!this.active) {
      process.stdout.write(lines.join("\n") + "\n");
      return;
    }
    const width = termWidth();
    const last = Math.max(1, this.top);
    const startRow = Math.min(Math.max(1, this.cursorRow), last);
    let out = `\x1b[${startRow};1H`;
    // redrawFrame menandai cursorRow > last bila baris terakhir region masih terisi
    if (this.cursorRow > last) out += "\n";
    let used = 0;
    for (const raw of lines) {
      out += `\x1b[K${raw}\r\n`;
      used += Math.max(1, Math.ceil(displayWidth(raw) / width));
    }
    this.cursorRow = Math.min(startRow + used, last);
    process.stdout.write(out);

    for (const raw of lines) {
      this.screen.push(raw);
      for (let k = 1; k < Math.ceil(displayWidth(raw) / width); k++) this.screen.push("");
    }
    // shortcut: isi layar hanya untuk redraw saat resize, 2000 baris terakhir cukup
    if (this.screen.length > 2000) this.screen.splice(0, this.screen.length - 2000);
  }

  /** Render status + input di bawah, kursor ke posisi ketik */
  paint(bottom: string[], cursorLine: number, cursorCol: number): void {
    if (!this.active) {
      process.stdout.write(bottom.join("\n") + "\n");
      return;
    }
    this.rows = process.stdout.rows ?? 24;
    const start = Math.max(1, this.rows - bottom.length + 1);
    if (this.top !== start - 1) this.intact = false;
    this.top = start - 1;

    let out = "";
    if (this.intact && this.lastStart === start) {
      // bersihkan area kotak (sisa baris kotak yang jadi lebih pendek) lalu gambar lagi
      out += `\x1b[${start};1H\x1b[J`;
    } else {
      out += this.redrawFrame(bottom);
    }
    bottom.forEach((line, i) => {
      out += `\x1b[${start + i};1H${line}\x1b[K`;
    });
    out += this.regionSeq();
    const cy = start + Math.min(cursorLine, bottom.length - 1);
    out += `\x1b[${cy};${Math.max(1, cursorCol + 1)}H\x1b[?25h`;
    process.stdout.write(out);
    this.lastRows = this.rows;
    this.bottomLen = bottom.length;
    this.lastStart = start;
  }

  /** Gambar ulang seluruh layar dari isi tersimpan (dipakai saat ukuran terminal berubah) */
  private redrawFrame(bottom: string[]): string {
    let out = "\x1b[r";
    this.intact = true;
    const room = Math.max(0, this.rows - bottom.length);
    const width = termWidth();
    const frame = this.screen.slice(-room);
    frame.forEach((line, i) => {
      const fitted = displayWidth(line) > width ? truncateVisible(line, width) : line;
      out += `\x1b[${i + 1};1H\x1b[K${fitted}`;
    });
    for (let i = frame.length; i < room; i++) out += `\x1b[${i + 1};1H\x1b[K`;
    // frame penuh: baris terakhir masih terisi, tandai agar write menggulir dulu
    this.cursorRow = frame.length >= room ? Math.max(1, this.top) + 1 : frame.length + 1;
    return out;
  }

  private regionSeq(): string {
    return this.top > 0 ? `\x1b[r\x1b[1;${this.top}r` : "\x1b[r";
  }

  private onResize = (): void => {
    this.rows = process.stdout.rows ?? 24;
    this.lastRows = this.rows;
    this.intact = false;
    const draw = this.onLayout;
    if (!draw) {
      this.top = this.rows - 1;
      this.applyRegion();
      return;
    }
    // ConPTY menggambar ulang isi layar lama sesudah resize: gambar lagi setelahnya agar tidak tertimpa
    draw();
    setTimeout(() => {
      if (!this.active) return;
      this.intact = false;
      draw();
    }, 120);
  };

  private applyRegion(): void {
    process.stdout.write(this.regionSeq() + `\x1b[${Math.max(1, this.top)};1H`);
  }
}

/** Spinner sederhana */
export function spinner(msg: string): {
  stop: (final?: string) => void;
  log: (line: string) => void;
} {
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let i = 0;
  const start = Date.now();
  // di layar tetap tidak ada baris yang bisa ditimpa: animasi dibuang, cukup tool log
  const sticky = screen?.isActive === true;
  const isTTY = process.stdout.isTTY && !sticky;

  const render = () => {
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    const frame = chalk.hex(PALETTE.flame[i % PALETTE.flame.length])(
      frames[i % frames.length]
    );
    i++;
    process.stdout.write(
      `\r\x1b[2K  ${frame} ${theme.text(msg)} ${theme.muted(`(${elapsed}s)`)}`
    );
  };

  const timer = isTTY ? setInterval(render, 80) : null;

  return {
    log(line: string) {
      if (sticky) {
        console.log(line);
      } else if (isTTY) {
        process.stdout.write(`\r\x1b[2K${line}\n`);
        render();
      } else {
        console.error(line);
      }
    },
    stop(final?: string) {
      if (timer) {
        clearInterval(timer);
        process.stdout.write("\r\x1b[2K");
      }
      if (final) console.log(final);
    },
  };
}
