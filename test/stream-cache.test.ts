import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listAgents } from "../src/agents";
import { LLMClient } from "../src/client";
import { Agent } from "../src/agent";

type Handler = (req: Request, body: any) => Response | Promise<Response>;
let handler: Handler = () => Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    if (req.method === "GET") {
      return handler(req, null);
    }
    const body = await req.json();
    return handler(req, body);
  },
});

afterAll(() => server.stop(true));

const baseUrl = `http://localhost:${server.port}/v1`;

describe("built-in agents", () => {
  test("planner dan reviewer bawaan tersedia di workspace kosong", () => {
    const empty = mkdtempSync(join(tmpdir(), "nf-builtin-"));
    const agents = listAgents(empty);
    const names = agents.map((a) => a.name);
    expect(names).toContain("planner");
    expect(names).toContain("reviewer");
    const planner = agents.find((a) => a.name === "planner")!;
    expect(planner.tools).toEqual(["read_file", "list_dir", "find_files", "grep"]);
    expect(planner.system).toContain("persetujuan");
  });
});

describe("streaming & caching", () => {
  test("SSE stream mengirim delta bertahap dan merakit tool_calls + usage", async () => {
    handler = (_req, body) => {
      expect(body.stream).toBe(true);
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "Halo " } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: "dunia!" } }] })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{ delta: { tool_calls: [{ index: 0, id: "tc1", function: { name: "read_file", arguments: '{"path":' } }] } }],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"a.ts"}' } }] } }],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 80 } },
        })}\n\n`,
        `data: [DONE]\n\n`,
      ].join("");
      return new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
    };

    const client = new LLMClient(baseUrl, "test");
    const chunks: string[] = [];
    const res = await client.chatWithUsage(
      "test-model",
      [{ role: "system", content: "sys" }, { role: "user", content: "hi" }],
      undefined,
      undefined,
      (c) => chunks.push(c)
    );

    expect(chunks.join("")).toBe("Halo dunia!");
    expect(res.message.content).toBe("Halo dunia!");
    expect(res.message.tool_calls?.[0].function.name).toBe("read_file");
    expect(res.message.tool_calls?.[0].function.arguments).toBe('{"path":"a.ts"}');
    expect(res.usage?.cachedTokens).toBe(80);
  });

  test("SSE stream meneruskan reasoning_content / reasoning ke onReasoning", async () => {
    handler = () => {
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", reasoning_content: "pikir " } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning: "dulu" } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: "jawab" } }] })}\n\n`,
        `data: [DONE]\n\n`,
      ].join("");
      return new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
    };

    const client = new LLMClient(baseUrl, "test");
    const thinking: string[] = [];
    const chunks: string[] = [];
    const res = await client.chatWithUsage(
      "test-model",
      [{ role: "user", content: "hi" }],
      undefined,
      undefined,
      (c) => chunks.push(c),
      (r) => thinking.push(r)
    );

    expect(thinking.join("")).toBe("pikir dulu");
    expect(chunks.join("")).toBe("jawab");
    expect(res.message.content).toBe("jawab");
  });

  test("prompt cache fallback otomatis saat ditolak, dan response cache menghemat token", async () => {
    let hits = 0;
    handler = (_req, body) => {
      hits++;
      if (Array.isArray(body.messages[0]?.content)) {
        return new Response("cache_control not supported", { status: 400 });
      }
      return Response.json({
        choices: [{ message: { role: "assistant", content: "hemat" } }],
        usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
      });
    };

    const client = new LLMClient(`http://localhost:${server.port}/openrouter`, "test");
    const msgs = [{ role: "system" as const, content: "sys" }, { role: "user" as const, content: "sama" }];

    const first = await client.chatWithUsage("anthropic/claude-sonnet-4", msgs);
    expect(first.message.content).toBe("hemat");
    expect(first.usage?.promptTokens).toBe(50);
    expect(hits).toBe(2); // 1x cache_control (400) + 1x fallback

    const second = await client.chatWithUsage("anthropic/claude-sonnet-4", msgs);
    expect(second.message.content).toBe("hemat");
    expect(second.usage?.promptTokens).toBe(0);
    expect(second.usage?.cachedTokens).toBe(50);
    expect(hits).toBe(2); // tidak hit server lagi
  });

  test("fetchAvailableModels mengambil semua model provider termasuk tanpa metadata context", async () => {
    handler = () =>
      Response.json({
        data: [
          { id: "deepseek-chat", context_length: 64000 },
          { id: "custom-model" },
        ],
      });

    const agent = new Agent({
      apiKey: "test",
      baseUrl,
      model: "deepseek-chat",
      modelLevel: "high",
      maxIterations: 4,
      allowShell: false,
    });
    const list = await agent.fetchAvailableModels();
    expect(list.map((m) => m.id)).toEqual(["custom-model", "deepseek-chat"]);
    expect(agent.getContextLimit()).toBe(64000);
  });
});
