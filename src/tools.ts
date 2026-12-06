import { readFile, writeFile, readdir, mkdir, stat } from "node:fs/promises";
import { resolve, dirname, relative } from "node:path";
import { spawn } from "node:child_process";
import type { McpManager } from "./mcp";

const MAX_READ_BYTES = 512 * 1024;
const MAX_READ_LINES = 350;
const MAX_GREP_BYTES = 256 * 1024;
const MAX_SHELL_OUTPUT = 64 * 1024;
const SHELL_TIMEOUT_MS = 30_000;

const IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".turbo",
  "coverage",
  "target",
  "__pycache__",
]);

export interface ToolRegistryOptions {
  cwd: string;
  allowShell: boolean;
}

export interface SpawnRequest {
  description: string;
  prompt: string;
  agent?: string;
  background?: boolean;
  fork?: boolean;
}

/** Jembatan ke orchestrator, disuntik supaya tools tidak mengimpor Agent (hindari siklus) */
export interface AgentBridge {
  task(req: SpawnRequest): Promise<string>;
  send(to: string, message: string): string;
  cancel(to: string): string;
  list(): Array<{ name: string; description: string; status: string; report?: string }>;
}

const BRIDGE_TOOLS = ["task", "send_message", "cancel_agent", "list_agents"] as const;

export class ToolRegistry {
  private opts: ToolRegistryOptions;
  private mcp?: McpManager;
  private bridge?: AgentBridge;
  private allowed?: ReadonlySet<string>;

  constructor(opts: ToolRegistryOptions) {
    this.opts = opts;
  }

  setMcpManager(mcp?: McpManager): void {
    this.mcp = mcp;
  }

  setBridge(bridge?: AgentBridge): void {
    this.bridge = bridge;
  }

  /** Batasi tool yang tersedia; undefined berarti semua tool default */
  setAllowedTools(names?: Iterable<string>): void {
    this.allowed = names ? new Set(names) : undefined;
  }

  bridgeList(): Array<{ name: string; description: string; status: string; report?: string }> {
    return this.bridge?.list() ?? [];
  }

  private permits(name: string): boolean {
    return !this.allowed || this.allowed.has(name);
  }

  names(): string[] {
    const v = ["read_file", "edit_file", "write_file", "list_dir", "find_files", "grep"];
    if (this.opts.allowShell) v.push("shell");
    if (this.mcp) {
      for (const t of this.mcp.getTools()) v.push(t.fnName);
    }
    if (this.bridge) v.push(...BRIDGE_TOOLS);
    return v.filter((n) => this.permits(n));
  }

  setAllowShell(enabled: boolean): void {
    this.opts.allowShell = enabled;
  }

  describe(): Array<{ name: string; description: string }> {
    return (this.schemas() as Array<{ function: { name: string; description: string } }>).map(
      (s) => ({
        name: s.function.name,
        description: s.function.description,
      })
    );
  }

  schemas(): unknown[] {
    const tools: unknown[] = [
      {
        type: "function",
        function: {
          name: "read_file",
          description: "Read a text file with line numbers (supports optional start_line and end_line).",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string" },
              start_line: { type: "integer", description: "1-indexed start line" },
              end_line: { type: "integer", description: "1-indexed end line" },
            },
            required: ["path"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "edit_file",
          description: "Surgically replace exact text in an existing file.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string" },
              old_text: { type: "string", description: "Exact snippet to find and replace" },
              new_text: { type: "string", description: "Replacement text" },
              replace_all: { type: "boolean", description: "Replace all occurrences (default false)" },
            },
            required: ["path", "old_text", "new_text"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "write_file",
          description: "Create or overwrite a file with full content.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string" },
              content: { type: "string" },
            },
            required: ["path", "content"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "list_dir",
          description: "List directory entries (defaults to cwd).",
          parameters: {
            type: "object",
            properties: { path: { type: "string" } },
          },
        },
      },
      {
        type: "function",
        function: {
          name: "find_files",
          description: "Recursively find files in workspace (skips node_modules, .git, dist).",
          parameters: {
            type: "object",
            properties: {
              dir: { type: "string", description: "Directory to search (default '.')" },
              pattern: { type: "string", description: "Substring or * wildcard filter on relative path" },
              max_results: { type: "integer", description: "Max files to return (default 200)" },
            },
          },
        },
      },
      {
        type: "function",
        function: {
          name: "grep",
          description: "Search text or regex across files in workspace.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              dir: { type: "string", description: "Directory to search (default '.')" },
              regex: { type: "boolean", description: "Treat query as regex (default false)" },
              case_sensitive: { type: "boolean", description: "Case-sensitive search (default false)" },
              max_matches: { type: "integer", description: "Max matches to return (default 80)" },
            },
            required: ["query"],
          },
        },
      },
    ];
    if (this.opts.allowShell) {
      tools.push({
        type: "function",
        function: {
          name: "shell",
          description: "Run a shell command in cwd (tests, build, git, etc.).",
          parameters: {
            type: "object",
            properties: { cmd: { type: "string" } },
            required: ["cmd"],
          },
        },
      });
    }
    if (this.mcp) {
      for (const t of this.mcp.getTools()) {
        tools.push({
          type: "function",
          function: {
            name: t.fnName,
            description: t.description,
            parameters: t.parameters,
          },
        });
      }
    }
    if (this.bridge) {
      tools.push({
        type: "function",
        function: {
          name: "task",
          description:
            "Delegate a self-contained job to a subagent. Set background=true to keep working while it runs.",
          parameters: {
            type: "object",
            properties: {
              description: { type: "string", description: "Short label for the subagent" },
              prompt: { type: "string", description: "Full instructions and context for the subagent" },
              agent: {
                type: "string",
                description: "Agent definition name from .nusa-forge/agents/<name>.md",
              },
              background: { type: "boolean", description: "Run without waiting (default false)" },
              fork: { type: "boolean", description: "Inherit the parent's message history" },
            },
            required: ["description", "prompt"],
          },
        },
      });
      tools.push({
        type: "function",
        function: {
          name: "send_message",
          description: "Queue a message to a running background subagent.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string", description: "Subagent name" },
              message: { type: "string" },
            },
            required: ["to", "message"],
          },
        },
      });
      tools.push({
        type: "function",
        function: {
          name: "cancel_agent",
          description: "Stop a running subagent.",
          parameters: {
            type: "object",
            properties: { to: { type: "string", description: "Subagent name" } },
            required: ["to"],
          },
        },
      });
      tools.push({
        type: "function",
        function: {
          name: "list_agents",
          description: "List subagents spawned in this session with their status.",
          parameters: { type: "object", properties: {} },
        },
      });
    }
    return tools.filter((t) => this.permits((t as { function: { name: string } }).function.name));
  }

  async execute(name: string, argsJson: string, signal?: AbortSignal): Promise<string> {
    if (!this.permits(name)) return `unknown tool: ${name}`;
    let args: Record<string, unknown> = {};
    if (argsJson && argsJson.trim() !== "") {
      try {
        const parsed = JSON.parse(argsJson);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return "error: tool arguments must be a JSON object";
        }
        args = parsed as Record<string, unknown>;
      } catch (e: any) {
        return `error: invalid JSON arguments: ${e.message}`;
      }
    }

    try {
      switch (name) {
        case "read_file":
          return await this.execReadFile(args);
        case "edit_file":
          return await this.execEditFile(args);
        case "write_file":
          return await this.execWriteFile(args);
        case "list_dir":
          return await this.execListDir(args);
        case "find_files":
          return await this.execFindFiles(args);
        case "grep":
          return await this.execGrep(args);
        case "shell": {
          if (!this.opts.allowShell) return "shell tool disabled";
          if (typeof args.cmd !== "string" || !args.cmd.trim()) {
            return "error: 'cmd' must be a non-empty string";
          }
          return await runShell(args.cmd, this.opts.cwd, signal);
        }
        case "task": {
          if (!this.bridge) return "task tool unavailable";
          if (typeof args.description !== "string" || !args.description.trim()) {
            return "error: 'description' must be a non-empty string";
          }
          if (typeof args.prompt !== "string" || !args.prompt.trim()) {
            return "error: 'prompt' must be a non-empty string";
          }
          return await this.bridge.task({
            description: args.description,
            prompt: args.prompt,
            agent: typeof args.agent === "string" ? args.agent : undefined,
            background: args.background === true,
            fork: args.fork === true,
          });
        }
        case "send_message": {
          if (!this.bridge) return "send_message tool unavailable";
          if (typeof args.to !== "string" || typeof args.message !== "string") {
            return "error: 'to' and 'message' are required";
          }
          return this.bridge.send(args.to, args.message);
        }
        case "cancel_agent": {
          if (!this.bridge) return "cancel_agent tool unavailable";
          if (typeof args.to !== "string") return "error: 'to' is required";
          return this.bridge.cancel(args.to);
        }
        case "list_agents": {
          if (!this.bridge) return "list_agents tool unavailable";
          const items = this.bridge.list();
          return items.length > 0
            ? items.map((i) => `- ${i.name} [${i.status}] ${i.description}`).join("\n")
            : "(no subagents yet)";
        }
        default:
          if (this.mcp?.hasTool(name)) {
            return await this.mcp.callTool(name, args);
          }
          return `unknown tool: ${name}`;
      }
    } catch (e: any) {
      return `error: ${e.message}`;
    }
  }

  private async execReadFile(args: Record<string, unknown>): Promise<string> {
    if (typeof args.path !== "string" || !args.path.trim()) {
      return "error: 'path' must be a non-empty string";
    }
    const full = resolve(this.opts.cwd, args.path);
    const info = await stat(full);
    if (info.isDirectory()) return `error: '${args.path}' is a directory`;
    if (info.size > MAX_READ_BYTES) {
      return `error: file too large (${info.size} bytes, limit ${MAX_READ_BYTES})`;
    }

    const raw = await readFile(full, "utf8");
    const lines = raw.split(/\r?\n/);
    const total = lines.length;
    const start =
      typeof args.start_line === "number" && Number.isFinite(args.start_line)
        ? Math.max(1, Math.floor(args.start_line))
        : 1;
    const reqEnd =
      typeof args.end_line === "number" && Number.isFinite(args.end_line)
        ? Math.min(total, Math.floor(args.end_line))
        : total;
    const end = Math.min(reqEnd, start + MAX_READ_LINES - 1);

    if (start > total) {
      return `error: start_line (${start}) exceeds total lines (${total})`;
    }

    const pad = String(end).length;
    const slice = lines
      .slice(start - 1, end)
      .map((line, i) => `${String(start + i).padStart(pad)} | ${line}`)
      .join("\n");

    const suffix =
      end < total
        ? `\n\n[showing lines ${start}-${end} of ${total}; pass start_line/end_line for more]`
        : "";
    return slice + suffix;
  }

  private async execEditFile(args: Record<string, unknown>): Promise<string> {
    if (typeof args.path !== "string" || !args.path.trim()) {
      return "error: 'path' must be a non-empty string";
    }
    if (typeof args.old_text !== "string" || args.old_text === "") {
      return "error: 'old_text' must be a non-empty string";
    }
    if (typeof args.new_text !== "string") {
      return "error: 'new_text' must be a string";
    }

    const full = resolve(this.opts.cwd, args.path);
    const content = await readFile(full, "utf8");
    const replaceAll = args.replace_all === true;

    let working = content;
    let target = args.old_text;
    let replacement = args.new_text;
    let usesCrlf = false;

    if (!working.includes(target)) {
      const lfContent = content.replace(/\r\n/g, "\n");
      const lfTarget = target.replace(/\r\n/g, "\n");
      if (lfContent.includes(lfTarget)) {
        usesCrlf = content.includes("\r\n");
        working = lfContent;
        target = lfTarget;
        replacement = replacement.replace(/\r\n/g, "\n");
      } else {
        return `error: old_text not found in ${args.path}`;
      }
    }

    const parts = working.split(target);
    const count = parts.length - 1;
    if (count > 1 && !replaceAll) {
      return `error: old_text matched ${count} times in ${args.path}; include more context or set replace_all=true`;
    }

    let updated = replaceAll
      ? parts.join(replacement)
      : working.slice(0, working.indexOf(target)) +
        replacement +
        working.slice(working.indexOf(target) + target.length);

    if (usesCrlf) {
      updated = updated.replace(/\n/g, "\r\n");
    }

    await writeFile(full, updated, "utf8");
    const oldLines = target.split("\n").length;
    const newLines = replacement.split("\n").length;
    const applied = replaceAll ? count : 1;
    return `edited ${args.path}: ${applied} replacement(s) (+${newLines * applied}/-${oldLines * applied} lines)`;
  }

  private async execWriteFile(args: Record<string, unknown>): Promise<string> {
    if (typeof args.path !== "string" || !args.path.trim()) {
      return "error: 'path' must be a non-empty string";
    }
    if (typeof args.content !== "string") {
      return "error: 'content' must be a string";
    }
    const full = resolve(this.opts.cwd, args.path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, args.content, "utf8");
    return `wrote ${args.content.length} bytes to ${full}`;
  }

  private async execListDir(args: Record<string, unknown>): Promise<string> {
    const rel = typeof args.path === "string" && args.path.trim() ? args.path : ".";
    const entries = await readdir(resolve(this.opts.cwd, rel), { withFileTypes: true });
    return entries
      .map((d) => (d.isDirectory() ? `${d.name}/` : d.name))
      .sort()
      .join("\n");
  }

  private async execFindFiles(args: Record<string, unknown>): Promise<string> {
    const dirRel = typeof args.dir === "string" && args.dir.trim() ? args.dir : ".";
    const root = resolve(this.opts.cwd, dirRel);
    const maxResults =
      typeof args.max_results === "number" && Number.isFinite(args.max_results)
        ? Math.max(1, Math.min(500, Math.floor(args.max_results)))
        : 200;

    let matcher: ((p: string) => boolean) | null = null;
    if (typeof args.pattern === "string" && args.pattern.trim()) {
      const pat = args.pattern.trim();
      if (pat.includes("*")) {
        const re = new RegExp(
          pat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*"),
          "i"
        );
        matcher = (p) => re.test(p);
      } else {
        const lower = pat.toLowerCase();
        matcher = (p) => p.toLowerCase().includes(lower);
      }
    }

    const files = await walkFiles(root, this.opts.cwd, maxResults * 2);
    const filtered = matcher ? files.filter(matcher) : files;
    const out = filtered.slice(0, maxResults);
    if (out.length === 0) return "(no matching files)";
    const note = filtered.length > maxResults ? `\n\n[truncated to ${maxResults} files]` : "";
    return out.join("\n") + note;
  }

  private async execGrep(args: Record<string, unknown>): Promise<string> {
    if (typeof args.query !== "string" || !args.query) {
      return "error: 'query' must be a non-empty string";
    }
    const dirRel = typeof args.dir === "string" && args.dir.trim() ? args.dir : ".";
    const root = resolve(this.opts.cwd, dirRel);
    const isRegex = args.regex === true;
    const caseSensitive = args.case_sensitive === true;
    const maxMatches =
      typeof args.max_matches === "number" && Number.isFinite(args.max_matches)
        ? Math.max(1, Math.min(200, Math.floor(args.max_matches)))
        : 80;

    let re: RegExp | null = null;
    if (isRegex) {
      re = new RegExp(args.query, caseSensitive ? "" : "i");
    }
    const needle = caseSensitive ? args.query : args.query.toLowerCase();

    const files = await walkFiles(root, this.opts.cwd, 1000);
    const hits: string[] = [];

    for (const relPath of files) {
      if (hits.length >= maxMatches) break;
      const full = resolve(this.opts.cwd, relPath);
      try {
        const info = await stat(full);
        if (info.size > MAX_GREP_BYTES) continue;
        const buf = await readFile(full);
        if (buf.subarray(0, 1024).includes(0)) continue; // skip binary
        const text = buf.toString("utf8");
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const matched = re
            ? re.test(line)
            : (caseSensitive ? line : line.toLowerCase()).includes(needle);
          if (matched) {
            const trimmed = line.length > 180 ? line.slice(0, 180) + "…" : line;
            hits.push(`${relPath}:${i + 1}: ${trimmed}`);
            if (hits.length >= maxMatches) break;
          }
        }
      } catch {
        /* skip unreadable files */
      }
    }

    if (hits.length === 0) return "(no matches)";
    return hits.join("\n") + (hits.length >= maxMatches ? `\n\n[truncated at ${maxMatches} matches]` : "");
  }
}

async function walkFiles(dir: string, cwd: string, limit: number): Promise<string[]> {
  const results: string[] = [];
  async function visit(current: string): Promise<void> {
    if (results.length >= limit) return;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= limit) return;
      if (entry.isDirectory()) {
        if (!IGNORE_DIRS.has(entry.name)) {
          await visit(resolve(current, entry.name));
        }
      } else {
        results.push(relative(cwd, resolve(current, entry.name)).replace(/\\/g, "/"));
      }
    }
  }
  await visit(dir);
  return results;
}

function capOutput(s: string): string {
  if (s.length <= MAX_SHELL_OUTPUT) return s;
  return s.slice(0, MAX_SHELL_OUTPUT) + `\n... (truncated ${s.length - MAX_SHELL_OUTPUT} chars)`;
}

function runShell(cmd: string, cwd: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolvePromise) => {
    if (signal?.aborted) {
      resolvePromise("aborted");
      return;
    }
    const isWin = process.platform === "win32";
    const proc = isWin
      ? spawn("cmd.exe", ["/c", cmd], { cwd, windowsHide: true })
      : spawn("sh", ["-c", cmd], { cwd });

    let out = "";
    let err = "";
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const onAbort = () => {
      aborted = true;
      proc.kill();
    };
    signal?.addEventListener("abort", onAbort);

    const done = (msg: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolvePromise(msg);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, SHELL_TIMEOUT_MS);

    proc.stdout.on("data", (d) => (out += d.toString()));
    proc.stderr.on("data", (d) => (err += d.toString()));
    proc.on("close", (code) => {
      const prefix = aborted
        ? "aborted, "
        : timedOut
          ? `timeout after ${SHELL_TIMEOUT_MS / 1000}s, `
          : "";
      done(`${prefix}exit: ${code}\n--stdout--\n${capOutput(out)}\n--stderr--\n${capOutput(err)}`);
    });
    proc.on("error", (e) => done(`spawn error: ${e.message}`));
  });
}
