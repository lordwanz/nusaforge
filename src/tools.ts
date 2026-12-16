import { readFile, writeFile, readdir, mkdir, stat } from "node:fs/promises";
import { resolve, dirname, relative } from "node:path";
import { spawn } from "node:child_process";
import type { McpManager } from "./mcp";
import {
  fetchWebPage,
  formatSearchHits,
  formatWebPage,
  searchWeb,
} from "./browser";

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

export interface DiscussParticipant {
  name: string;
  role?: string;
  agent?: string;
  model?: string;
}

export interface DiscussRequest {
  topic: string;
  participants: DiscussParticipant[];
  rounds?: number;
}

export interface TeamTaskItem {
  name: string;
  task: string;
  agent?: string;
  role?: string;
  model?: string;
}

export interface TeamTasksRequest {
  tasks: TeamTaskItem[];
  discussSummary?: boolean;
}

/** Jembatan ke orchestrator, disuntik supaya tools tidak mengimpor Agent (hindari siklus) */
export interface AgentBridge {
  task(req: SpawnRequest): Promise<string>;
  send(to: string, message: string): string;
  cancel(to: string): string;
  list(): Array<{ name: string; description: string; status: string; report?: string }>;
  discuss?(req: DiscussRequest, signal?: AbortSignal): Promise<string>;
  teamTasks?(req: TeamTasksRequest, signal?: AbortSignal): Promise<string>;
}

const BRIDGE_TOOLS = [
  "task",
  "send_message",
  "cancel_agent",
  "list_agents",
  "discuss_agents",
  "team_tasks",
] as const;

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
    tools.push(
      {
        type: "function",
        function: {
          name: "web_search",
          description: "Search the web (DuckDuckGo) and return top result titles, URLs, and snippets.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Search query" },
              limit: { type: "number", description: "Maximum results to return (1-20, default 8)" },
            },
            required: ["query"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "web_fetch",
          description: "Fetch and read a web page (HTML, JSON, or text) from an http/https URL.",
          parameters: {
            type: "object",
            properties: {
              url: { type: "string", description: "Target http/https URL" },
              maxChars: { type: "number", description: "Max characters to return (default 12000)" },
              includeLinks: { type: "boolean", description: "Include extracted links from the page" },
            },
            required: ["url"],
          },
        },
      }
    );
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
      tools.push({
        type: "function",
        function: {
          name: "discuss_agents",
          description:
            "Run a multi-round discussion among multiple agents with different roles/perspectives on a topic, returning the shared discussion transcript.",
          parameters: {
            type: "object",
            properties: {
              topic: { type: "string", description: "Topic, question, or problem for the agents to discuss" },
              rounds: { type: "number", description: "Number of discussion rounds (1-4, default 2)" },
              participants: {
                type: "array",
                description: "List of participating agents (at least 2)",
                items: {
                  type: "object",
                  properties: {
                    name: { type: "string", description: "Display name for this participant" },
                    role: { type: "string", description: "Perspective or responsibility of this participant" },
                    agent: { type: "string", description: "Optional agent definition name (.nusa-forge/agents/<name>.md)" },
                    model: { type: "string", description: "Optional model ID for this participant" },
                  },
                  required: ["name"],
                },
              },
            },
            required: ["topic", "participants"],
          },
        },
      });
      tools.push({
        type: "function",
        function: {
          name: "team_tasks",
          description:
            "Assign distinct tasks to multiple agents and execute them in parallel, returning each agent's result.",
          parameters: {
            type: "object",
            properties: {
              tasks: {
                type: "array",
                description: "List of agent task assignments to run in parallel",
                items: {
                  type: "object",
                  properties: {
                    name: { type: "string", description: "Agent label for this assignment" },
                    task: { type: "string", description: "Specific task instructions for this agent" },
                    agent: { type: "string", description: "Optional agent definition name" },
                    role: { type: "string", description: "Optional role instruction" },
                    model: { type: "string", description: "Optional model ID for this agent" },
                  },
                  required: ["name", "task"],
                },
              },
              discussSummary: {
                type: "boolean",
                description: "If true, follow up with a brief cross-review discussion of the results",
              },
            },
            required: ["tasks"],
          },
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
        case "web_search": {
          if (typeof args.query !== "string" || !args.query.trim()) {
            return "error: 'query' must be a non-empty string";
          }
          const limit = typeof args.limit === "number" ? args.limit : undefined;
          const hits = await searchWeb(args.query, { limit, signal });
          return formatSearchHits(args.query, hits);
        }
        case "web_fetch": {
          if (typeof args.url !== "string" || !args.url.trim()) {
            return "error: 'url' must be a non-empty string";
          }
          const maxChars = typeof args.maxChars === "number" ? args.maxChars : undefined;
          const includeLinks = args.includeLinks === true;
          const page = await fetchWebPage(args.url, { maxChars, includeLinks, signal });
          return formatWebPage(page);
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
        case "discuss_agents": {
          if (!this.bridge?.discuss) return "discuss_agents tool unavailable";
          if (typeof args.topic !== "string" || !args.topic.trim()) {
            return "error: 'topic' must be a non-empty string";
          }
          const rawParts = Array.isArray(args.participants) ? args.participants : [];
          const participants: DiscussParticipant[] = rawParts
            .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
            .map((p) => ({
              name: typeof p.name === "string" ? p.name.trim() : "",
              role: typeof p.role === "string" ? p.role.trim() : undefined,
              agent: typeof p.agent === "string" ? p.agent.trim() : undefined,
              model: typeof p.model === "string" ? p.model.trim() : undefined,
            }))
            .filter((p) => p.name.length > 0);
          if (participants.length < 2) {
            return "error: 'participants' must have at least 2 agents";
          }
          const rounds = typeof args.rounds === "number" ? args.rounds : undefined;
          return await this.bridge.discuss({ topic: args.topic, participants, rounds }, signal);
        }
        case "team_tasks": {
          if (!this.bridge?.teamTasks) return "team_tasks tool unavailable";
          const rawTasks = Array.isArray(args.tasks) ? args.tasks : [];
          const tasks: TeamTaskItem[] = rawTasks
            .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === "object"))
            .map((t) => ({
              name: typeof t.name === "string" ? t.name.trim() : "",
              task: typeof t.task === "string" ? t.task.trim() : "",
              agent: typeof t.agent === "string" ? t.agent.trim() : undefined,
              role: typeof t.role === "string" ? t.role.trim() : undefined,
              model: typeof t.model === "string" ? t.model.trim() : undefined,
            }))
            .filter((t) => t.name.length > 0 && t.task.length > 0);
          if (tasks.length === 0) {
            return "error: 'tasks' must contain at least 1 valid assignment";
          }
          return await this.bridge.teamTasks(
            { tasks, discussSummary: args.discussSummary === true },
            signal
          );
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
