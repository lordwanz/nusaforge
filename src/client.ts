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

export interface ChatResult {
  message: Message;
  usage?: TokenUsage;
  rateLimit?: RateLimitInfo;
}

export class LLMClient {
  private baseUrl: string;
  private apiKey: string;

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
    signal?: AbortSignal
  ): Promise<ChatResult> {
    const body: Record<string, unknown> = { model, messages };
    if (tools && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = "auto";
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey && this.apiKey !== "local") {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
    });

    const rateLimit = parseRateLimit(res.headers);

    if (!res.ok) {
      const text = await res.text();
      const retry = res.headers.get("retry-after");
      const retryNote = retry ? ` (retry-after: ${retry}s)` : "";
      throw new Error(`LLM ${res.status}${retryNote}: ${text.slice(0, 500)}`);
    }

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

    const usage = parseUsage(data?.usage);
    return { message: out, usage, rateLimit };
  }

  /** Daftar model + context window dari GET /models; error kalau provider tidak mendukung */
  async listModels(): Promise<Map<string, number>> {
    const headers: Record<string, string> = {};
    if (this.apiKey && this.apiKey !== "local") {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    const res = await fetch(`${this.baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`models ${res.status}`);
    return parseModelCatalog(await res.json());
  }
}

/** Ambil id model dan context window dari bentuk respons /models yang berbeda-beda */
export function parseModelCatalog(data: any): Map<string, number> {
  const list = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : Array.isArray(data)
        ? data
        : [];
  const out = new Map<string, number>();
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
    if (!id) continue;
    const window = contextWindowOf(item);
    if (window) out.set(id.toLowerCase(), window);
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
