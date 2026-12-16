import { tlsFetch } from "./tls";

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens?: number;
  reasoningTokens?: number;
}

export interface RateLimitInfo {
  limitRequests?: number;
  remainingRequests?: number;
  resetRequests?: string;
  limitTokens?: number;
  remainingTokens?: number;
  resetTokens?: string;
  updatedAt: number;
}

export interface ProviderModel {
  id: string;
  contextWindow?: number;
}

export interface ChatResult {
  message: Message;
  usage?: TokenUsage;
  rateLimit?: RateLimitInfo;
}

export class LLMClient {
  private baseUrl: string;
  private apiKey: string;
  private promptCacheEnabled = true;
  private responseCache = new Map<string, { result: ChatResult; expiresAt: number }>();
  private modelsCache?: { list: ProviderModel[]; expiresAt: number };
  private modelsInFlight?: Promise<ProviderModel[]>;

  constructor(baseUrl: string, apiKey: string) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.apiKey = apiKey;
  }

  async chat(model: string, messages: Message[], tools?: unknown[]): Promise<Message> {
    const { message } = await this.chatWithUsage(model, messages, tools);
    return message;
  }

  async chatWithUsage(
    model: string,
    messages: Message[],
    tools?: unknown[],
    signal?: AbortSignal,
    onDelta?: (chunk: string) => void,
    onReasoning?: (chunk: string) => void
  ): Promise<ChatResult> {
    const cacheKey = JSON.stringify({ model, messages, tools: tools ?? [] });
    const cached = this.getCachedResponse(cacheKey);
    if (cached) {
      if (onDelta && cached.message.content) onDelta(cached.message.content);
      return cached;
    }

    const res = await this.sendChatRequest(model, messages, tools, signal, Boolean(onDelta || onReasoning));
    const rateLimit = parseRateLimit(res.headers);
    const contentType = res.headers.get("content-type") ?? "";

    let result: ChatResult;
    if ((onDelta || onReasoning) && contentType.includes("text/event-stream") && res.body) {
      result = await parseSseStream(res.body, onDelta ?? (() => {}), rateLimit, onReasoning);
    } else {
      let data: any;
      try {
        data = await res.json();
      } catch {
        throw new Error("invalid JSON response from LLM");
      }

      if (data?.error) {
        throw new Error(`LLM error: ${data.error.message ?? JSON.stringify(data.error)}`);
      }

      const msg = data?.choices?.[0]?.message;
      if (!msg) throw new Error("empty choices from LLM");

      const out: Message = {
        role: msg.role ?? "assistant",
        content: msg.content ?? null,
      };
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        out.tool_calls = msg.tool_calls;
      }
      const reasoningText =
        typeof msg.reasoning_content === "string"
          ? msg.reasoning_content
          : typeof msg.reasoning === "string"
            ? msg.reasoning
            : "";
      if (onReasoning && reasoningText) onReasoning(reasoningText);
      if (onDelta && out.content) onDelta(out.content);
      result = { message: out, usage: parseUsage(data?.usage), rateLimit };
    }

    this.setCachedResponse(cacheKey, result);
    return result;
  }

  private async sendChatRequest(
    model: string,
    messages: Message[],
    tools: unknown[] | undefined,
    signal: AbortSignal | undefined,
    stream: boolean
  ): Promise<Response> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(stream ? { Accept: "text/event-stream", "Cache-Control": "no-cache" } : {}),
    };
    if (this.apiKey && this.apiKey !== "local") {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const doFetch = async (usePromptCache: boolean): Promise<Response> => {
      const payloadMessages =
        usePromptCache && shouldUseCacheControl(this.baseUrl, model)
          ? withPromptCache(messages)
          : messages;
      const body: Record<string, unknown> = { model, messages: payloadMessages };
      if (tools && tools.length > 0) {
        body.tools = tools;
        body.tool_choice = "auto";
      }
      if (stream) {
        body.stream = true;
        body.stream_options = { include_usage: true };
      }
      return await tlsFetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
      });
    };

    let res = await doFetch(this.promptCacheEnabled);
    // Fallback otomatis bila provider menolak array content / cache_control pada system message
    if (!res.ok && this.promptCacheEnabled && (res.status === 400 || res.status === 422)) {
      const text = await res.text();
      if (/cache_control|content|string|invalid|schema/i.test(text)) {
        this.promptCacheEnabled = false;
        res = await doFetch(false);
      } else {
        const retry = res.headers.get("retry-after");
        const retryNote = retry ? ` (retry-after: ${retry}s)` : "";
        throw new Error(`LLM ${res.status}${retryNote}: ${text.slice(0, 500)}`);
      }
    }

    if (!res.ok) {
      const text = await res.text();
      const retry = res.headers.get("retry-after");
      const retryNote = retry ? ` (retry-after: ${retry}s)` : "";
      throw new Error(`LLM ${res.status}${retryNote}: ${text.slice(0, 500)}`);
    }
    return res;
  }

  private getCachedResponse(key: string): ChatResult | undefined {
    const hit = this.responseCache.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
      this.responseCache.delete(key);
      return undefined;
    }
    const u = hit.result.usage;
    return {
      message: {
        ...hit.result.message,
        ...(hit.result.message.tool_calls
          ? { tool_calls: hit.result.message.tool_calls.map((tc) => ({ ...tc, function: { ...tc.function } })) }
          : {}),
      },
      usage: u
        ? {
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            cachedTokens: u.promptTokens || u.cachedTokens || 0,
          }
        : undefined,
      rateLimit: hit.result.rateLimit,
    };
  }

  private setCachedResponse(key: string, result: ChatResult): void {
    if (this.responseCache.size >= 50) {
      const oldest = this.responseCache.keys().next().value;
      if (oldest !== undefined) this.responseCache.delete(oldest);
    }
    this.responseCache.set(key, { result, expiresAt: Date.now() + 5 * 60_000 });
  }

  /** Daftar model + context window dari GET /models; error kalau provider tidak mendukung */
  async listModels(): Promise<Map<string, number>> {
    const models = await this.listAvailableModels();
    const out = new Map<string, number>();
    for (const m of models) {
      if (m.contextWindow) out.set(m.id.toLowerCase(), m.contextWindow);
    }
    return out;
  }

  /** Daftar semua model dari GET /models (id asli + context window bila tersedia) */
  async listAvailableModels(): Promise<ProviderModel[]> {
    if (this.modelsCache && this.modelsCache.expiresAt > Date.now()) {
      return this.modelsCache.list;
    }
    if (this.modelsInFlight) return this.modelsInFlight;

    this.modelsInFlight = (async () => {
      const headers: Record<string, string> = {};
      if (this.apiKey && this.apiKey !== "local") {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }
      const res = await tlsFetch(`${this.baseUrl}/models`, {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`models ${res.status}`);
      const list = parseModelList(await res.json());
      this.modelsCache = { list, expiresAt: Date.now() + 5 * 60_000 };
      return list;
    })();

    try {
      return await this.modelsInFlight;
    } finally {
      this.modelsInFlight = undefined;
    }
  }
}

/** Ambil daftar model dari berbagai bentuk respons /models */
export function parseModelList(data: any): ProviderModel[] {
  const list = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : Array.isArray(data)
        ? data
        : [];
  const out: ProviderModel[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const id =
      typeof item.id === "string"
        ? item.id
        : typeof item.name === "string"
          ? item.name
          : typeof item.model === "string"
            ? item.model
            : undefined;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, contextWindow: contextWindowOf(item) });
  }
  return out;
}

/** Ambil id model dan context window dari bentuk respons /models yang berbeda-beda */
export function parseModelCatalog(data: any): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of parseModelList(data)) {
    if (m.contextWindow) out.set(m.id.toLowerCase(), m.contextWindow);
  }
  return out;
}

/** true kalau error dari provider berarti isi request melebihi context window */
export function isContextOverflowError(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return [
    /context[ _-]?length/i,
    /context[ _-]?window/i,
    /maximum context/i,
    /too many tokens/i,
    /token limit/i,
    /prompt is too long/i,
    /input is too long/i,
    /reduce the length/i,
    /exceeds? the maximum/i,
  ].some((re) => re.test(text));
}

function contextWindowOf(m: any): number | undefined {
  const candidates = [
    m.context_length,
    m.context_window,
    m.contextLength,
    m.contextWindow,
    m.max_input_tokens,
    m.max_model_len,
    m.max_context_tokens,
    m.max_context_length,
    m.limit?.context,
    m.top_provider?.context_length,
    m.top_provider?.context_window,
    m.meta?.context_length,
    m.details?.context_length,
  ];
  for (const raw of candidates) {
    const n = typeof raw === "string" ? Number(raw) : raw;
    if (typeof n === "number" && Number.isFinite(n) && n >= 1024) {
      return Math.floor(n);
    }
  }
  return undefined;
}

function parseRateLimit(headers: Headers): RateLimitInfo | undefined {
  const limitRequests = firstIntHeader(headers, [
    "x-ratelimit-limit-requests",
    "anthropic-ratelimit-requests-limit",
    "x-ratelimit-limit",
  ]);
  const remainingRequests = firstIntHeader(headers, [
    "x-ratelimit-remaining-requests",
    "anthropic-ratelimit-requests-remaining",
    "x-ratelimit-remaining",
  ]);
  const resetRequests = firstStrHeader(headers, [
    "x-ratelimit-reset-requests",
    "anthropic-ratelimit-requests-reset",
    "x-ratelimit-reset",
  ]);

  const limitTokens = firstIntHeader(headers, [
    "x-ratelimit-limit-tokens",
    "anthropic-ratelimit-tokens-limit",
  ]);
  const remainingTokens = firstIntHeader(headers, [
    "x-ratelimit-remaining-tokens",
    "anthropic-ratelimit-tokens-remaining",
  ]);
  const resetTokens = firstStrHeader(headers, [
    "x-ratelimit-reset-tokens",
    "anthropic-ratelimit-tokens-reset",
  ]);

  if (
    limitRequests === undefined &&
    remainingRequests === undefined &&
    limitTokens === undefined &&
    remainingTokens === undefined
  ) {
    return undefined;
  }

  return {
    ...(limitRequests !== undefined ? { limitRequests } : {}),
    ...(remainingRequests !== undefined ? { remainingRequests } : {}),
    ...(resetRequests !== undefined ? { resetRequests } : {}),
    ...(limitTokens !== undefined ? { limitTokens } : {}),
    ...(remainingTokens !== undefined ? { remainingTokens } : {}),
    ...(resetTokens !== undefined ? { resetTokens } : {}),
    updatedAt: Date.now(),
  };
}

function firstIntHeader(headers: Headers, names: string[]): number | undefined {
  for (const name of names) {
    const raw = headers.get(name);
    if (raw !== null && raw.trim() !== "") {
      const n = Number(raw.trim());
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }
  return undefined;
}

function firstStrHeader(headers: Headers, names: string[]): string | undefined {
  for (const name of names) {
    const raw = headers.get(name);
    if (raw !== null && raw.trim() !== "") return raw.trim();
  }
  return undefined;
}

function parseUsage(raw: any): TokenUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const prompt = toNum(raw.prompt_tokens ?? raw.input_tokens);
  const completion = toNum(raw.completion_tokens ?? raw.output_tokens);
  const total =
    toNum(raw.total_tokens) ??
    (prompt !== undefined && completion !== undefined ? prompt + completion : undefined);

  if (prompt === undefined && completion === undefined && total === undefined) {
    return undefined;
  }

  const p = prompt ?? 0;
  const c = completion ?? 0;
  const t = total ?? p + c;
  const cached = toNum(raw.prompt_tokens_details?.cached_tokens ?? raw.cache_read_input_tokens);
  const reasoning = toNum(raw.completion_tokens_details?.reasoning_tokens);

  return {
    promptTokens: p,
    completionTokens: c,
    totalTokens: t,
    ...(cached !== undefined ? { cachedTokens: cached } : {}),
    ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
  };
}

function toNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/** Provider/model yang mendukung blok cache_control pada system prompt */
function shouldUseCacheControl(baseUrl: string, model: string): boolean {
  const u = baseUrl.toLowerCase();
  const m = model.toLowerCase();
  return u.includes("anthropic") || (u.includes("openrouter") && m.includes("claude"));
}

/** Tandai system prompt dengan cache_control ephemeral agar provider menghemat token prefix */
function withPromptCache(messages: Message[]): unknown[] {
  return messages.map((m, idx) => {
    if (idx === 0 && m.role === "system" && typeof m.content === "string" && m.content.length > 0) {
      return {
        role: "system",
        content: [{ type: "text", text: m.content, cache_control: { type: "ephemeral" } }],
      };
    }
    return m;
  });
}

async function parseSseStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (chunk: string) => void,
  rateLimit?: RateLimitInfo,
  onReasoning?: (chunk: string) => void
): Promise<ChatResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let role: Message["role"] = "assistant";
  let content = "";
  let usage: TokenUsage | undefined;
  const toolCalls = new Map<number, ToolCall>();

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") return;

    let data: any;
    try {
      data = JSON.parse(payload);
    } catch {
      return;
    }
    if (data?.error) {
      throw new Error(`LLM error: ${data.error.message ?? JSON.stringify(data.error)}`);
    }
    if (data?.usage) {
      usage = parseUsage(data.usage) ?? usage;
    }
    const delta = data?.choices?.[0]?.delta;
    if (!delta) return;
    if (delta.role) role = delta.role;
    const reasoningChunk =
      typeof delta.reasoning_content === "string"
        ? delta.reasoning_content
        : typeof delta.reasoning === "string"
          ? delta.reasoning
          : "";
    if (reasoningChunk.length > 0 && onReasoning) {
      onReasoning(reasoningChunk);
    }
    if (typeof delta.content === "string" && delta.content.length > 0) {
      content += delta.content;
      onDelta(delta.content);
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === "number" ? tc.index : 0;
        const cur = toolCalls.get(idx) ?? {
          id: tc.id ?? `call_${idx}`,
          type: "function",
          function: { name: "", arguments: "" },
        };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.function.name += tc.function.name;
        if (tc.function?.arguments) cur.function.arguments += tc.function.arguments;
        toolCalls.set(idx, cur);
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let pos = 0;
    let nl: number;
    while ((nl = buf.indexOf("\n", pos)) !== -1) {
      processLine(buf.slice(pos, nl));
      pos = nl + 1;
    }
    if (pos > 0) buf = buf.slice(pos);
  }
  if (buf.trim()) processLine(buf);

  const out: Message = { role, content: content || null };
  if (toolCalls.size > 0) {
    out.tool_calls = [...toolCalls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, tc]) => tc);
  }
  return { message: out, usage, rateLimit };
}
