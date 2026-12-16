#!/usr/bin/env bun
import "dotenv/config";
import * as readline from "node:readline";
import { stdin as input, stdout as output } from "node:process";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { Writable } from "node:stream";
import { dirname } from "node:path";
import chalk from "chalk";

import { Agent, buildDefaultSystemPrompt, isModelLevel, type ModelLevel } from "./agent";
import { Config, loadConfig, configPath, configExists, updateConfig } from "./config";
import {
  mcpConfigPath,
  saveGlobalMcpServer,
  removeGlobalMcpServer,
  setGlobalMcpServerDisabled,
} from "./mcp";
import { runSetup } from "./setup";
import { checkForUpdate, installUpdate } from "./update";
import { listSkills, readSkill, createSkill, installExternalSkill } from "./skills";
import { listAgents, readAgent } from "./agents";
import { Orchestrator } from "./orchestrator";
import { fetchWebPage, formatSearchHits, formatWebPage, searchWeb } from "./browser";
import { getTlsRuntime, setTlsRuntime } from "./tls";
import { theme } from "./theme";
import * as ui from "./ui";

const screen = new ui.StickyScreen();
ui.useScreen(screen);

// Di layar tetap, console.log akan mendorong bar input: semua output UI diarahkan ke region atas.
// readline menulis ke sink pembuangan, jadi kotak input sepenuhnya digambar oleh StickyScreen.
const realLog = console.log.bind(console);
const realError = console.error.bind(console);
console.log = (...args: unknown[]) => screen.write(ui.format(args));
console.error = (...args: unknown[]) =>
  screen.isActive ? screen.write(ui.format(args)) : realError(...args);

interface ParsedArgs {
  command: "chat" | "run" | "info" | "setup" | "update";
  checkOnly?: boolean;
  model?: string;
  baseUrl?: string;
  level?: ModelLevel;
  allowShell: boolean;
  maxIterations?: number;
  system?: string;
  skill?: string[];
  noSetup: boolean;
  prompt: string[];
}

function requireValue(argv: string[], i: number, flag: string): string {
  if (i + 1 >= argv.length) {
    console.error(chalk.red(`error: ${flag} membutuhkan nilai`));
    process.exit(1);
  }
  return argv[i + 1];
}

function parseArgs(argv: string[]): ParsedArgs {
  const out: ParsedArgs = {
    command: "chat",
    allowShell: false,
    noSetup: false,
    prompt: [],
  };
  let commandExplicit = false;
  let stopFlags = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!stopFlags && a === "--") {
      stopFlags = true;
      continue;
    }
    if (!stopFlags) {
      switch (a) {
        case "--model":
          out.model = requireValue(argv, i++, a);
          continue;
        case "--level": {
          const v = requireValue(argv, i++, a).toLowerCase();
          if (!isModelLevel(v)) {
            console.error(chalk.red("error: --level harus low, medium, atau high"));
            process.exit(1);
          }
          out.level = v;
          continue;
        }
        case "--skill": {
          (out.skill ??= []).push(requireValue(argv, i++, a));
          continue;
        }
        case "--base-url":
          out.baseUrl = requireValue(argv, i++, a);
          continue;
        case "--system":
          out.system = requireValue(argv, i++, a);
          continue;
        case "--allow-shell":
          out.allowShell = true;
          continue;
        case "--max-iterations": {
          const v = Number(requireValue(argv, i++, a));
          if (!Number.isFinite(v) || v < 1) {
            console.error(chalk.red("error: --max-iterations harus angka >= 1"));
            process.exit(1);
          }
          out.maxIterations = Math.floor(v);
          continue;
        }
        case "--no-setup":
          out.noSetup = true;
          continue;
        case "--check":
          out.checkOnly = true;
          continue;
        case "--version":
        case "-v":
          console.log(`nusa-forge v${ui.VERSION}`);
          process.exit(0);
        case "--help":
        case "-h":
          printUsage();
          process.exit(0);
      }
      if (a.startsWith("-")) {
        console.error(chalk.red(`error: unknown option ${a}`));
        process.exit(1);
      }
    }

    if (
      !commandExplicit &&
      out.prompt.length === 0 &&
      (a === "chat" || a === "run" || a === "info" || a === "setup" || a === "update")
    ) {
      out.command = a;
      commandExplicit = true;
    } else {
      out.prompt.push(a);
    }
  }
  return out;
}

function printUsage(): void {
  console.log(`
${chalk.bold("nusa-forge")} ${chalk.dim("forge your AI agent, Nusantara style")}

${chalk.bold("Usage:")}
  nusa-forge [command] [options] [prompt...]

${chalk.bold("Commands:")}
  chat               interactive chat (default)
  run <prompt>       one-shot prompt
  setup              jalankan wizard konfigurasi
  info               show effective config
  update             cek & pasang versi terbaru dari npm (--check untuk cek saja)

${chalk.bold("Options:")}
  --model <name>         override model
  --level <low|medium|high>  low = tanpa tool, medium = seimbang, high = agent penuh
  --skill <name>         muat skill dari skills/<name>/SKILL.md (bisa diulang)
  --base-url <url>       override endpoint
  --system <text>        set system prompt
  --allow-shell          enable shell tool
  --max-iterations <n>   max tool steps per turn (default 25)
  --no-setup             jangan auto-jalankan wizard
  -v, --version          print version
  -h, --help             print this help
`);
}

function cmdInfo(cfg: Config): void {
  const body = [
    `${chalk.dim("config".padEnd(10))} ${chalk.dim(configPath())}`,
    `${chalk.dim("exists".padEnd(10))} ${configExists() ? chalk.green.bold("yes") : chalk.red("no")}`,
    `${chalk.dim("provider".padEnd(10))} ${chalk.cyan.bold(ui.detectProvider(cfg.baseUrl))}`,
    `${chalk.dim("model".padEnd(10))} ${theme.gold(cfg.model)}`,
    `${chalk.dim("level".padEnd(10))} ${theme.accent(cfg.modelLevel.toUpperCase())}`,
    `${chalk.dim("api key".padEnd(10))} ${
      cfg.apiKey ? chalk.green.bold("<set>") : chalk.red("<unset>")
    }`,
    `${chalk.dim("shell".padEnd(10))} ${
      cfg.allowShell ? chalk.green.bold("● enabled") : chalk.dim("○ disabled")
    }`,
  ];
  console.log(
    ui.box(body, {
      title: theme.title("◆ Nusa Forge"),
      color: theme.border,
    })
  );
}

const SLASH_MENU: ui.SlashCommandItem[] = [
  { cmd: "/help", desc: "tampilkan daftar slash commands" },
  { cmd: "/mcp", args: "[subcmd]", desc: "kelola server MCP (list, add, remove, reload)", hasArgs: true },
  { cmd: "/status", desc: "info provider, model, workspace & session" },
  { cmd: "/limits", desc: "cek sisa context, rate limit API & budget" },
  { cmd: "/limit", args: "<jenis> <n>", desc: "atur limit: context, tokens, iter", hasArgs: true },
  { cmd: "/usage", args: "[reset]", desc: "detail pemakaian token & kecepatan", hasArgs: true },
  { cmd: "/compact", args: "[n]", desc: "ringkas history lama (simpan n turn)", hasArgs: true },
  { cmd: "/model", args: "[name]", desc: "pilih model provider atau ganti langsung", hasArgs: true },
  { cmd: "/level", args: "[low|medium|high]", desc: "pilih level model (low/medium/high)", hasArgs: true },
  { cmd: "/skills", desc: "daftar skill di skills/<nama>/SKILL.md" },
  { cmd: "/skill", args: "<nama>", desc: "muat atau buat skill baru", hasArgs: true },
  { cmd: "/agents", desc: "daftar definisi subagent & subagent sesi ini" },
  { cmd: "/multi", desc: "wizard interaktif multi-agent (pilih model, diskusi, bagi tugas)" },
  { cmd: "/discuss", args: "[topik]", desc: "diskusi multi-agent (kosong = wizard pilih model)", hasArgs: true },
  { cmd: "/team", args: "[a: t1 | b: t2]", desc: "beri tugas paralel ke beberapa agen/model", hasArgs: true },
  { cmd: "/search", args: "<query>", desc: "cari informasi di web (DuckDuckGo)", hasArgs: true },
  { cmd: "/browse", args: "<url>", desc: "baca isi halaman web dari URL", hasArgs: true },
  { cmd: "/tls", args: "[on|off|ca <path>]", desc: "atur TLS/SSL (atasi error sertifikat)", hasArgs: true },
  { cmd: "/system", args: "[text]", desc: "tampilkan atau ganti system prompt", hasArgs: true },
  { cmd: "/shell", args: "[on|off]", desc: "cek atau toggle shell tool", hasArgs: true },
  { cmd: "/tools", desc: "daftar tool aktif (coding & MCP)" },
  { cmd: "/history", desc: "ringkasan pesan di context saat ini" },
  { cmd: "/clear", desc: "bersihkan history percakapan" },
  { cmd: "/save", args: "[file]", desc: "simpan transcript (.json atau .md)", hasArgs: true },
  { cmd: "/setup", desc: "jalankan ulang wizard konfigurasi" },
  { cmd: "/update", args: "[--check]", desc: "cek & pasang versi terbaru dari npm", hasArgs: true },
  { cmd: "/exit", desc: "keluar dari Nusa Forge" },
];

const SLASH_COMMANDS = [...SLASH_MENU.map((m) => m.cmd), "/quit"] as const;

function getSlashMatches(line: string): ui.SlashCommandItem[] {
  if (!line.startsWith("/") || /\s/.test(line)) return [];
  const q = line.toLowerCase();
  const prefix = SLASH_MENU.filter((item) => item.cmd.startsWith(q));
  if (prefix.length > 0) return prefix;
  return SLASH_MENU.filter((item) => item.cmd.includes(q.slice(1)));
}

function slashCompleter(line: string): [string[], string] {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith("/")) return [[], line];
  const hits = SLASH_COMMANDS.filter((c) => c.startsWith(trimmed.toLowerCase()));
  return [hits.length > 0 ? hits : [...SLASH_COMMANDS], trimmed];
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}

function suggestSlash(cmd: string): string | undefined {
  let best: string | undefined;
  let bestDist = 3;
  for (const c of SLASH_COMMANDS) {
    const d = levenshtein(cmd, c);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

/** Promise koneksi MCP di background agar startup chat instan namun tool siap saat turn berjalan */
let mcpReadyPromise: Promise<unknown> | undefined;

async function runTurn(agent: Agent, text: string): Promise<void> {
  const sp = ui.spinner("thinking…");
  let thinkingStarted = false;
  let thinkingEnded = false;
  let started = false;
  try {
    if (mcpReadyPromise && agent.getModelLevel() !== "low") {
      await mcpReadyPromise;
      mcpReadyPromise = undefined;
    }
    const out = await agent.run(
      text,
      (logLine) => sp.log(logLine),
      undefined,
      (chunk) => {
        if (!started) {
          started = true;
          sp.stop();
          if (thinkingStarted && !thinkingEnded) {
            thinkingEnded = true;
            screen.endStream();
          }
          ui.printResponseHeader(agent);
        }
        screen.stream(chunk);
      },
      (reasoningChunk) => {
        if (started) return;
        if (!thinkingStarted) {
          thinkingStarted = true;
          sp.stop();
          console.log();
          console.log(theme.muted("  💭 thinking…"));
        }
        screen.stream(theme.muted(reasoningChunk));
      }
    );
    sp.stop();
    screen.endStream();
    if (started) {
      console.log();
      ui.printResponseFooter(agent);
    } else {
      ui.printResponse(agent, out);
    }
  } catch (e: any) {
    sp.stop();
    screen.endStream();
    if (started || thinkingStarted) console.log();
    console.error(`\n${chalk.red("✗ error:")} ${e.message}\n`);
  }
}

/** Kotak input yang digambar StickyScreen; kursor dihitung dalam koordinat layar */
interface InputBox {
  lines: string[];
  cursorLine: number;
  cursorCol: number;
}

/** Bungkus teks per lebar kolom, aman untuk karakter lebar dan emoji */
function wrapInput(text: string, width: number): string[] {
  const out: string[] = [];
  let line = "";
  let used = 0;
  for (const ch of text) {
    const cw = ui.displayWidth(ch);
    if (used + cw > width) {
      out.push(line);
      line = ch;
      used = cw;
    } else {
      line += ch;
      used += cw;
    }
  }
  out.push(line);
  return out;
}

function inputBox(text: string, cursor = text.length, hint?: string): InputBox {
  const rows = process.stdout.rows ?? 24;
  const prefixW = 2; // "❯ " atau "  "
  const innerW = Math.max(10, ui.termWidth() - 4);
  const textW = innerW - prefixW - 2;

  const wrapped = wrapInput(text, textW);
  let lineIdx = 0;
  let rest = Math.max(0, Math.min(cursor, text.length));
  while (lineIdx < wrapped.length - 1 && rest > wrapped[lineIdx].length) {
    rest -= wrapped[lineIdx].length;
    lineIdx++;
  }
  const colInLine = ui.displayWidth(wrapped[lineIdx].slice(0, rest));

  const maxLines = Math.max(1, rows - 6);
  const start = Math.max(0, lineIdx - (maxLines - 1));
  const visible = wrapped.slice(start, start + maxLines);

  const body = visible.map((part, i) => {
    const prefix = start + i === 0 ? `${theme.brand("❯")} ` : "  ";
    const pad = " ".repeat(Math.max(0, textW - ui.displayWidth(part)));
    return `${chalk.dim("│")} ${prefix}${chalk.white(part)}${pad} ${chalk.dim("│")}`;
  });

  const lines = [`${chalk.dim("╭")}${chalk.dim("─".repeat(innerW))}${chalk.dim("╮")}`];
  lines.push(...body);
  if (hint) {
    const maxHintW = Math.max(4, innerW - 2);
    const singleLine = hint.replace(/\r?\n/g, " ");
    const fitted = ui.truncateVisible(singleLine, maxHintW);
    const styled = /\x1b\[/.test(fitted) ? fitted : chalk.dim(fitted);
    const pad = " ".repeat(Math.max(0, innerW - 1 - ui.displayWidth(styled)));
    lines.push(`${chalk.dim("│")} ${styled}${pad}${chalk.dim("│")}`);
  }
  lines.push(`${chalk.dim("╰")}${chalk.dim("─".repeat(innerW))}${chalk.dim("╯")}`);

  return { lines, cursorLine: 1 + (lineIdx - start), cursorCol: prefixW + 2 + colInLine };
}

/** Hook keypress sementara saat sticky picker (/model, /level) terbuka */
let activePickerHandler: ((s: any, key?: readline.Key) => void) | undefined;

interface StickyPickerOption<T> {
  value: T;
  label: string;
  desc: string;
}

async function pickStickyOption<T>(
  agent: Agent,
  opts: {
    title: string;
    items: StickyPickerOption<T>[];
    initialIndex?: number;
    filterable?: boolean;
    hint?: string;
    onInspect?: (val: T) => Promise<void>;
  }
): Promise<T | undefined> {
  if (!input.isTTY || !screen.isActive || opts.items.length === 0) return undefined;

  return await new Promise<T | undefined>((resolve) => {
    let query = "";
    let idx = Math.max(0, Math.min(opts.initialIndex ?? 0, opts.items.length - 1));
    const filterable = opts.filterable ?? false;

    const filtered = () => {
      if (!filterable || !query.trim()) return opts.items;
      const q = query.trim().toLowerCase();
      return opts.items.filter(
        (it) => it.label.toLowerCase().includes(q) || it.desc.toLowerCase().includes(q)
      );
    };

    const paint = () => {
      const list = filtered();
      if (idx >= list.length) idx = Math.max(0, list.length - 1);
      const rows = process.stdout.rows ?? 24;
      const cols = ui.termWidth();
      const maxVisible = Math.max(3, Math.min(10, rows - 12));
      const modal = ui.renderModalPopup({
        title: opts.title,
        items: list.map((it) => ({ label: it.label, desc: it.desc })),
        selectedIdx: idx,
        maxVisible,
        query,
        filterable,
        hint: opts.hint,
      });
      const box = inputBox("", 0, ui.inputHint(agent));
      screen.paint(
        [ui.makeStatusBar(agent), ...box.lines],
        1 + box.cursorLine,
        box.cursorCol
      );
      const topRow = Math.max(2, Math.floor((rows - modal.lines.length) / 2) + 1);
      const leftCol = Math.max(1, Math.floor((cols - modal.width) / 2) + 1);
      screen.drawOverlay(modal.lines, topRow, leftCol);
    };

    const prevOnLayout = screen.onLayout;
    const finish = (val: T | undefined) => {
      activePickerHandler = undefined;
      screen.onLayout = prevOnLayout;
      screen.invalidate();
      resolve(val);
    };

    screen.onLayout = paint;
    activePickerHandler = (s, key) => {
      const list = filtered();
      if (key?.ctrl && key.name === "c") {
        finish(undefined);
        return;
      }
      if (key?.name === "escape") {
        finish(undefined);
        return;
      }
      if (key?.name === "return" || key?.name === "enter") {
        finish(list[idx]?.value);
        return;
      }
      if (key?.name === "tab" && opts.onInspect) {
        const picked = list[idx]?.value;
        if (picked !== undefined) {
          void opts.onInspect(picked).then(() => paint());
        }
        return;
      }
      if (key?.name === "up" || (!filterable && key?.name === "left")) {
        if (list.length > 0) idx = (idx - 1 + list.length) % list.length;
        paint();
        return;
      }
      if (key?.name === "down" || (!filterable && key?.name === "right")) {
        if (list.length > 0) idx = (idx + 1) % list.length;
        paint();
        return;
      }
      if (filterable) {
        if (key?.name === "backspace") {
          if (query.length > 0) {
            query = query.slice(0, -1);
            idx = 0;
            paint();
          }
          return;
        }
        if (typeof s === "string" && s.length > 0 && !key?.ctrl && !key?.meta && !/[\r\n\x00-\x1f\x7f]/.test(s)) {
          query += s;
          idx = 0;
          paint();
          return;
        }
      }
    };

    paint();
  });
}

async function pickMultiStickyOptions<T>(
  agent: Agent,
  opts: {
    title: string;
    items: StickyPickerOption<T>[];
    initialSelected?: T[];
    minSelect?: number;
  }
): Promise<T[] | undefined> {
  if (!input.isTTY || !screen.isActive || opts.items.length === 0) return undefined;

  return await new Promise<T[] | undefined>((resolve) => {
    let query = "";
    let idx = 0;
    const selected = new Set<T>(opts.initialSelected ?? []);
    const minSelect = opts.minSelect ?? 1;

    const filtered = () => {
      if (!query.trim()) return opts.items;
      const q = query.trim().toLowerCase();
      return opts.items.filter(
        (it) => it.label.toLowerCase().includes(q) || it.desc.toLowerCase().includes(q)
      );
    };

    const paint = () => {
      const list = filtered();
      if (idx >= list.length) idx = Math.max(0, list.length - 1);
      const rows = process.stdout.rows ?? 24;
      const cols = ui.termWidth();
      const maxVisible = Math.max(3, Math.min(10, rows - 12));
      const modal = ui.renderModalPopup({
        title: `${opts.title} [${selected.size} dipilih]`,
        items: list.map((it) => ({
          label: `${selected.has(it.value) ? "☑" : "☐"} ${it.label}`,
          desc: it.desc,
        })),
        selectedIdx: idx,
        maxVisible,
        query,
        filterable: true,
        hint: "↑↓ pilih · Spasi centang · ketik cari · Enter lanjut · Esc batal",
      });
      const box = inputBox("", 0, ui.inputHint(agent));
      screen.paint([ui.makeStatusBar(agent), ...box.lines], 1 + box.cursorLine, box.cursorCol);
      const topRow = Math.max(2, Math.floor((rows - modal.lines.length) / 2) + 1);
      const leftCol = Math.max(1, Math.floor((cols - modal.width) / 2) + 1);
      screen.drawOverlay(modal.lines, topRow, leftCol);
    };

    const prevOnLayout = screen.onLayout;
    const finish = (val: T[] | undefined) => {
      activePickerHandler = undefined;
      screen.onLayout = prevOnLayout;
      screen.invalidate();
      resolve(val);
    };

    screen.onLayout = paint;
    activePickerHandler = (s, key) => {
      const list = filtered();
      if ((key?.ctrl && key.name === "c") || key?.name === "escape") {
        finish(undefined);
        return;
      }
      if (key?.name === "space" || s === " ") {
        const cur = list[idx];
        if (cur) {
          if (selected.has(cur.value)) selected.delete(cur.value);
          else selected.add(cur.value);
          paint();
        }
        return;
      }
      if (key?.name === "return" || key?.name === "enter") {
        if (selected.size < minSelect) {
          const cur = list[idx];
          if (cur) selected.add(cur.value);
        }
        if (selected.size >= minSelect) {
          finish([...selected]);
        } else {
          paint();
        }
        return;
      }
      if (key?.name === "up") {
        if (list.length > 0) idx = (idx - 1 + list.length) % list.length;
        paint();
        return;
      }
      if (key?.name === "down") {
        if (list.length > 0) idx = (idx + 1) % list.length;
        paint();
        return;
      }
      if (key?.name === "backspace") {
        if (query.length > 0) {
          query = query.slice(0, -1);
          idx = 0;
          paint();
        }
        return;
      }
      if (typeof s === "string" && s.length > 0 && !key?.ctrl && !key?.meta && !/[\r\n\x00-\x1f\x7f]/.test(s)) {
        query += s;
        idx = 0;
        paint();
      }
    };

    paint();
  });
}

type MultiAgentMode = "discuss+tasks" | "discuss" | "tasks";

async function openMultiAgentWizard(
  agent: Agent,
  cfg: Config,
  presetMode?: MultiAgentMode
): Promise<void> {
  const mode =
    presetMode ??
    (await pickStickyOption<MultiAgentMode>(agent, {
      title: "◆ Multi-Agent Studio",
      items: [
        {
          value: "discuss+tasks",
          label: "Diskusi + Bagi Tugas",
          desc: "pilih model, diskusi dulu, lalu kasih tugas masing-masing",
        },
        {
          value: "discuss",
          label: "Diskusi Saja",
          desc: "diskusi multi-ronde antar model yang dipilih",
        },
        {
          value: "tugas" as any,
          label: "Bagi Tugas Paralel",
          desc: "langsung kasih tugas berbeda ke tiap model",
        },
      ].map((x) => ({
        ...x,
        value: (x.value === "tugas" ? "tasks" : x.value) as MultiAgentMode,
      })),
      initialIndex: 0,
    }));
  if (!mode) return;

  const spModels = ui.spinner("mengambil daftar model dari provider…");
  let modelItems: StickyPickerOption<string>[] = [];
  try {
    const fetched = await agent.fetchAvailableModels();
    spModels.stop();
    modelItems = fetched.map((m) => ({
      value: m.id,
      label: m.id,
      desc: m.contextWindow ? `ctx ${ui.fmtCompactNum(m.contextWindow)}` : "provider model",
    }));
  } catch {
    spModels.stop();
  }
  if (modelItems.length === 0) {
    const cur = agent.getModel();
    modelItems = [{ value: cur, label: cur, desc: "model aktif saat ini" }];
  }

  const minModels = mode === "tasks" ? 1 : 2;
  const pickedModels = await pickMultiStickyOptions(agent, {
    title: mode === "tasks" ? "◆ Pilih Model Pelaksana" : "◆ Pilih Model Peserta Diskusi",
    items: modelItems,
    initialSelected: modelItems.length > 0 ? [agent.getModel()] : [],
    minSelect: Math.min(minModels, modelItems.length),
  });
  if (!pickedModels || pickedModels.length === 0) return;

  let participants = pickedModels.map((m, i) => ({
    name: pickedModels.length === 1 ? `Agent-${i + 1}` : m,
    model: m,
    role:
      pickedModels.length === 1
        ? "Analis"
        : i === 0
          ? "Perancang & Solusi"
          : i === 1
            ? "Reviewer & Risiko"
            : `Peserta ${i + 1}`,
  }));
  if (mode !== "tasks" && participants.length === 1) {
    participants = [
      { name: "Architect", model: pickedModels[0], role: "Perancang arsitektur & solusi" },
      { name: "Reviewer", model: pickedModels[0], role: "Peninjau risiko & edge case" },
    ];
  }

  const orch = activeOrchestrator ?? wireOrchestrator(agent, cfg);
  let discussionOutput = "";

  if (mode === "discuss" || mode === "discuss+tasks") {
    const topic = await promptModalInput(agent, {
      title: "◆ Topik Diskusi Multi-Agent",
      placeholder: "misal: Rancang arsitektur auth & database yang aman…",
    });
    if (!topic) return;

    const sp = ui.spinner(`diskusi (${participants.map((p) => p.name).join(" vs ")})…`);
    try {
      discussionOutput = await orch.discuss({ topic, participants, rounds: 2 }, agent, undefined, (ev) =>
        sp.log(ev.split("\n")[0])
      );
      sp.stop();
    } catch (e: any) {
      sp.stop();
      setNotice(`${chalk.red("error:")} ${e.message}`);
      return;
    }
  }

  const outputs: string[] = [];
  if (discussionOutput) outputs.push(discussionOutput);

  if (mode === "tasks" || mode === "discuss+tasks") {
    const tasks: Array<{ name: string; model: string; role?: string; task: string }> = [];
    for (const p of participants) {
      const taskText = await promptModalInput(agent, {
        title: `◆ Tugas untuk ${p.name}`,
        placeholder:
          mode === "discuss+tasks"
            ? "ketik tugas spesifik (Enter = lewati / tidak ada tugas)"
            : `ketik tugas untuk ${p.name}…`,
      });
      if (taskText) {
        const fullTask = discussionOutput
          ? `Berdasarkan hasil diskusi tim berikut:\n${discussionOutput.slice(0, 2500)}\n\nTugas khusus untukmu (${p.name}):\n${taskText}`
          : taskText;
        tasks.push({ name: p.name, model: p.model, role: p.role, task: fullTask });
      }
    }

    if (tasks.length > 0) {
      const sp = ui.spinner(`menjalankan ${tasks.length} tugas paralel…`);
      try {
        const taskOut = await orch.teamTasks({ tasks }, agent, undefined, (ev) => sp.log(ev));
        sp.stop();
        outputs.push(taskOut);
      } catch (e: any) {
        sp.stop();
        setNotice(`${chalk.red("error:")} ${e.message}`);
        return;
      }
    }
  }

  if (outputs.length > 0) {
    const rendered = ui.formatMarkdown(outputs.join("\n\n---\n\n"));
    await showStickyOutput(agent, rendered.split("\n"));
  }
}

/** Notifikasi singkat di area input agar update setting/slash tidak mengotori riwayat chat */
let transientNotice: string | undefined;

function setNotice(msg: string | undefined): void {
  if (screen.isActive) {
    transientNotice = msg;
  } else if (msg) {
    console.log(msg);
  }
}

async function openModelPicker(agent: Agent, cfg: Config): Promise<void> {
  const sp = ui.spinner("mengambil daftar model dari provider…");
  try {
    const models = await agent.fetchAvailableModels();
    sp.stop();
    if (models.length === 0) {
      setNotice(`model: ${theme.gold(agent.getModel())} ${chalk.dim("(daftar /models kosong)")}`);
      return;
    }
    const cur = agent.getModel();
    const curIdx = Math.max(0, models.findIndex((m) => m.id === cur));
    const picked = await pickStickyOption(agent, {
      title: "◆ Model",
      items: models.map((m) => ({
        value: m.id,
        label: m.id === cur ? `${m.id} ✓` : m.id,
        desc: m.contextWindow ? `ctx ${ui.fmtCompactNum(m.contextWindow)}` : "provider model",
      })),
      initialIndex: curIdx,
      filterable: true,
    });
    if (picked) {
      agent.setModel(picked);
      cfg.model = picked;
      updateConfig({ model: picked });
      setNotice(`${chalk.green("✓")} model → ${theme.gold(picked)}`);
    } else {
      setNotice(undefined);
    }
  } catch (e: any) {
    sp.stop();
    setNotice(chalk.dim(`gagal ambil /models: ${e.message}`));
  }
}

interface PaletteAction {
  cmd: string;
  label: string;
  desc: string;
  needsArg?: boolean;
}

const COMMAND_MENU: PaletteAction[] = [
  { cmd: "/model", label: "Ganti Model", desc: "pilih model AI dari provider" },
  { cmd: "/level", label: "Level Model", desc: "atur level: low, medium, high" },
  { cmd: "/status", label: "Status", desc: "info provider, model, workspace & session" },
  { cmd: "/limits", label: "Sisa Limit", desc: "cek context, rate limit API & budget" },
  { cmd: "/usage", label: "Token Usage", desc: "detail pemakaian token & kecepatan" },
  { cmd: "/mcp", label: "MCP Servers", desc: "daftar & status server MCP" },
  { cmd: "/skills", label: "Skills", desc: "daftar skill aktif di workspace" },
  { cmd: "/tools", label: "Tools", desc: "daftar tool coding aktif" },
  { cmd: "/agents", label: "Agents", desc: "daftar subagent & status sesi" },
  { cmd: "/multi", label: "Multi-Agent Studio", desc: "pilih model, diskusi tim & bagi tugas" },
  { cmd: "/discuss", label: "Diskusi Multi-Agent", desc: "jalankan diskusi antar model/agen", needsArg: true },
  { cmd: "/team", label: "Tugas Tim Agen", desc: "bagi tugas paralel ke beberapa model/agen", needsArg: true },
  { cmd: "/search", label: "Cari di Web", desc: "pencarian web langsung dari terminal", needsArg: true },
  { cmd: "/browse", label: "Buka URL", desc: "baca konten halaman web (http/https)", needsArg: true },
  { cmd: "/tls", label: "TLS / SSL", desc: "cek atau toggle bypass TLS (atasi cert error)", needsArg: true },
  { cmd: "/history", label: "Riwayat Context", desc: "ringkasan pesan di context" },
  { cmd: "/compact", label: "Padatkan History", desc: "ringkas history lama (simpan 3 turn)" },
  { cmd: "/clear", label: "Bersihkan History", desc: "hapus semua history percakapan" },
  { cmd: "/shell", label: "Status Shell", desc: "cek status shell tool" },
  { cmd: "/system", label: "System Prompt", desc: "lihat & edit system prompt di popup" },
  { cmd: "/save", label: "Simpan Transcript", desc: "simpan ke transcript.json" },
  { cmd: "/limit", label: "Atur Limit", desc: "atur context, tokens, atau iter", needsArg: true },
  { cmd: "/skill", label: "Muat Skill", desc: "muat skill ke system prompt", needsArg: true },
  { cmd: "/setup", label: "Setup Wizard", desc: "jalankan ulang wizard konfigurasi" },
  { cmd: "/update", label: "Cek Update", desc: "cek versi terbaru nusa-forge" },
  { cmd: "/help", label: "Bantuan", desc: "tampilkan panduan perintah" },
  { cmd: "/exit", label: "Keluar", desc: "keluar dari Nusa Forge" },
];

async function promptModalInput(
  agent: Agent,
  opts: { title: string; placeholder: string; initial?: string }
): Promise<string | undefined> {
  if (!input.isTTY || !screen.isActive) return undefined;
  return await new Promise<string | undefined>((resolve) => {
    let value = opts.initial ?? "";

    const paint = () => {
      const rows = process.stdout.rows ?? 24;
      const cols = ui.termWidth();
      const modalW = Math.min(72, Math.max(40, cols - 6));
      const innerW = modalW - 4;
      const displayVal = value
        ? ui.wrapAnsiLine(value, innerW).slice(-1)[0] ?? value
        : theme.muted(opts.placeholder);
      const modal = ui.renderTextModal({
        title: opts.title,
        bodyLines: [`${theme.gold("❯")} ${displayVal}`],
        hint: "Enter konfirmasi · Backspace hapus · Esc batal",
        width: modalW,
      });
      const box = inputBox("", 0, ui.inputHint(agent));
      screen.paint([ui.makeStatusBar(agent), ...box.lines], 1 + box.cursorLine, box.cursorCol);
      const topRow = Math.max(2, Math.floor((rows - modal.lines.length) / 2) + 1);
      const leftCol = Math.max(1, Math.floor((cols - modal.width) / 2) + 1);
      screen.drawOverlay(modal.lines, topRow, leftCol);
    };

    const prevOnLayout = screen.onLayout;
    const finish = (val: string | undefined) => {
      activePickerHandler = undefined;
      screen.onLayout = prevOnLayout;
      screen.invalidate();
      resolve(val);
    };

    screen.onLayout = paint;
    activePickerHandler = (s, key) => {
      if ((key?.ctrl && key.name === "c") || key?.name === "escape") {
        finish(undefined);
        return;
      }
      if (key?.name === "return" || key?.name === "enter") {
        finish(value.trim() || undefined);
        return;
      }
      if (key?.ctrl && key.name === "u") {
        value = "";
        paint();
        return;
      }
      if (key?.name === "backspace") {
        if (value.length > 0) {
          value = value.slice(0, -1);
          paint();
        }
        return;
      }
      if (typeof s === "string" && s.length > 0 && !key?.ctrl && !key?.meta && !/[\r\n\x00-\x1f\x7f]/.test(s)) {
        value += s;
        paint();
      }
    };

    paint();
  });
}

async function openSystemPromptEditor(agent: Agent, cfg: Config): Promise<void> {
  if (!input.isTTY || !screen.isActive) {
    const s = agent.systemPrompt();
    console.log(s ? `system: ${chalk.dim(s)}` : "(system prompt kosong)");
    return;
  }

  await new Promise<void>((resolve) => {
    let text = agent.systemPrompt() ?? "";
    let scroll = 0;

    const paint = () => {
      const rows = process.stdout.rows ?? 24;
      const cols = ui.termWidth();
      const modalW = Math.min(86, Math.max(44, cols - 6));
      const textW = modalW - 4;
      const wrapped = (text || " ").split(/\r?\n/).flatMap((l) => ui.wrapAnsiLine(l, textW));
      const maxBody = Math.max(4, rows - 11);
      const maxScroll = Math.max(0, wrapped.length - maxBody);
      if (scroll > maxScroll) scroll = maxScroll;
      const visible = wrapped.slice(scroll, scroll + maxBody);
      const bodyLines = visible.map((l, idx) =>
        idx === visible.length - 1 && scroll >= maxScroll ? `${theme.text(l)}${theme.gold("▌")}` : theme.text(l)
      );

      const modal = ui.renderTextModal({
        title: `◆ Edit System Prompt (${text.length} chars)`,
        bodyLines,
        hint: "Ketik edit · Enter baris baru · Ctrl+S simpan · Ctrl+R default · Ctrl+U kosongkan · Esc batal",
        width: modalW,
      });
      const box = inputBox("", 0, ui.inputHint(agent));
      screen.paint([ui.makeStatusBar(agent), ...box.lines], 1 + box.cursorLine, box.cursorCol);
      const topRow = Math.max(2, Math.floor((rows - modal.lines.length) / 2) + 1);
      const leftCol = Math.max(1, Math.floor((cols - modal.width) / 2) + 1);
      screen.drawOverlay(modal.lines, topRow, leftCol);
    };

    const prevOnLayout = screen.onLayout;
    const finish = () => {
      activePickerHandler = undefined;
      screen.onLayout = prevOnLayout;
      screen.invalidate();
      resolve();
    };

    screen.onLayout = paint;
    activePickerHandler = (s, key) => {
      if ((key?.ctrl && key.name === "c") || key?.name === "escape") {
        finish();
        return;
      }
      if (key?.ctrl && key.name === "s") {
        const next = text.trim();
        if (next) {
          agent.setSystemPrompt(next);
          cfg.systemPrompt = next;
          updateConfig({ systemPrompt: next });
          setNotice(`${chalk.green("✓")} system prompt disimpan`);
        }
        finish();
        return;
      }
      if (key?.ctrl && key.name === "r") {
        text = buildDefaultSystemPrompt(process.cwd(), process.platform);
        scroll = 9999;
        paint();
        return;
      }
      if (key?.ctrl && key.name === "u") {
        text = "";
        scroll = 0;
        paint();
        return;
      }
      if (key?.name === "up") {
        if (scroll > 0) scroll--;
        paint();
        return;
      }
      if (key?.name === "down") {
        scroll++;
        paint();
        return;
      }
      if (key?.name === "return" || key?.name === "enter") {
        text += "\n";
        scroll = 9999;
        paint();
        return;
      }
      if (key?.name === "backspace") {
        if (text.length > 0) {
          text = text.slice(0, -1);
          paint();
        }
        return;
      }
      if (typeof s === "string" && s.length > 0 && !key?.ctrl && !key?.meta && !/[\x00-\x08\x0b-\x1f\x7f]/.test(s)) {
        text += s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        scroll = 9999;
        paint();
      }
    };

    paint();
  });
}

async function openMcpPicker(agent: Agent): Promise<void> {
  const servers = agent.mcpStatuses();
  const items: StickyPickerOption<string>[] = [
    {
      value: "__add__",
      label: "+ Tambah MCP Server",
      desc: "input URL (https://...) atau command lalu klik Add",
    },
    {
      value: "__reload__",
      label: "↻ Reload Semua MCP",
      desc: "hubungkan ulang seluruh server MCP",
    },
    ...servers.map((s) => ({
      value: s.name,
      label: `${s.status === "connected" ? "●" : s.status === "error" ? "✗" : "○"} ${s.name}`,
      desc: `${s.transport}: ${s.target}`,
    })),
  ];
  const picked = await pickStickyOption(agent, {
    title: "◆ MCP Servers",
    items,
    initialIndex: 0,
    filterable: true,
    hint: "↑↓ pilih · Enter tambah/toggle · Esc tutup",
  });
  if (!picked) return;

  if (picked === "__reload__") {
    const sp = ui.spinner("menghubungkan ulang MCP servers…");
    const statuses = await agent.reloadMcp();
    sp.stop();
    const ok = statuses.filter((s) => s.status === "connected").length;
    setNotice(`${chalk.green("✓")} MCP reload: ${ok}/${statuses.length} terhubung (${agent.mcpToolCount()} tools)`);
    return;
  }

  if (picked === "__add__") {
    const name = await promptModalInput(agent, {
      title: "◆ Tambah MCP (1/2: Nama)",
      placeholder: "nama server, mis. context7",
    });
    if (!name) return;

    const target = await promptModalInput(agent, {
      title: `◆ Tambah MCP '${name}' (2/2: URL / Command)`,
      placeholder: "https://mcp.example.com/sse atau npx -y @org/mcp",
    });
    if (!target) return;

    const confirm = await pickStickyOption(agent, {
      title: "◆ Konfirmasi Tambah MCP",
      items: [
        { value: "add", label: "✓ Add", desc: `${name} → ${target}` },
        { value: "cancel", label: "✗ Batal", desc: "batalkan penambahan MCP" },
      ],
      initialIndex: 0,
      filterable: false,
      hint: "Enter pada Add untuk simpan & hubungkan · Esc batal",
    });
    if (confirm !== "add") return;

    const isUrl = /^https?:\/\//i.test(target);
    const parts = target.split(/\s+/).filter(Boolean);
    const entry = isUrl ? { url: target } : { command: parts[0], args: parts.slice(1) };
    saveGlobalMcpServer(name, entry);

    const sp = ui.spinner(`menghubungkan MCP ${name}…`);
    const statuses = await agent.reloadMcp();
    sp.stop();
    const st = statuses.find((s) => s.name === name);
    setNotice(
      st?.status === "connected"
        ? `${chalk.green("✓")} MCP ${chalk.cyan(name)} ditambahkan (${st.toolCount} tools)`
        : `${chalk.yellow("⚠")} MCP ${chalk.cyan(name)} tersimpan (${st?.status ?? "pending"})`
    );
    return;
  }

  const targetSrv = servers.find((s) => s.name === picked);
  if (!targetSrv) return;
  const disable = targetSrv.status !== "disabled";
  if (setGlobalMcpServerDisabled(picked, disable)) {
    const sp = ui.spinner(`${disable ? "menonaktifkan" : "mengaktifkan"} ${picked}…`);
    await agent.reloadMcp();
    sp.stop();
    setNotice(`${chalk.green("✓")} MCP ${chalk.cyan(picked)} ${disable ? "dinonaktifkan" : "diaktifkan"}`);
  } else {
    setNotice(chalk.dim(`MCP '${picked}' dari .mcp.json lokal`));
  }
}

async function openSkillPicker(agent: Agent): Promise<void> {
  const found = listSkills(process.cwd());
  const active = new Set(agent.skillNames());
  const items: StickyPickerOption<string>[] = [
    {
      value: "__install__",
      label: "+ Pasang Skill Luar",
      desc: "dari GitHub (mis. remotion-dev/skills), URL, atau folder lokal",
    },
    ...found.map((s) => ({
      value: s.name,
      label: active.has(s.name) ? `${s.name} ✓` : s.name,
      desc: s.description,
    })),
  ];
  const picked = await pickStickyOption(agent, {
    title: "◆ Skills",
    items,
    initialIndex: 0,
    filterable: true,
    hint: "↑↓ pilih · Enter muat/pasang · Tab lihat isi · Esc tutup",
    onInspect: async (val) => {
      if (val === "__install__") return;
      const skill = readSkill(process.cwd(), val);
      if (!skill) return;
      const content = readFileSync(skill.file, "utf8");
      await showStickyOutput(agent, [
        `${theme.title(skill.name)} ${theme.muted(`· ${skill.file}`)}`,
        "",
        ...content.split(/\r?\n/),
      ]);
    },
  });
  if (!picked) return;
  if (picked === "__install__") {
    const src = await promptModalInput(agent, {
      title: "◆ Pasang Skill Luar",
      placeholder: "remotion-dev/skills atau URL / path folder SKILL.md",
    });
    if (!src) return;
    const sp = ui.spinner(`memasang skill dari ${src}…`);
    try {
      const installed = await installExternalSkill(process.cwd(), src);
      sp.stop();
      for (const s of installed) {
        agent.addSkill(s.name, readFileSync(s.file, "utf8"));
      }
      setNotice(`${chalk.green("✓")} ${installed.length} skill terpasang & dimuat`);
    } catch (e: any) {
      sp.stop();
      setNotice(`${chalk.red("✗")} ${e.message}`);
    }
    return;
  }
  const skill = readSkill(process.cwd(), picked);
  if (!skill) {
    setNotice(chalk.yellow(`skill '${picked}' tidak ditemukan`));
    return;
  }
  const added = agent.addSkill(skill.name, readFileSync(skill.file, "utf8"));
  setNotice(
    added
      ? `${chalk.green("✓")} skill ${chalk.cyan(skill.name)} dimuat`
      : chalk.dim(`skill ${skill.name} sudah aktif`)
  );
}

async function openCommandPalette(
  agent: Agent,
  cfg: Config,
  onFill: (text: string) => void
): Promise<void> {
  const picked = await pickStickyOption(agent, {
    title: "◆ Menu Cepat",
    items: COMMAND_MENU.map((it) => ({
      value: it,
      label: it.label,
      desc: it.desc,
    })),
    initialIndex: 0,
    filterable: true,
  });
  if (!picked) return;
  if (picked.cmd === "/model") {
    await openModelPicker(agent, cfg);
  } else if (picked.cmd === "/level") {
    await openLevelPicker(agent, cfg);
  } else if (picked.cmd === "/mcp") {
    await openMcpPicker(agent);
  } else if (picked.cmd === "/skills") {
    await openSkillPicker(agent);
  } else if (picked.cmd === "/system") {
    await openSystemPromptEditor(agent, cfg);
  } else if (picked.cmd === "/multi") {
    await openMultiAgentWizard(agent, cfg);
  } else if (picked.needsArg) {
    onFill(`${picked.cmd} `);
  } else if (picked.cmd === "/exit" || picked.cmd === "/setup") {
    onFill(picked.cmd);
  } else {
    await runSlashInChat(picked.cmd, agent, cfg);
  }
}

async function openLevelPicker(agent: Agent, cfg: Config): Promise<void> {
  const cur = agent.getModelLevel();
  const options: StickyPickerOption<ModelLevel>[] = [
    { value: "high", label: cur === "high" ? "high ✓" : "high", desc: "agent penuh + tool calling (sampai maxIterations)" },
    { value: "medium", label: cur === "medium" ? "medium ✓" : "medium", desc: "agent seimbang + tool calling (iterasi ringkas, hemat token)" },
    { value: "low", label: cur === "low" ? "low ✓" : "low", desc: "jawab langsung 1x tanpa tool calling (paling hemat token)" },
  ];
  const initialIndex = cur === "high" ? 0 : cur === "medium" ? 1 : 2;
  const picked = await pickStickyOption(agent, {
    title: "◆ Level Model",
    items: options,
    initialIndex,
    filterable: false,
  });
  if (picked) {
    agent.setModelLevel(picked);
    cfg.modelLevel = picked;
    updateConfig({ modelLevel: picked });
    setNotice(`${chalk.green("✓")} level → ${theme.accent(picked)}`);
  } else {
    setNotice(undefined);
  }
}

function unwrapPanelLines(rawLines: string[]): { title?: string; body: string[] } {
  const all = rawLines.flatMap((l) => l.split(/\r?\n/));
  let start = 0;
  let end = all.length - 1;
  while (start <= end && all[start].trim() === "") start++;
  while (end >= start && all[end].trim() === "") end--;
  const trimmed = all.slice(start, end + 1);
  if (trimmed.length >= 2) {
    // eslint-disable-next-line no-control-regex
    const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
    const first = strip(trimmed[0]);
    const last = strip(trimmed[trimmed.length - 1]);
    if (first.startsWith("╭") && first.endsWith("╮") && last.startsWith("╰") && last.endsWith("╯")) {
      const m = first.match(/^╭─\s*(.+?)\s*─+╮$/);
      const title = m ? m[1].trim() : undefined;
      const body = trimmed.slice(1, -1).map((line) =>
        line
          .replace(/^(?:\x1b\[[0-9;]*m)*│(?:\x1b\[[0-9;]*m)*\s?/, "")
          .replace(/\s?(?:\x1b\[[0-9;]*m)*│(?:\x1b\[[0-9;]*m)*$/, "")
          .trimEnd()
      );
      return { title, body };
    }
  }
  return { body: trimmed };
}

async function showStickyOutput(agent: Agent, rawLines: string[]): Promise<void> {
  if (!input.isTTY || !screen.isActive || rawLines.length === 0) return;

  const unwrapped = unwrapPanelLines(rawLines);
  const modalTitle = unwrapped.title ?? "◆ Info";

  await new Promise<void>((resolve) => {
    let offset = 0;

    const getLayout = () => {
      const rows = process.stdout.rows ?? 24;
      const cols = ui.termWidth();
      const modalW = Math.min(92, Math.max(36, cols - 4));
      const maxRows = Math.max(3, rows - 11);
      return { rows, cols, modalW, maxRows };
    };

    const buildWrapped = (innerW: number) =>
      unwrapped.body.flatMap((line) =>
        ui.displayWidth(line) > innerW ? ui.wrapAnsiLine(line, innerW) : [line]
      );

    const paint = () => {
      const { rows, cols, modalW, maxRows } = getLayout();
      const lines = buildWrapped(modalW - 4);
      const maxOffset = Math.max(0, lines.length - maxRows);
      if (offset > maxOffset) offset = maxOffset;
      const slice = lines.slice(offset, offset + maxRows);
      const scrollTag = lines.length > maxRows ? ` (${offset + 1}-${offset + slice.length}/${lines.length})` : "";
      const modal = ui.renderTextModal({
        title: `${modalTitle}${scrollTag}`,
        bodyLines: slice,
        hint: "↑↓ / PgUp PgDn scroll · Enter / Esc tutup",
        width: modalW,
      });
      const box = inputBox("", 0, ui.inputHint(agent));
      screen.paint([ui.makeStatusBar(agent), ...box.lines], 1 + box.cursorLine, box.cursorCol);
      const topRow = Math.max(2, Math.floor((rows - modal.lines.length) / 2) + 1);
      const leftCol = Math.max(1, Math.floor((cols - modal.width) / 2) + 1);
      screen.drawOverlay(modal.lines, topRow, leftCol);
    };

    const prevOnLayout = screen.onLayout;
    const finish = () => {
      activePickerHandler = undefined;
      screen.onLayout = prevOnLayout;
      screen.invalidate();
      resolve();
    };

    screen.onLayout = paint;
    activePickerHandler = (_s, key) => {
      const { modalW, maxRows } = getLayout();
      const lines = buildWrapped(modalW - 4);
      const maxOffset = Math.max(0, lines.length - maxRows);
      if (key?.name === "up") {
        if (offset > 0) {
          offset--;
          paint();
        }
        return;
      }
      if (key?.name === "down") {
        if (offset < maxOffset) {
          offset++;
          paint();
        }
        return;
      }
      if (key?.name === "pageup") {
        offset = Math.max(0, offset - maxRows);
        paint();
        return;
      }
      if (key?.name === "pagedown") {
        offset = Math.min(maxOffset, offset + maxRows);
        paint();
        return;
      }
      finish();
    };

    paint();
  });
}

const TRANSIENT_SLASH = new Set([
  "/help",
  "/?",
  "/status",
  "/limits",
  "/usage",
  "/agents",
  "/skills",
  "/tools",
  "/mcp",
  "/history",
]);

const CHAT_OUTPUT_SLASH = new Set(["/search", "/browse"]);

async function runSlashInChat(line: string, agent: Agent, cfg: Config): Promise<SlashResult> {
  const cmd = line.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!screen.isActive) {
    return await handleSlash(line, agent, cfg);
  }
  if (CHAT_OUTPUT_SLASH.has(cmd)) {
    transientNotice = undefined;
    console.log(userBox(line));
    return await handleSlash(line, agent, cfg);
  }
  const captured: string[] = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...args: unknown[]) => {
    captured.push(args.map((a) => String(a)).join(" "));
  };
  console.error = (...args: unknown[]) => {
    captured.push(args.map((a) => String(a)).join(" "));
  };
  let result: SlashResult;
  try {
    result = await handleSlash(line, agent, cfg);
  } finally {
    console.log = origLog;
    console.error = origError;
  }
  if (captured.length > 0 && result === "continue") {
    if (TRANSIENT_SLASH.has(cmd) || captured.length > 1) {
      await showStickyOutput(agent, captured);
    } else {
      setNotice(captured[0]);
    }
  }
  return result;
}

function drawInput(
  agent: Agent,
  text: string,
  cursor: number,
  popup?: { items: ui.SlashCommandItem[]; index: number }
): void {
  const box = inputBox(text, cursor, transientNotice ?? ui.inputHint(agent));
  const rows = process.stdout.rows ?? 24;
  const maxPopupRows = Math.max(3, rows - box.lines.length - 5);
  const popupLines =
    popup && popup.items.length > 0
      ? ui.renderSlashPopup(popup.items, popup.index, Math.min(8, maxPopupRows))
      : [];
  screen.paint(
    [ui.makeStatusBar(agent), ...popupLines, ...box.lines],
    1 + popupLines.length + box.cursorLine,
    box.cursorCol
  );
}

/** Kotak pesan user di riwayat chat, gayanya mengikuti kotak input */
function userBox(text: string): string {
  const inner = Math.max(10, ui.termWidth() - 8);
  const lines = text
    .split(/\r?\n/)
    .flatMap((l) => wrapInput(l, inner))
    .map((l) => theme.text(l));
  return ui.box(lines, {
    title: `${theme.brand("❯")} ${theme.muted("you")}`,
    color: theme.border,
    width: inner,
  });
}

type SlashResult = "continue" | "exit" | "restart";

async function chatLoop(agent: Agent, cfg: Config, pendingPrompt?: string | null): Promise<"exit" | "restart"> {
  if (!input.isTTY) {
    const rl = readline.createInterface({ input, output });
    ui.printBanner(cfg, agent);
    const feed = async (line: string): Promise<SlashResult> => {
      if (line.startsWith("/")) return handleSlash(line, agent, cfg);
      await runTurn(agent, line);
      return "continue";
    };
    if (pendingPrompt) {
      const r = await feed(pendingPrompt);
      if (r === "exit" || r === "restart") return r;
    }
    for await (const raw of rl) {
      const line = raw.trim();
      if (!line) continue;
      const result = await feed(line);
      if (result === "exit" || result === "restart") return result;
    }
    return "exit";
  }

  // readline menangani editing/history, tapi tulisannya dibuang: layar digambar sendiri lewat paint()
  const sink = new Writable({
    write(_chunk, _enc, cb) {
      cb();
    },
  });
  const rl = readline.createInterface({ input, output: sink, terminal: true, completer: slashCompleter });

  let popupDismissed = false;
  let popupIndex = 0;
  let lastQuery = "";

  const currentPopup = (): { items: ui.SlashCommandItem[]; index: number } | undefined => undefined;

  const redraw = () => drawInput(agent, rl.line, rl.cursor, currentPopup());
  // resize: gambar ulang kotak dengan lebar/tinggi baru
  screen.onLayout = redraw;

  const replaceLine = (text: string) => {
    const orig = (rl as any)._ttyWriteOrig as (s: any, k: any) => void;
    orig.call(rl, null, { ctrl: true, name: "u" });
    if (text) orig.call(rl, text, {});
  };

  const origTtyWrite = (rl as any)._ttyWrite?.bind(rl);
  if (origTtyWrite) {
    (rl as any)._ttyWriteOrig = origTtyWrite;
    (rl as any)._ttyWrite = (s: any, key: readline.Key) => {
      if (activePickerHandler) {
        activePickerHandler(s, key);
        return;
      }
      if (key?.ctrl && key?.name === "p") {
        popupDismissed = false;
        transientNotice = undefined;
        void openCommandPalette(agent, cfg, (cmdLine) => {
          replaceLine(cmdLine);
          if (cmdLine === "/exit" || cmdLine === "/setup") {
            origTtyWrite(null, { name: "return" });
          }
        }).then(() => {
          redraw();
        });
        return;
      }
      const popup = currentPopup();
      if (popup && key) {
        if (key.name === "up") {
          popupIndex = (popupIndex - 1 + popup.items.length) % popup.items.length;
          redraw();
          return;
        }
        if (key.name === "down") {
          popupIndex = (popupIndex + 1) % popup.items.length;
          redraw();
          return;
        }
        if (key.name === "tab") {
          const picked = popup.items[popupIndex];
          if (picked) {
            replaceLine(picked.cmd + (picked.hasArgs ? " " : ""));
            popupDismissed = false;
            redraw();
          }
          return;
        }
        if (key.name === "escape") {
          popupDismissed = true;
          redraw();
          return;
        }
        if (key.name === "return" || key.name === "enter") {
          const picked = popup.items[popupIndex];
          if (picked && (picked.cmd === "/model" || picked.cmd === "/level")) {
            replaceLine("");
            popupDismissed = false;
            popupIndex = 0;
            void (picked.cmd === "/model" ? openModelPicker(agent, cfg) : openLevelPicker(agent, cfg)).then(() => {
              redraw();
            });
            return;
          }
          if (picked && rl.line.trim().toLowerCase() !== picked.cmd) {
            replaceLine(picked.cmd);
          }
          popupDismissed = false;
          origTtyWrite(s, key);
          redraw();
          return;
        }
      }

      if (s || key?.name === "backspace" || key?.name === "delete") {
        popupDismissed = false;
        transientNotice = undefined;
      }
      origTtyWrite(s, key);
      redraw();
    };
  }

  // Interface tidak punya event keypress: pakai decoder readline di stdin agar kotak ikut ter-update saat mengetik
  readline.emitKeypressEvents(input, rl);
  rl.on("SIGINT", () => {
    if (rl.line) {
      rl.write(null, { ctrl: true, name: "u" });
      popupDismissed = false;
      redraw();
      return;
    }
    screen.leave();
    realLog(chalk.dim("bye 👋"));
    rl.close();
    process.exit(0);
  });

  try {
    if (!screen.isActive) screen.enter();
    ui.printBanner(cfg, agent);
    if (pendingPrompt) {
      console.log(userBox(pendingPrompt));
      await runTurn(agent, pendingPrompt);
    }
    redraw();

    for await (const raw of rl) {
      const line = raw.trim();
      popupDismissed = false;
      popupIndex = 0;
      lastQuery = "";
      if (line) {
        if (line.startsWith("/")) {
          const result = await runSlashInChat(line, agent, cfg);
          if (result === "exit" || result === "restart") {
            screen.leave();
            return result;
          }
        } else {
          transientNotice = undefined;
          console.log(userBox(line));
          await runTurn(agent, line);
        }
      }
      redraw();
    }
    screen.leave();
    return "exit";
  } finally {
    rl.close();
  }
}

function formatTranscriptMarkdown(agent: Agent): string {
  const lines = [`# Nusa Forge Transcript (${agent.getModel()})`, ""];
  for (const m of agent.messagesList()) {
    const label = m.role.toUpperCase();
    lines.push(`## ${label}`, "");
    if (m.content) lines.push(m.content, "");
    if (m.tool_calls?.length) {
      lines.push("```json", JSON.stringify(m.tool_calls, null, 2), "```", "");
    }
  }
  return lines.join("\n");
}

async function handleSlash(line: string, agent: Agent, cfg: Config): Promise<SlashResult> {
  const match = line.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  const cmd = (match?.[1] ?? line).toLowerCase();
  const arg = (match?.[2] ?? "").trim();

  switch (cmd) {
    case "/help":
    case "/?":
      ui.printHelp();
      return "continue";

    case "/exit":
    case "/quit":
    case "/q":
      console.log(chalk.dim("bye 👋"));
      return "exit";

    case "/status":
      ui.printStatus(agent, cfg);
      return "continue";

    case "/limits":
      ui.printLimits(agent, cfg);
      return "continue";

    case "/limit": {
      const [kind, val] = arg.split(/\s+/);
      if (!kind || !val) {
        console.log(
          chalk.yellow("pakai: /limit context <tok> | /limit tokens <budget|off> | /limit iter <n>")
        );
        return "continue";
      }
      const k = kind.toLowerCase();
      if (val.toLowerCase() === "off" || val === "0") {
        if (k === "tokens" || k === "budget") {
          agent.setTokenBudget(undefined);
          console.log(chalk.green("✓") + " session token budget: unlimited");
        } else if (k === "context" || k === "ctx") {
          agent.setContextLimit(undefined);
          console.log(chalk.green("✓") + ` context limit kembali ke auto (${ui.fmtNum(agent.getContextLimit())})`);
        } else {
          console.log(chalk.yellow("jenis limit tidak dikenal"));
        }
        return "continue";
      }
      const n = Number(val);
      if (!Number.isFinite(n) || n < 1) {
        console.log(chalk.yellow("nilai harus angka positif"));
        return "continue";
      }
      if (k === "context" || k === "ctx") {
        agent.setContextLimit(Math.floor(n));
        console.log(`${chalk.green("✓")} context limit → ${chalk.cyan(ui.fmtNum(agent.getContextLimit()))} tok`);
      } else if (k === "tokens" || k === "budget") {
        agent.setTokenBudget(Math.floor(n));
        console.log(`${chalk.green("✓")} session token budget → ${theme.gold(ui.fmtNum(Math.floor(n)))} tok`);
      } else if (k === "iter" || k === "iterations") {
        agent.setMaxIterations(Math.floor(n));
        console.log(`${chalk.green("✓")} max iterations → ${chalk.cyan(agent.getMaxIterations())}`);
      } else {
        console.log(chalk.yellow("pakai: /limit context <tok> | /limit tokens <budget|off> | /limit iter <n>"));
      }
      return "continue";
    }

    case "/usage":
      if (arg.toLowerCase() === "reset") {
        agent.resetUsage();
        console.log(chalk.dim("✓ statistik usage di-reset"));
      } else {
        ui.printUsage(agent);
      }
      return "continue";

    case "/compact": {
      const n = arg ? Number(arg) : 3;
      if (!Number.isFinite(n) || n < 1) {
        console.log(chalk.yellow("pakai: /compact [jumlah_turn] (contoh: /compact 3)"));
        return "continue";
      }
      const { removed, kept } = agent.compactHistory(Math.floor(n));
      console.log(
        removed > 0
          ? `${chalk.green("✓")} history dipadatkan: ${removed} pesan dihapus, ${kept} pesan tersisa`
          : chalk.dim("✓ history sudah ringkas")
      );
      return "continue";
    }

    case "/clear":
      agent.clearHistory();
      console.log(chalk.dim("✓ history dibersihkan"));
      return "continue";

    case "/model":
      if (!arg) {
        if (input.isTTY && screen.isActive) {
          await openModelPicker(agent, cfg);
        } else {
          console.log(`model: ${theme.gold(agent.getModel())} · level: ${theme.accent(agent.getModelLevel())}`);
        }
      } else if (isModelLevel(arg)) {
        agent.setModelLevel(arg);
        cfg.modelLevel = arg;
        updateConfig({ modelLevel: arg });
        console.log(`level → ${theme.accent(arg)}`);
      } else if (
        arg.startsWith("low ") ||
        arg.startsWith("medium ") ||
        arg.startsWith("high ")
      ) {
        const [lvl, ...rest] = arg.split(/\s+/);
        const nextModel = rest.join(" ");
        agent.setModelLevel(lvl as ModelLevel);
        agent.setModel(nextModel);
        cfg.modelLevel = lvl as ModelLevel;
        cfg.model = nextModel;
        updateConfig({ modelLevel: cfg.modelLevel, model: nextModel });
        console.log(`model → ${theme.gold(agent.getModel())} · level ${theme.accent(lvl)}`);
      } else {
        agent.setModel(arg);
        cfg.model = arg;
        updateConfig({ model: arg });
        console.log(`model → ${theme.gold(arg)}`);
      }
      return "continue";

    case "/level":
      if (!arg) {
        if (input.isTTY && screen.isActive) {
          await openLevelPicker(agent, cfg);
        } else {
          console.log(`level: ${theme.accent(agent.getModelLevel())} ${chalk.dim("(low|medium|high)")}`);
        }
      } else if (isModelLevel(arg)) {
        agent.setModelLevel(arg);
        cfg.modelLevel = arg;
        updateConfig({ modelLevel: arg });
        console.log(`${chalk.green("✓")} level → ${theme.accent(arg)}`);
      } else {
        console.log(chalk.yellow("pakai: /level low|medium|high"));
      }
      return "continue";

    case "/mcp": {
      const parts = arg.split(/\s+/).filter(Boolean);
      const sub = (parts[0] ?? "").toLowerCase();

      if (!sub || sub === "list") {
        ui.printMcp(agent, mcpConfigPath());
        return "continue";
      }

      if (sub === "reload") {
        const sp = ui.spinner("menghubungkan ulang MCP servers…");
        const statuses = await agent.reloadMcp();
        sp.stop();
        const ok = statuses.filter((s) => s.status === "connected").length;
        console.log(`${chalk.green("✓")} MCP reload: ${ok}/${statuses.length} terhubung (${agent.mcpToolCount()} tools)`);
        ui.printMcp(agent, mcpConfigPath());
        return "continue";
      }

      if (sub === "add") {
        const name = parts[1];
        const target = parts[2];
        if (!name || !target) {
          console.log(chalk.yellow("pakai: /mcp add <nama> <command> [args...] atau /mcp add <nama> <https://url>"));
          return "continue";
        }
        const isUrl = /^https?:\/\//i.test(target);
        const entry = isUrl
          ? { url: target }
          : { command: target, args: parts.slice(3) };
        const file = saveGlobalMcpServer(name, entry);
        console.log(`${chalk.green("✓")} server MCP ${chalk.cyan(name)} disimpan ke ${chalk.dim(file)}`);
        const sp = ui.spinner(`menghubungkan ${name}…`);
        await agent.reloadMcp();
        sp.stop();
        ui.printMcp(agent, mcpConfigPath());
        return "continue";
      }

      if (sub === "remove" || sub === "rm" || sub === "delete") {
        const name = parts[1];
        if (!name) {
          console.log(chalk.yellow("pakai: /mcp remove <nama>"));
          return "continue";
        }
        const removed = removeGlobalMcpServer(name);
        if (!removed) {
          console.log(chalk.yellow(`server '${name}' tidak ditemukan di ${mcpConfigPath()}`));
          return "continue";
        }
        await agent.reloadMcp();
        console.log(`${chalk.green("✓")} server MCP ${chalk.cyan(name)} dihapus`);
        return "continue";
      }

      if (sub === "enable" || sub === "disable") {
        const name = parts[1];
        if (!name) {
          console.log(chalk.yellow(`pakai: /mcp ${sub} <nama>`));
          return "continue";
        }
        const ok = setGlobalMcpServerDisabled(name, sub === "disable");
        if (!ok) {
          console.log(chalk.yellow(`server '${name}' tidak ditemukan di ${mcpConfigPath()}`));
          return "continue";
        }
        await agent.reloadMcp();
        console.log(`${chalk.green("✓")} server MCP ${chalk.cyan(name)} ${sub === "disable" ? "dinonaktifkan" : "diaktifkan"}`);
        return "continue";
      }

      console.log(chalk.yellow("pakai: /mcp [list | add <nama> <cmd|url> | remove <nama> | enable <nama> | disable <nama> | reload]"));
      return "continue";
    }

    case "/skill":
    case "/skills": {
      const found = listSkills(process.cwd());
      const active = new Set(agent.skillNames());
      if (!arg) {
        if (found.length === 0) {
          console.log(chalk.dim("belum ada skill. Buat dengan: /skill add <nama>"));
          return "continue";
        }
        const body = found.map(
          (s) =>
            `${active.has(s.name) ? chalk.green("●") : chalk.dim("○")} ${chalk.cyan.bold(s.name.padEnd(18))}${chalk.dim(s.description)}`
        );
        console.log(ui.box(body, { title: theme.title("◆ Skills"), fullWidth: true, color: theme.border }));
        console.log(chalk.dim("  /skill <nama> untuk muat · /skills reload · /skill add <nama>"));
        return "continue";
      }
      if (arg === "reload") {
        for (const name of found.map((s) => s.name)) {
          const skill = readSkill(process.cwd(), name);
          if (skill) agent.addSkill(skill.name, readFileSync(skill.file, "utf8"));
        }
        console.log(`${chalk.green("✓")} ${found.length} skill dimuat`);
        return "continue";
      }
      if (arg.startsWith("install ") || arg.startsWith("add ")) {
        const isInstall = arg.startsWith("install ");
        const target = (isInstall ? arg.slice(8) : arg.slice(4)).trim();
        const looksExternal = isInstall || /[\\/:.]/.test(target);
        if (looksExternal) {
          const sp = ui.spinner(`memasang skill dari ${target}…`);
          try {
            const installed = await installExternalSkill(process.cwd(), target);
            sp.stop();
            for (const s of installed) {
              agent.addSkill(s.name, readFileSync(s.file, "utf8"));
            }
            const names = installed.map((s) => chalk.cyan(s.name)).join(", ");
            console.log(`${chalk.green("✓")} ${installed.length} skill terpasang & dimuat: ${names}`);
          } catch (e: any) {
            sp.stop();
            console.log(`${chalk.red("error:")} ${e.message}`);
          }
          return "continue";
        }
        try {
          const created = createSkill(process.cwd(), target);
          console.log(`${chalk.green("✓")} skill dibuat → ${chalk.cyan(created.file)}`);
          console.log(chalk.dim("  edit file itu, lalu /skill " + target));
        } catch (e: any) {
          console.log(`${chalk.red("error:")} ${e.message}`);
        }
        return "continue";
      }
      const skill = readSkill(process.cwd(), arg);
      if (!skill) {
        console.log(chalk.yellow(`skill '${arg}' tidak ditemukan. Lihat /skills`));
        return "continue";
      }
      const added = agent.addSkill(skill.name, readFileSync(skill.file, "utf8"));
      console.log(
        added
          ? `${chalk.green("✓")} skill ${chalk.cyan(skill.name)} dimuat ke system prompt`
          : chalk.dim(`skill ${skill.name} sudah dimuat`)
      );
      return "continue";
    }

    case "/system":
      if (!arg) {
        if (input.isTTY && screen.isActive) {
          await openSystemPromptEditor(agent, cfg);
        } else {
          const s = agent.systemPrompt();
          console.log(s ? `system: ${chalk.dim(s)}` : "(system prompt kosong)");
        }
      } else {
        agent.setSystemPrompt(arg);
        cfg.systemPrompt = arg;
        updateConfig({ systemPrompt: arg });
        console.log(chalk.green("✓") + " system prompt diperbarui");
      }
      return "continue";

    case "/shell": {
      const sub = arg.toLowerCase();
      if (!sub) {
        console.log(
          `shell: ${agent.allowShell() ? chalk.green.bold("● enabled") : chalk.dim("○ disabled")}`
        );
      } else if (sub === "on" || sub === "enable" || sub === "1") {
        agent.setAllowShell(true);
        console.log(`${chalk.green("✓")} shell tool ${chalk.green.bold("enabled")}`);
      } else if (sub === "off" || sub === "disable" || sub === "0") {
        agent.setAllowShell(false);
        console.log(`${chalk.green("✓")} shell tool ${chalk.dim("disabled")}`);
      } else {
        console.log(chalk.yellow("pakai: /shell on | /shell off"));
      }
      return "continue";
    }

    case "/tools":
      ui.printTools(agent);
      return "continue";

    case "/agents": {
      if (arg.startsWith("cancel ")) {
        const name = arg.slice(7).trim();
        const msg = activeOrchestrator?.cancel(name) ?? "error: orchestrator belum aktif";
        console.log(msg.startsWith("error") ? chalk.yellow(msg) : chalk.green("✓") + " " + msg);
        return "continue";
      }
      const defs = listAgents(process.cwd());
      const spawned = agent.subagents();
      const lines: string[] = [];
      if (defs.length === 0) {
        lines.push(chalk.dim("belum ada definisi. Buat .nusa-forge/agents/<nama>.md"));
      } else {
        for (const d of defs) {
          lines.push(`${chalk.cyan.bold(d.name.padEnd(16))}${chalk.dim(d.description)}`);
        }
      }
      if (spawned.length > 0) {
        lines.push("");
        lines.push(chalk.dim("subagent sesi ini:"));
        for (const s of spawned) {
          lines.push(`${chalk.dim(s.status.padEnd(10))} ${chalk.cyan(s.name)} ${chalk.dim(s.description)}`);
        }
      }
      console.log(ui.box(lines, { title: theme.title("◆ Agents"), fullWidth: true, color: theme.border }));
      return "continue";
    }

    case "/history":
      ui.printHistory(agent);
      return "continue";

    case "/save": {
      const file = arg || "transcript.json";
      try {
        mkdirSync(dirname(file), { recursive: true });
        const content = file.toLowerCase().endsWith(".md")
          ? formatTranscriptMarkdown(agent)
          : JSON.stringify(agent.messagesList(), null, 2);
        writeFileSync(file, content, "utf8");
        console.log(`${chalk.green("✓")} saved → ${chalk.cyan(file)}`);
      } catch (e: any) {
        console.error(`${chalk.red("error:")} gagal simpan ${file}: ${e.message}`);
      }
      return "continue";
    }

    case "/setup":
      return "restart";

    case "/tls": {
      const sub = arg.trim().toLowerCase();
      if (!sub) {
        const st = getTlsRuntime();
        console.log(
          `tls: ${st.insecure ? chalk.yellow("insecure (skip verify)") : chalk.green("strict")}` +
            (st.caFile ? chalk.dim(` · ca: ${st.caFile}`) : "")
        );
        return "continue";
      }
      if (sub === "on" || sub === "insecure") {
        cfg.tlsInsecure = true;
        updateConfig({ tlsInsecure: true });
        setTlsRuntime({ insecure: true });
        console.log(`${chalk.yellow("⚠")} tls verification → ${chalk.yellow("off (insecure)")}`);
        return "continue";
      }
      if (sub === "off" || sub === "strict") {
        cfg.tlsInsecure = false;
        updateConfig({ tlsInsecure: false });
        setTlsRuntime({ insecure: false });
        console.log(`${chalk.green("✓")} tls verification → ${chalk.green("strict")}`);
        return "continue";
      }
      if (sub.startsWith("ca ")) {
        const caPath = arg.slice(3).trim();
        if (!caPath || caPath === "clear" || caPath === "off") {
          cfg.tlsCaFile = undefined;
          updateConfig({ tlsCaFile: undefined });
          setTlsRuntime({ caFile: undefined });
          console.log(chalk.dim("✓ custom CA cert dihapus"));
        } else {
          cfg.tlsCaFile = caPath;
          updateConfig({ tlsCaFile: caPath });
          setTlsRuntime({ caFile: caPath });
          console.log(`${chalk.green("✓")} custom CA cert → ${chalk.cyan(caPath)}`);
        }
        return "continue";
      }
      console.log(`gunakan: ${chalk.cyan("/tls [on|off|ca <path-pem>|ca clear]")}`);
      return "continue";
    }

    case "/search": {
      if (!arg) {
        console.log(`${chalk.dim("contoh:")} ${chalk.cyan("/search bun typescript tutorial")}`);
        return "continue";
      }
      const sp = ui.spinner(`mencari "${arg}"…`);
      try {
        const hits = await searchWeb(arg, { limit: 8 });
        sp.stop();
        console.log(ui.hr(`${theme.diamondEmber} ${theme.title("Web Search")}`));
        console.log(ui.formatMarkdown(formatSearchHits(arg, hits)));
        console.log();
      } catch (e: any) {
        sp.stop();
        console.log(`${chalk.red("error:")} ${e.message}`);
      }
      return "continue";
    }

    case "/browse": {
      if (!arg) {
        console.log(`${chalk.dim("contoh:")} ${chalk.cyan("/browse https://bun.sh/docs")}`);
        return "continue";
      }
      const target = /^https?:\/\//i.test(arg) ? arg : `https://${arg}`;
      const sp = ui.spinner(`membuka ${target}…`);
      try {
        const page = await fetchWebPage(target, { includeLinks: true });
        sp.stop();
        console.log(ui.hr(`${theme.diamondEmber} ${theme.title("Web Browse")}`));
        console.log(ui.formatMarkdown(formatWebPage(page)));
        console.log();
      } catch (e: any) {
        sp.stop();
        console.log(`${chalk.red("error:")} ${e.message}`);
      }
      return "continue";
    }

    case "/multi":
      if (input.isTTY && screen.isActive) {
        await openMultiAgentWizard(agent, cfg);
      } else {
        console.log(chalk.dim("gunakan: /discuss <topik> atau /team <model1: tugas1 | model2: tugas2>"));
      }
      return "continue";

    case "/discuss": {
      if (!arg) {
        if (input.isTTY && screen.isActive) {
          await openMultiAgentWizard(agent, cfg, "discuss");
          return "continue";
        }
        console.log(
          `${chalk.dim("contoh:")} ${chalk.cyan("/discuss arsitektur auth JWT vs session")}`
        );
        console.log(
          `${chalk.dim("atau:")}   ${chalk.cyan("/discuss planner,reviewer | review keamanan API")}`
        );
        return "continue";
      }
      const orch = activeOrchestrator ?? wireOrchestrator(agent, cfg);
      let participants: Array<{ name: string; role?: string; model?: string }> = [
        { name: "planner", role: "Perancang arsitektur & solusi" },
        { name: "reviewer", role: "Peninjau risiko, edge case & kualitas" },
      ];
      let topic = arg;
      if (arg.includes("|")) {
        const [left, ...rest] = arg.split("|");
        const names = left
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const right = rest.join("|").trim();
        if (names.length >= 2 && right) {
          participants = names.map((name) => ({
            name,
            model: readAgent(process.cwd(), name) ? undefined : name,
          }));
          topic = right;
        }
      }
      const sp = ui.spinner(`diskusi multi-agent (${participants.map((p) => p.name).join(", ")})…`);
      try {
        const out = await orch.discuss({ topic, participants, rounds: 2 }, agent, undefined, (ev) =>
          sp.log(ev.split("\n")[0])
        );
        sp.stop();
        console.log(ui.formatMarkdown(out));
      } catch (e: any) {
        sp.stop();
        console.log(`${chalk.red("error:")} ${e.message}`);
      }
      return "continue";
    }

    case "/team": {
      if (!arg) {
        if (input.isTTY && screen.isActive) {
          await openMultiAgentWizard(agent, cfg, "tasks");
          return "continue";
        }
        console.log(
          `${chalk.dim("contoh:")} ${chalk.cyan("/team planner: rancang skema DB | reviewer: audit keamanan endpoint")}`
        );
        return "continue";
      }
      const segments = arg
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean);
      const tasks = segments
        .map((seg) => {
          const idx = seg.indexOf(":");
          if (idx <= 0) return undefined;
          const name = seg.slice(0, idx).trim();
          const task = seg.slice(idx + 1).trim();
          return name && task
            ? { name, task, model: readAgent(process.cwd(), name) ? undefined : name }
            : undefined;
        })
        .filter((t): t is { name: string; task: string; model: string | undefined } => Boolean(t));

      if (tasks.length === 0) {
        console.log(
          `${chalk.yellow("⚠")} format salah. Gunakan: ${chalk.cyan("/team nama1: tugas1 | nama2: tugas2")}`
        );
        return "continue";
      }

      const orch = activeOrchestrator ?? wireOrchestrator(agent, cfg);
      const sp = ui.spinner(`menjalankan ${tasks.length} agen paralel…`);
      try {
        const out = await orch.teamTasks({ tasks }, agent, undefined, (ev) => sp.log(ev));
        sp.stop();
        console.log(ui.formatMarkdown(out));
      } catch (e: any) {
        sp.stop();
        console.log(`${chalk.red("error:")} ${e.message}`);
      }
      return "continue";
    }

    case "/update": {
      const checkOnly = arg === "--check" || arg === "check";
      const sp = ui.spinner("cek versi terbaru…");
      const res = await checkForUpdate(ui.VERSION);
      sp.stop();
      if (res.error) {
        console.log(`${chalk.red("error:")} ${res.error}`);
        return "continue";
      }
      if (!res.available) {
        console.log(`${chalk.green("✓")} sudah versi terbaru (v${res.current})`);
        return "continue";
      }
      console.log(`versi terbaru ${theme.gold(res.latest)} ${chalk.dim(`(sekarang v${res.current})`)}`);
      if (checkOnly) {
        console.log(chalk.dim("jalankan: nusa-forge update"));
        return "continue";
      }
      // stdio dibuang supaya output bun tidak merusak layar tetap
      const r = await installUpdate({ stdio: "ignore" });
      console.log(
        r.ok
          ? `${chalk.green("✓")} terpasang v${res.latest}. restart nusa-forge.`
          : chalk.red("✗ gagal memasang update")
      );
      return "continue";
    }

    default: {
      const hint = suggestSlash(cmd);
      const suggestMsg = hint ? ` (mungkin ${chalk.cyan(hint)}?)` : "";
      console.log(
        `${chalk.yellow("⚠")} unknown command ${chalk.red(cmd)}${suggestMsg} ${chalk.dim("·")} coba ${chalk.cyan("/help")}`
      );
      return "continue";
    }
  }
}

function applyCliOverrides(cfg: Config, args: ParsedArgs): Config {
  if (args.model) cfg.model = args.model;
  if (args.level) cfg.modelLevel = args.level;
  if (args.baseUrl) cfg.baseUrl = args.baseUrl;
  if (args.allowShell) cfg.allowShell = true;
  if (args.maxIterations) cfg.maxIterations = args.maxIterations;
  return cfg;
}

/** Muat skill dari flag CLI ke agent, laporkan yang gagal */
function loadSkills(agent: Agent, names: string[]): void {
  for (const name of names) {
    const skill = readSkill(process.cwd(), name);
    if (!skill) {
      console.error(chalk.yellow(`⚠ skill '${name}' tidak ditemukan (lihat /skills)`));
      continue;
    }
    agent.addSkill(skill.name, readFileSync(skill.file, "utf8"));
  }
}

/** Orchestrator aktif; dipakai slash command untuk membatalkan subagent */
let activeOrchestrator: Orchestrator | undefined;

/** Sambungkan orchestrator subagent; definisi dibaca dari workspace (.nusa-forge/agents, agents/) */
function wireOrchestrator(agent: Agent, cfg: Config): Orchestrator {
  const orch = new Orchestrator(cfg, process.cwd());
  agent.attachOrchestrator(orch);
  activeOrchestrator = orch;
  return orch;
}

/** `nusa-forge update [--check]`: cek npm lalu pasang global lewat bun. */
async function runUpdate(checkOnly: boolean): Promise<void> {
  const res = await checkForUpdate(ui.VERSION);
  if (res.error) {
    console.error(chalk.red("error:"), `gagal cek versi terbaru: ${res.error}`);
    process.exit(1);
  }
  if (!res.available) {
    console.log(`${chalk.green("✓")} sudah versi terbaru (v${res.current})`);
    return;
  }
  console.log(`versi terbaru ${theme.gold(res.latest)} ${chalk.dim(`(sekarang v${res.current})`)}`);
  if (checkOnly) {
    console.log(chalk.dim("jalankan tanpa --check untuk memasang"));
    return;
  }
  console.log(chalk.dim("bun add -g nusaforge@latest"));
  const r = await installUpdate();
  if (!r.ok) {
    console.error(chalk.red("✗"), "gagal memasang update");
    process.exit(1);
  }
  console.log(`${chalk.green("✓")} terpasang v${res.latest}. jalankan ulang nusa-forge.`);
}

/** Auto-setup: hanya kalau config file BELUM ADA */
async function ensureConfigured(args: ParsedArgs, cfg: Config): Promise<Config> {
  const needsSetup = !configExists() || !cfg.apiKey;
  if (needsSetup && !args.noSetup) {
    await runSetup(cfg);
    return applyCliOverrides(loadConfig(), args);
  }
  return cfg;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  // `setup` selalu jalankan wizard
  if (args.command === "setup") {
    await runSetup(loadConfig());
    return;
  }

  if (args.command === "update") {
    await runUpdate(args.checkOnly ?? false);
    return;
  }

  let cfg = applyCliOverrides(loadConfig(), args);

  if (args.command === "info") {
    cmdInfo(cfg);
    return;
  }

  // auto-setup untuk chat/run
  cfg = await ensureConfigured(args, cfg);

  let agent = new Agent(cfg);
  wireOrchestrator(agent, cfg);
  if (args.system) agent.setSystemPrompt(args.system);
  loadSkills(agent, args.skill ?? []);
  if (args.command === "run") {
    await agent.initMcp();
  } else {
    mcpReadyPromise = agent.initMcp();
  }
  void agent.loadModelCatalog();

  // sesi agent selalu mulai dari layar kosong, termasuk scrollback
  ui.clearScreen();

  if (args.command === "run") {
    if (args.prompt.length === 0) {
      console.error('error: prompt kosong. Contoh: nusa-forge run "halo"');
      await agent.closeMcp();
      process.exit(1);
    }
    const sp = ui.spinner("thinking…");
    let started = false;
    try {
      const out = await agent.run(
        args.prompt.join(" "),
        (logLine) => sp.log(logLine),
        undefined,
        (chunk) => {
          if (!started) {
            started = true;
            sp.stop();
          }
          process.stdout.write(chunk);
        }
      );
      sp.stop();
      if (started) {
        console.log();
      } else {
        console.log(process.stdout.isTTY ? ui.formatMarkdown(out) : out);
      }
      console.error(ui.formatUsageLine(agent));
      await agent.closeMcp();
    } catch (e: any) {
      sp.stop();
      if (started) console.log();
      console.error(chalk.red("error:"), e.message);
      await agent.closeMcp();
      process.exit(1);
    }
    return;
  }

  // chat mode
  process.on("SIGINT", () => {
    screen.leave();
    realLog("\n" + chalk.dim("bye 👋"));
    void agent.closeMcp().finally(() => process.exit(0));
  });

  const pendingPrompt = args.prompt.length > 0 ? args.prompt.join(" ") : null;

  while (true) {
    const res = await chatLoop(agent, cfg, pendingPrompt);
    if (res === "exit") {
      await agent.closeMcp();
      return;
    }

    // `/setup`: jalankan wizard ulang lalu restart sesi chat
    await agent.closeMcp();
    await runSetup(loadConfig());
    cfg = applyCliOverrides(loadConfig(), args);
    agent = new Agent(cfg);
    wireOrchestrator(agent, cfg);
    if (args.system) agent.setSystemPrompt(args.system);
    loadSkills(agent, args.skill ?? []);
    mcpReadyPromise = agent.initMcp();
    void agent.loadModelCatalog();
  }
}

main().catch((e) => {
  screen.leave();
  console.error(chalk.red("fatal:"), e.message ?? e);
  process.exit(1);
});
