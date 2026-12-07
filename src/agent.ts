import chalk from "chalk";
import { ChatResult, isContextOverflowError, LLMClient, Message, ProviderModel, RateLimitInfo } from "./client";
import { Config } from "./config";
import { discoverContextFiles, renderContextFiles } from "./context";
import { McpManager, type McpServerConfig, type McpServerStatus } from "./mcp";
import { ToolRegistry, type AgentBridge } from "./tools";
import { theme } from "./theme";

export interface UsageStats {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  requests: number;
  durationMs: number;
  hasTokenData: boolean;
}

export interface ToolActivityStats {
  totalCalls: number;
  filesRead: number;
  filesEdited: number;
  filesWritten: number;
  searches: number;
  commandsRun: number;
}

export type ModelLevel = "low" | "medium" | "high";

export function isModelLevel(v: string): v is ModelLevel {
  return v === "low" || v === "medium" || v === "high";
}

export interface ContextStatus {
  usedTokens: number;
  limitTokens: number;
  remainingTokens: number;
  percentUsed: number;
  estimated: boolean;
}

function emptyUsage(): UsageStats {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    requests: 0,
    durationMs: 0,
    hasTokenData: false,
  };
}

function emptyToolStats(): ToolActivityStats {
  return {
    totalCalls: 0,
    filesRead: 0,
    filesEdited: 0,
    filesWritten: 0,
    searches: 0,
    commandsRun: 0,
  };
}

export function guessContextLimit(model: string): number {
  const m = model.toLowerCase();
  if (m.includes("gemini-2") || m.includes("gemini-1.5") || m.includes("gpt-4.1")) {
    return 1_000_000;
  }
  if (m.includes("claude")) {
    if (m.includes("fable")) return 1_000_000;
    // versi diambil dari dua angka pertama: claude-3-5, claude-sonnet-4-6, claude-sonnet-5-5
    // minor harus <100 supaya tanggal rilis (claude-sonnet-4-20250514) tidak dianggap versi
    const nums = m.match(/\d+/g)?.map(Number) ?? [];
    const major = nums[0] ?? 0;
    const minor = nums[1] ?? 0;
    const recent = minor < 100 && (major >= 5 || (major === 4 && minor >= 6));
    return recent ? 1_000_000 : 200_000;
  }
  if (m.includes("o1") || m.includes("o3") || m.includes("o4") || m.includes("gpt-4o")) {
    return 128_000;
  }
  if (m.includes("deepseek")) {
    return m.includes("v4") || m.includes("flash") || m.includes("pro") ? 1_000_000 : 128_000;
  }
  if (m.includes("llama-3.3") || m.includes("llama-3.1") || m.includes("llama3.2")) {
    return 128_000;
  }
  if (m.includes("qwen")) {
    return m.includes("qwen-max") ? 32_768 : 131_072;
  }
  return 128_000;
}

export function buildDefaultSystemPrompt(cwd: string, platform: string): string {
  return (
    `Nusa Forge, CLI coding agent. cwd: ${cwd} (${platform}).\n` +
    `- Ponytail style: straight to the point, zero filler, no unrequested code or refactors; save tokens.\n` +
    `- Never guess files, symbols, or APIs: inspect with find_files/grep/read_file first, use minimal edit_file, verify via shell (tests/typecheck).\n` +
    `- Change Impact Predictor: before editing shared code/types/APIs, grep all callers and trace downstream blast radius (modules, contracts, tests).\n` +
    `- Time-Travel Debugging: for regressions/bugs, trace state timeline and git history (git log/diff/blame) to isolate the exact breaking transition before patching.`
  );
}

export class Agent {
  private client: LLMClient;
  private tools: ToolRegistry;
  private messages: Message[];
  private model: string;
  private level: ModelLevel;
  private maxIterations: number;
  private customContextLimit?: number;
  private modelCatalog?: Map<string, number>;
  private catalogLoaded = false;
  private tokenBudget?: number;
  private lastUsage: UsageStats = emptyUsage();
  private sessionUsage: UsageStats = emptyUsage();
  private toolStats: ToolActivityStats = emptyToolStats();
  private lastRateLimit?: RateLimitInfo;
  private lastKnownContextTokens: number | null = null;
  private skills = new Map<string, string>();
  private mcp = new McpManager();
  private mcpConfig?: Record<string, McpServerConfig>;
  private inbox: string[] = [];
  private inboxConsumed = 0;
  private repoRules: string;

  constructor(config: Config) {
    if (!config.apiKey) {
      throw new Error("api_key kosong, jalankan: nusa-forge setup");
    }
    this.client = new LLMClient(config.baseUrl, config.apiKey);
    this.mcpConfig = config.mcpServers;
    this.tools = new ToolRegistry({
      cwd: process.cwd(),
      allowShell: config.allowShell,
    });
    this.tools.setMcpManager(this.mcp);
    this.model = config.model;
    this.level = config.modelLevel ?? "high";
    this.maxIterations = config.maxIterations;
    this.customContextLimit = config.contextLimit;
    this.tokenBudget = config.tokenBudget;
    const sys =
      config.systemPrompt ??
      buildDefaultSystemPrompt(process.cwd(), process.platform);
    this.messages = [{ role: "system", content: sys }];
    // aturan project tidak ikut ditimpa oleh --system, /system, atau skill
    this.repoRules = renderContextFiles(discoverContextFiles(process.cwd()));
  }

  getModel(): string { return this.model; }
  setModel(m: string): void { this.model = m; }
  getModelLevel(): ModelLevel { return this.level; }
  setModelLevel(l: ModelLevel): void { this.level = l; }
  messageCount(): number { return this.messages.length; }
  messagesList(): readonly Message[] { return this.messages; }
  toolNames(): string[] { return this.tools.names(); }
  toolList(): Array<{ name: string; description: string }> { return this.tools.describe(); }
  allowShell(): boolean { return this.tools.names().includes("shell"); }
  setAllowShell(enabled: boolean): void { this.tools.setAllowShell(enabled); }
  setAllowedTools(names?: string[]): void { this.tools.setAllowedTools(names); }
  /** Sambungkan orchestrator; depth 1 = root. Anak dapat bridge hanya bila depth + 1 < MAX_DEPTH */
  attachOrchestrator(
    orch: { bridgeFor(owner: Agent, depth: number): AgentBridge },
    depth = 1
  ): void {
    this.tools.setBridge(orch.bridgeFor(this, depth));
  }
  subagents(): Array<{ name: string; description: string; status: string; report?: string }> {
    return this.tools.bridgeList();
  }
  /** Warisi history parent (fork); disalin supaya mutasi anak tidak bocor ke induk */
  inheritHistory(list: readonly Message[]): void {
    this.messages = list.map((m) => ({ ...m }));
  }
  /** Pesan masuk dari subagent/orchestrator; dibaca pada iterasi berikutnya */
  queueMessage(text: string): void { this.inbox.push(text); }
  /** Gabungkan pemakaian token & statistik tool subagent ke sesi ini */
  absorb(child: Agent): void {
    const u = child.getSessionUsage();
    const t = child.getToolStats();
    this.sessionUsage.requests += u.requests;
    this.sessionUsage.durationMs += u.durationMs;
    if (u.hasTokenData) {
      this.sessionUsage.hasTokenData = true;
      this.sessionUsage.promptTokens += u.promptTokens;
      this.sessionUsage.completionTokens += u.completionTokens;
      this.sessionUsage.totalTokens += u.totalTokens;
      this.sessionUsage.cachedTokens += u.cachedTokens;
      this.sessionUsage.reasoningTokens += u.reasoningTokens;
    }
    this.toolStats.totalCalls += t.totalCalls;
    this.toolStats.filesRead += t.filesRead;
    this.toolStats.filesEdited += t.filesEdited;
    this.toolStats.filesWritten += t.filesWritten;
    this.toolStats.searches += t.searches;
    this.toolStats.commandsRun += t.commandsRun;
    // nol-kan setelah absorb supaya run berikutnya (send_message) tidak dihitung dua kali
    child.sessionUsage = emptyUsage();
    child.toolStats = emptyToolStats();
  }
  async initMcp(): Promise<McpServerStatus[]> {
    return await this.mcp.connectAll(process.cwd(), this.mcpConfig);
  }
  /** Ambil daftar model dari provider (/models) sekaligus segarkan cache context window */
  async fetchAvailableModels(): Promise<ProviderModel[]> {
    const list = await this.client.listAvailableModels();
    const cat = new Map(this.modelCatalog ?? []);
    for (const m of list) {
      if (m.contextWindow) cat.set(m.id.toLowerCase(), m.contextWindow);
    }
    if (cat.size > 0) this.modelCatalog = cat;
    return list.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Muat context window dari /models sekali; provider tanpa /models tetap pakai heuristik */
  async loadModelCatalog(): Promise<void> {
    if (this.catalogLoaded) return;
    this.catalogLoaded = true;
    try {
      const catalog = await this.client.listModels();
      if (catalog.size > 0) this.modelCatalog = catalog;
    } catch {
      // diamkan: endpoint /models opsional
    }
  }
  async reloadMcp(): Promise<McpServerStatus[]> {
    return await this.mcp.connectAll(process.cwd(), this.mcpConfig);
  }
  async closeMcp(): Promise<void> {
    await this.mcp.disconnectAll();
  }
  mcpStatuses(): McpServerStatus[] {
    return this.mcp.getStatuses();
  }
  mcpToolCount(): number {
    return this.mcp.getTools().length;
  }
  /** low = 1x tanpa tool; medium = iterasi ringkas; high = agent penuh */
  getMaxIterations(): number {
    if (this.level === "low") return 1;
    if (this.level === "medium") return Math.min(this.maxIterations, Math.max(2, Math.ceil(this.maxIterations / 2)));
    return this.maxIterations;
  }
  setMaxIterations(n: number): void { this.maxIterations = Math.max(1, Math.floor(n)); }
  /** Urutan: override config, katalog /models, lalu heuristik nama model */
  getContextLimit(): number {
    return this.customContextLimit ?? this.catalogLimit(this.model) ?? guessContextLimit(this.model);
  }
  private catalogLimit(model: string): number | undefined {
    const cat = this.modelCatalog;
    if (!cat) return undefined;
    const m = model.toLowerCase();
    const direct = cat.get(m);
    if (direct) return direct;
    // gateway bisa memakai prefix, mis. openrouter/anthropic/claude-...
    const base = m.includes("/") ? m.slice(m.lastIndexOf("/") + 1) : m;
    const byBase = cat.get(base);
    if (byBase) return byBase;
    for (const [id, limit] of cat) {
      const idBase = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
      if (idBase === base) return limit;
    }
    return undefined;
  }
  setContextLimit(n: number | undefined): void { this.customContextLimit = n; }
  getTokenBudget(): number | undefined { return this.tokenBudget; }
  setTokenBudget(n: number | undefined): void { this.tokenBudget = n; }
  getLastUsage(): UsageStats { return { ...this.lastUsage }; }
  getSessionUsage(): UsageStats { return { ...this.sessionUsage }; }
  getToolStats(): ToolActivityStats { return { ...this.toolStats }; }
  getRateLimit(): RateLimitInfo | undefined {
    return this.lastRateLimit ? { ...this.lastRateLimit } : undefined;
  }

  getContextStatus(): ContextStatus {
    const limit = this.getContextLimit();
    const estimated = this.lastKnownContextTokens === null;
    const used =
      this.lastKnownContextTokens ??
      Math.ceil(JSON.stringify(this.messages).length / 4);
    const remaining = Math.max(0, limit - used);
    const percentUsed = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
    return {
      usedTokens: used,
      limitTokens: limit,
      remainingTokens: remaining,
      percentUsed,
      estimated,
    };
  }

  resetUsage(): void {
    this.lastUsage = emptyUsage();
    this.sessionUsage = emptyUsage();
    this.toolStats = emptyToolStats();
  }

  /** Tempel isi skill ke system prompt (sekali per skill) */
  addSkill(name: string, body: string): boolean {
    if (this.skills.has(name)) return false;
    this.skills.set(name, body);
    this.setSystemPrompt(`${this.systemPrompt() ?? ""}\n\n## Skill: ${name}\n${body}`.trim());
    return true;
  }

  skillNames(): string[] { return [...this.skills.keys()]; }

  systemPrompt(): string | undefined {
    const sys = this.messages.find((m) => m.role === "system");
    return sys?.content ?? undefined;
  }

  setSystemPrompt(prompt: string): void {
    const first = this.messages[0];
    if (first?.role === "system") {
      first.content = prompt;
      return;
    }
    this.messages.unshift({ role: "system", content: prompt });
  }

  clearHistory(): void {
    const sys = this.systemPrompt();
    this.messages = sys ? [{ role: "system", content: sys }] : [];
    this.lastKnownContextTokens = null;
  }

  /** Pangkas pesan lama sambil menjaga system prompt dan batas turn user yang valid */
  compactHistory(keepRecentUserTurns = 3): { removed: number; kept: number } {
    const sys = this.messages[0]?.role === "system" ? [this.messages[0]] : [];
    const rest = sys.length ? this.messages.slice(1) : this.messages.slice();

    const userIndices: number[] = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i].role === "user") userIndices.push(i);
    }
    if (userIndices.length <= keepRecentUserTurns) {
      return { removed: 0, kept: this.messages.length };
    }

    const cutIdx = userIndices[userIndices.length - keepRecentUserTurns];
    const keptRest = rest.slice(cutIdx);
    const next = [...sys, ...keptRest];
    const removed = this.messages.length - next.length;
    this.messages = next;
    this.lastKnownContextTokens = null;
    return { removed, kept: this.messages.length };
  }

  /** Pangkas history saat provider menolak karena context; true kalau ada yang berubah */
  private shrinkContext(): boolean {
    const before = this.messages.length;
    this.compactHistory(1);
    if (this.messages.length < before) return true;

    // satu turn masih terlalu besar: potong isi pesan terpanjang, jangan sentuh system/tool_calls
    let idx = -1;
    let size = 0;
    for (let i = 0; i < this.messages.length; i++) {
      const m = this.messages[i];
      if (m.role === "system" || (m.role === "assistant" && m.tool_calls?.length)) continue;
      const len = m.content?.length ?? 0;
      if (len > size) {
        size = len;
        idx = i;
      }
    }
    if (idx < 0 || size < 1_000) return false;
    const msg = this.messages[idx];
    msg.content =
      (msg.content ?? "").slice(0, Math.max(500, Math.floor(size / 2))) +
      "\n…[dipotong karena context penuh]";
    this.lastKnownContextTokens = null;
    return true;
  }

  /** System prompt + aturan project yang selalu ikut walau prompt diganti */
  private requestMessages(): Message[] {
    const first = this.messages[0];
    if (!this.repoRules || first?.role !== "system") return this.messages;
    return [{ ...first, content: first.content + this.repoRules }, ...this.messages.slice(1)];
  }

  /** Kirim request; kalau provider menolak karena context, pangkas lalu coba lagi */
  private async chatWithOverflowRetry(
    schema: unknown[],
    signal?: AbortSignal,
    onDelta?: (chunk: string) => void,
    onReasoning?: (chunk: string) => void
  ): Promise<ChatResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.client.chatWithUsage(this.model, this.requestMessages(), schema, signal, onDelta, onReasoning);
      } catch (e) {
        if (attempt >= 3 || !isContextOverflowError(e) || !this.shrinkContext()) throw e;
        console.error(
          chalk.yellow("context melebihi batas provider, memangkas history lalu mencoba lagi…")
        );
      }
    }
  }

  async run(
    userInput: string,
    onToolCall?: (line: string) => void,
    signal?: AbortSignal,
    onDelta?: (chunk: string) => void,
    onReasoning?: (chunk: string) => void
  ): Promise<string> {
    const savedLen = this.messages.length;
    this.messages.push({ role: "user", content: userInput });
    const maxIter = this.getMaxIterations();
    const schema = this.level === "low" ? [] : this.tools.schemas();
    const turn = emptyUsage();
    const t0 = Date.now();

    try {
      for (let i = 0; i < maxIter; i++) {
        if (signal?.aborted) throw new Error("aborted");
        this.drainInbox();
        const { message: reply, usage, rateLimit } = await this.chatWithOverflowRetry(schema, signal, onDelta, onReasoning);
        if (rateLimit) this.lastRateLimit = rateLimit;
        turn.requests += 1;
        if (usage) {
          turn.hasTokenData = true;
          turn.promptTokens += usage.promptTokens;
          turn.completionTokens += usage.completionTokens;
          turn.totalTokens += usage.totalTokens;
          turn.cachedTokens += usage.cachedTokens ?? 0;
          turn.reasoningTokens += usage.reasoningTokens ?? 0;
          this.lastKnownContextTokens = usage.promptTokens + usage.completionTokens;
        }
        // low: satu panggilan tanpa tool, buang tool_calls agar history tetap valid
        if (this.level === "low") reply.tool_calls = undefined;
        this.messages.push(reply);

        const calls = reply.tool_calls ?? [];
        if (calls.length === 0) {
          turn.durationMs = Date.now() - t0;
          this.recordUsage(turn);
          this.commitInbox();
          return reply.content ?? "";
        }

        const results = await Promise.all(
          calls.map(async (call) => {
            const fnName = call.function?.name ?? "";
            const fnArgs = call.function?.arguments ?? "{}";
            this.trackTool(fnName);

            const iterTag = chalk.dim(`[${i + 1}/${maxIter}]`);
            const logLine = `  ${iterTag} ${theme.title("⚙")} ${chalk.cyan(fnName)}(${chalk.dim(
              truncate(fnArgs, 64)
            )})`;
            if (onToolCall) onToolCall(logLine);
            else console.error(logLine);

            const result = await this.tools.execute(fnName, fnArgs, signal);
            return { id: call.id, result };
          })
        );
        // urutan hasil tetap sesuai tool_calls agar history valid
        for (const { id, result } of results) {
          this.messages.push({ role: "tool", tool_call_id: id, content: result });
        }
      }
      throw new Error(`max iterations (${maxIter}) reached`);
    } catch (e) {
      this.messages.length = savedLen;
      this.inboxConsumed = 0;
      throw e;
    }
  }

  /** Salin inbox ke history; penghapusan ditunda sampai run sukses (rollback aman) */
  private drainInbox(): void {
    while (this.inboxConsumed < this.inbox.length) {
      this.messages.push({ role: "user", content: this.inbox[this.inboxConsumed++] });
    }
  }

  private commitInbox(): void {
    if (this.inboxConsumed === 0) return;
    this.inbox.splice(0, this.inboxConsumed);
    this.inboxConsumed = 0;
  }

  private trackTool(name: string): void {
    this.toolStats.totalCalls += 1;
    if (name === "read_file") this.toolStats.filesRead += 1;
    else if (name === "edit_file") this.toolStats.filesEdited += 1;
    else if (name === "write_file") this.toolStats.filesWritten += 1;
    else if (name === "grep" || name === "find_files" || name === "list_dir") {
      this.toolStats.searches += 1;
    } else if (name === "shell") this.toolStats.commandsRun += 1;
  }

  private recordUsage(turn: UsageStats): void {
    this.lastUsage = turn;
    this.sessionUsage.requests += turn.requests;
    this.sessionUsage.durationMs += turn.durationMs;
    if (turn.hasTokenData) {
      this.sessionUsage.hasTokenData = true;
      this.sessionUsage.promptTokens += turn.promptTokens;
      this.sessionUsage.completionTokens += turn.completionTokens;
      this.sessionUsage.totalTokens += turn.totalTokens;
      this.sessionUsage.cachedTokens += turn.cachedTokens;
      this.sessionUsage.reasoningTokens += turn.reasoningTokens;
    }
  }
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + "…" : s;
}
