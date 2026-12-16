import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configPath } from "./config";
import { VERSION } from "./ui";
import { tlsFetch } from "./tls";

export interface McpServerConfig {
  /** Stdio transport */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  /** HTTP / Streamable-HTTP transport */
  url?: string;
  headers?: Record<string, string>;
  /** Common */
  disabled?: boolean;
}

export interface McpConfigFile {
  mcpServers?: Record<string, McpServerConfig>;
}

export interface McpToolSchema {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface RegisteredMcpTool {
  /** Sanitized function name exposed to the LLM (^[a-zA-Z0-9_-]{1,64}$) */
  fnName: string;
  serverName: string;
  originalName: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface McpServerStatus {
  name: string;
  transport: "stdio" | "http";
  target: string;
  status: "connected" | "error" | "disabled";
  toolCount: number;
  error?: string;
  source: "global" | "project" | "config";
}

const PROTOCOL_VERSION = "2024-11-05";
const INIT_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 60_000;

export function mcpConfigPath(): string {
  return join(dirname(configPath()), "mcp.json");
}

function readMcpFile(filePath: string): Record<string, McpServerConfig> {
  if (!existsSync(filePath)) return {};
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as McpConfigFile | Record<string, unknown>;
    if (!raw || typeof raw !== "object") return {};
    const servers = (raw as McpConfigFile).mcpServers;
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) return {};
    const out: Record<string, McpServerConfig> = {};
    for (const [k, v] of Object.entries(servers)) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        out[k] = v as McpServerConfig;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function loadMergedMcpConfigs(
  cwd: string,
  extra?: Record<string, McpServerConfig>
): Map<string, { config: McpServerConfig; source: "global" | "project" | "config" }> {
  const merged = new Map<string, { config: McpServerConfig; source: "global" | "project" | "config" }>();

  for (const [name, cfg] of Object.entries(readMcpFile(mcpConfigPath()))) {
    merged.set(name, { config: cfg, source: "global" });
  }
  if (extra) {
    for (const [name, cfg] of Object.entries(extra)) {
      merged.set(name, { config: cfg, source: "config" });
    }
  }
  for (const projectFile of [join(cwd, ".nusaforge", "mcp.json"), join(cwd, ".mcp.json")]) {
    for (const [name, cfg] of Object.entries(readMcpFile(projectFile))) {
      merged.set(name, { config: cfg, source: "project" });
    }
  }

  return merged;
}

export function saveGlobalMcpServer(name: string, server: McpServerConfig): string {
  const path = mcpConfigPath();
  const current = readMcpFile(path);
  current[name] = server;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ mcpServers: current }, null, 2) + "\n", "utf8");
  return path;
}

export function removeGlobalMcpServer(name: string): boolean {
  const path = mcpConfigPath();
  const current = readMcpFile(path);
  if (!(name in current)) return false;
  delete current[name];
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ mcpServers: current }, null, 2) + "\n", "utf8");
  return true;
}

export function setGlobalMcpServerDisabled(name: string, disabled: boolean): boolean {
  const path = mcpConfigPath();
  const current = readMcpFile(path);
  if (!(name in current)) return false;
  current[name] = { ...current[name], disabled };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ mcpServers: current }, null, 2) + "\n", "utf8");
  return true;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: any;
  error?: { code?: number; message?: string; data?: unknown };
}

interface McpTransportClient {
  initialize(): Promise<void>;
  listTools(): Promise<McpToolSchema[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
}

function formatToolResult(result: any): string {
  if (!result || typeof result !== "object") return String(result ?? "");
  const parts: string[] = [];
  if (Array.isArray(result.content)) {
    for (const item of result.content) {
      if (!item || typeof item !== "object") continue;
      if (item.type === "text" && typeof item.text === "string") {
        parts.push(item.text);
      } else if (item.type === "image") {
        parts.push(`[image: ${item.mimeType ?? "unknown"}]`);
      } else if (item.type === "resource" && item.resource) {
        const uri = item.resource.uri ?? "resource";
        const text = typeof item.resource.text === "string" ? `\n${item.resource.text}` : "";
        parts.push(`[resource: ${uri}]${text}`);
      } else {
        parts.push(JSON.stringify(item));
      }
    }
  }
  const text = parts.length > 0 ? parts.join("\n") : JSON.stringify(result);
  return result.isError ? `error: ${text}` : text;
}

class StdioMcpClient implements McpTransportClient {
  private proc: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private buffer = "";
  private stderrLines: string[] = [];
  private closed = false;
  private pending = new Map<
    number,
    {
      resolve: (val: any) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(private cfg: McpServerConfig, workspaceCwd: string) {
    if (!cfg.command) throw new Error("stdio MCP server missing 'command'");
    this.proc = spawn(cfg.command, cfg.args ?? [], {
      cwd: cfg.cwd ?? workspaceCwd,
      env: { ...process.env, ...(cfg.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      shell: process.platform === "win32",
    });

    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk: string) => this.onData(chunk));

    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        const t = line.trim();
        if (t) {
          this.stderrLines.push(t);
          if (this.stderrLines.length > 10) this.stderrLines.shift();
        }
      }
    });

    this.proc.on("error", (err) => {
      this.rejectAll(new Error(`MCP process error: ${err.message}`));
    });

    this.proc.on("exit", (code, signal) => {
      this.closed = true;
      const tail = this.stderrLines.length ? ` (${this.stderrLines[this.stderrLines.length - 1]})` : "";
      this.rejectAll(
        new Error(`MCP process exited (code=${code ?? "null"}, signal=${signal ?? "null"})${tail}`)
      );
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line || !line.startsWith("{")) continue;
      try {
        const msg = JSON.parse(line) as JsonRpcResponse;
        if (msg.id !== undefined && msg.id !== null) {
          const entry = this.pending.get(Number(msg.id));
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(Number(msg.id));
            if (msg.error) {
              entry.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
            } else {
              entry.resolve(msg.result);
            }
          }
        }
      } catch {
        // Ignore non-JSON lines on stdout
      }
    }
  }

  private rejectAll(err: Error): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<any> {
    if (this.closed) {
      return Promise.reject(new Error("MCP server connection is closed"));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request '${method}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.proc.stdin.write(payload);
      } catch (e: any) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`Failed to write to MCP stdin: ${e.message}`));
      }
    });
  }

  private notify(method: string, params: Record<string, unknown> = {}): void {
    if (this.closed) return;
    try {
      this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    } catch {
      // ignore
    }
  }

  async initialize(): Promise<void> {
    await this.request(
      "initialize",
      {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "nusa-forge", version: VERSION },
      },
      INIT_TIMEOUT_MS
    );
    this.notify("notifications/initialized");
  }

  async listTools(): Promise<McpToolSchema[]> {
    const tools: McpToolSchema[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const res = await this.request(
        "tools/list",
        cursor ? { cursor } : {},
        INIT_TIMEOUT_MS
      );
      if (Array.isArray(res?.tools)) {
        tools.push(...res.tools);
      }
      if (!res?.nextCursor) break;
      cursor = String(res.nextCursor);
    }
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const res = await this.request("tools/call", { name, arguments: args }, CALL_TIMEOUT_MS);
    return formatToolResult(res);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.rejectAll(new Error("MCP client closed"));
    try {
      this.proc.stdin.end();
      this.proc.kill();
    } catch {
      // ignore
    }
  }
}

class HttpMcpClient implements McpTransportClient {
  private nextId = 1;
  private sessionId?: string;
  private url: string;
  private headers: Record<string, string>;

  constructor(cfg: McpServerConfig) {
    if (!cfg.url) throw new Error("HTTP MCP server missing 'url'");
    this.url = cfg.url;
    this.headers = cfg.headers ?? {};
  }

  private async postJsonRpc(
    body: Record<string, unknown>,
    timeoutMs: number,
    isNotification = false
  ): Promise<any> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...this.headers,
      };
      if (this.sessionId) {
        headers["Mcp-Session-Id"] = this.sessionId;
      }

      const res = await tlsFetch(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });

      const sid = res.headers.get("mcp-session-id");
      if (sid) this.sessionId = sid;

      if (isNotification) return undefined;

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} ${res.statusText}${text ? `: ${text.slice(0, 160)}` : ""}`);
      }

      const ctype = res.headers.get("content-type") ?? "";
      if (ctype.includes("text/event-stream")) {
        const sse = await res.text();
        const messages: JsonRpcResponse[] = [];
        for (const line of sse.split(/\r?\n/)) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          try {
            messages.push(JSON.parse(data) as JsonRpcResponse);
          } catch {
            // ignore partial/non-JSON event
          }
        }
        const match =
          messages.find((m) => m.id === body.id) ?? messages[messages.length - 1];
        if (!match) throw new Error("Empty SSE response from MCP server");
        if (match.error) throw new Error(match.error.message ?? JSON.stringify(match.error));
        return match.result;
      }

      const json = (await res.json()) as JsonRpcResponse;
      if (json.error) {
        throw new Error(json.error.message ?? JSON.stringify(json.error));
      }
      return json.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async initialize(): Promise<void> {
    await this.postJsonRpc(
      {
        jsonrpc: "2.0",
        id: this.nextId++,
        method: "initialize",
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "nusa-forge", version: VERSION },
        },
      },
      INIT_TIMEOUT_MS
    );
    await this.postJsonRpc(
      { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
      INIT_TIMEOUT_MS,
      true
    ).catch(() => undefined);
  }

  async listTools(): Promise<McpToolSchema[]> {
    const tools: McpToolSchema[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const res = await this.postJsonRpc(
        {
          jsonrpc: "2.0",
          id: this.nextId++,
          method: "tools/list",
          params: cursor ? { cursor } : {},
        },
        INIT_TIMEOUT_MS
      );
      if (Array.isArray(res?.tools)) {
        tools.push(...res.tools);
      }
      if (!res?.nextCursor) break;
      cursor = String(res.nextCursor);
    }
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const res = await this.postJsonRpc(
      {
        jsonrpc: "2.0",
        id: this.nextId++,
        method: "tools/call",
        params: { name, arguments: args },
      },
      CALL_TIMEOUT_MS
    );
    return formatToolResult(res);
  }

  async close(): Promise<void> {
    // Nothing persistent to close for HTTP POST
  }
}

function sanitizeIdent(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "") || "tool";
}

function makeFnName(serverName: string, toolName: string, used: Set<string>): string {
  const base = `mcp_${sanitizeIdent(serverName)}_${sanitizeIdent(toolName)}`.slice(0, 64);
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let idx = 2;
  while (true) {
    const suffix = `_${idx}`;
    const candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
    idx++;
  }
}

export class McpManager {
  private clients = new Map<string, McpTransportClient>();
  private statuses: McpServerStatus[] = [];
  private tools = new Map<string, RegisteredMcpTool>();

  async connectAll(
    cwd: string,
    extraServers?: Record<string, McpServerConfig>
  ): Promise<McpServerStatus[]> {
    await this.disconnectAll();

    const configs = loadMergedMcpConfigs(cwd, extraServers);
    const usedNames = new Set<string>();
    const results: McpServerStatus[] = [];

    await Promise.all(
      [...configs.entries()].map(async ([name, { config, source }]) => {
        const transport: "stdio" | "http" = config.url ? "http" : "stdio";
        const target = config.url
          ? config.url
          : [config.command ?? "(missing)", ...(config.args ?? [])].join(" ");

        if (config.disabled) {
          results.push({
            name,
            transport,
            target,
            status: "disabled",
            toolCount: 0,
            source,
          });
          return;
        }

        let client: McpTransportClient | undefined;
        try {
          client = config.url
            ? new HttpMcpClient(config)
            : new StdioMcpClient(config, cwd);
          await client.initialize();
          const schemas = await client.listTools();

          this.clients.set(name, client);
          for (const t of schemas) {
            const fnName = makeFnName(name, t.name, usedNames);
            this.tools.set(fnName, {
              fnName,
              serverName: name,
              originalName: t.name,
              description: t.description
                ? `[MCP:${name}] ${t.description}`
                : `[MCP:${name}] ${t.name}`,
              parameters:
                t.inputSchema && typeof t.inputSchema === "object"
                  ? t.inputSchema
                  : { type: "object", properties: {} },
            });
          }

          results.push({
            name,
            transport,
            target,
            status: "connected",
            toolCount: schemas.length,
            source,
          });
        } catch (e: any) {
          await client?.close().catch(() => undefined);
          results.push({
            name,
            transport,
            target,
            status: "error",
            toolCount: 0,
            error: e?.message ?? String(e),
            source,
          });
        }
      })
    );

    results.sort((a, b) => a.name.localeCompare(b.name));
    this.statuses = results;
    return results;
  }

  async disconnectAll(): Promise<void> {
    await Promise.all([...this.clients.values()].map((c) => c.close().catch(() => undefined)));
    this.clients.clear();
    this.tools.clear();
    this.statuses = [];
  }

  getStatuses(): McpServerStatus[] {
    return this.statuses.map((s) => ({ ...s }));
  }

  getTools(): RegisteredMcpTool[] {
    return [...this.tools.values()];
  }

  hasTool(fnName: string): boolean {
    return this.tools.has(fnName);
  }

  async callTool(fnName: string, args: Record<string, unknown>): Promise<string> {
    const reg = this.tools.get(fnName);
    if (!reg) return `unknown MCP tool: ${fnName}`;
    const client = this.clients.get(reg.serverName);
    if (!client) return `error: MCP server '${reg.serverName}' is not connected`;
    return await client.callTool(reg.originalName, args);
  }
}
