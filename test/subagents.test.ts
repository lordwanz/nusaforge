import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "../src/agent";
import type { Config } from "../src/config";
import { Orchestrator } from "../src/orchestrator";

/** Satu langkah skrip per request /chat/completions; menerima body, mengembalikan message */
type Step = (body: any) => Record<string, unknown> | Promise<Record<string, unknown>>;
let script: Step[] = [];

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    if (!new URL(req.url).pathname.endsWith("/chat/completions")) {
      return new Response("not found", { status: 404 });
    }
    const body = await req.json();
    const step = script.shift();
    const message = step
      ? await step(body)
      : { role: "assistant", content: "unscripted" };
    return Response.json({ choices: [{ message }] });
  },
});

afterAll(() => server.stop(true));

const config: Config = {
  apiKey: "test",
  baseUrl: `http://localhost:${server.port}/v1`,
  model: "test-model",
  modelLevel: "high",
  maxIterations: 4,
  allowShell: false,
};

const toolCall = (name: string, args: Record<string, unknown>) => ({
  role: "assistant",
  content: null,
  tool_calls: [{ id: `call_${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }],
});

describe("subagent", () => {
  test("task menjalankan anak lalu hasilnya dipakai parent, usage digabung", async () => {
    script = [
      () => toolCall("task", { description: "child", prompt: "kerjakan" }),
      () => ({ role: "assistant", content: "child-done" }),
      () => ({ role: "assistant", content: "parent-done" }),
    ];
    const agent = new Agent(config);
    const orch = new Orchestrator(config, process.cwd());
    agent.attachOrchestrator(orch);

    expect(await agent.run("mulai")).toBe("parent-done");
    expect(agent.subagents().map((s) => s.status)).toEqual(["done"]);
    expect(agent.getSessionUsage().requests).toBe(3);
  });

  test("definisi agent membatasi tool dan memasang system prompt", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "nf-agents-"));
    mkdirSync(join(cwd, ".nusa-forge", "agents"), { recursive: true });
    writeFileSync(
      join(cwd, ".nusa-forge", "agents", "reviewer.md"),
      `---\nname: reviewer\ndescription: baca saja\ntools: read_file, grep\nmax_iterations: 2\n---\nYou are a reviewer.\n`
    );

    let childTools: string[] = [];
    let childSystem = "";
    script = [
      () => toolCall("task", { description: "review", prompt: "review", agent: "reviewer" }),
      (b) => {
        childTools = (b.tools ?? []).map((t: any) => t.function.name);
        childSystem = b.messages[0]?.content ?? "";
        return { role: "assistant", content: "reviewed" };
      },
      () => ({ role: "assistant", content: "selesai" }),
    ];
    const agent = new Agent(config);
    const orch = new Orchestrator(config, cwd);
    agent.attachOrchestrator(orch);

    expect(await agent.run("review")).toBe("selesai");
    expect(childTools).toContain("read_file");
    expect(childTools).toContain("grep");
    expect(childTools).not.toContain("edit_file");
    expect(childTools).not.toContain("task");
    expect(childSystem).toBe("You are a reviewer.");
  });

  test("root bisa spawn, anak level 2 tidak dapat tool task", async () => {
    let rootTools: string[] = [];
    let childTools: string[] = [];
    script = [
      (b) => {
        rootTools = (b.tools ?? []).map((t: any) => t.function.name);
        return toolCall("task", { description: "anak", prompt: "kerja" });
      },
      (b) => {
        childTools = (b.tools ?? []).map((t: any) => t.function.name);
        return { role: "assistant", content: "anak-selesai" };
      },
      () => ({ role: "assistant", content: "induk-selesai" }),
    ];
    const agent = new Agent(config);
    agent.attachOrchestrator(new Orchestrator(config, process.cwd()));

    expect(await agent.run("mulai")).toBe("induk-selesai");
    expect(rootTools).toContain("task");
    expect(childTools).not.toContain("task");
  });

  test("abort me-reject dan cancel menandai handle cancelled", async () => {
    const aborted = new AbortController();
    aborted.abort();
    await expect(new Agent(config).run("x", undefined, aborted.signal)).rejects.toThrow();

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    script = [
      () => toolCall("task", { description: "slow", prompt: "x", background: true }),
      async () => {
        await gate;
        return { role: "assistant", content: "anak-selesai" };
      },
      () => ({ role: "assistant", content: "induk-selesai" }),
    ];
    const agent = new Agent(config);
    const orch = new Orchestrator(config, process.cwd());
    agent.attachOrchestrator(orch);

    expect(await agent.run("mulai")).toBe("induk-selesai");
    expect(orch.cancel("slow")).toContain("dibatalkan");
    await new Promise((r) => setTimeout(r, 20));
    expect(orch.list()[0].status).toBe("cancelled");
    expect(orch.cancel("tidak-ada")).toContain("tidak ditemukan");
    release();
  });

  test("background kembali segera, send_message ke nama asing gagal", async () => {
    script = [
      () => toolCall("task", { description: "latar", prompt: "jalan", background: true }),
      () => ({ role: "assistant", content: "child-done" }),
      () => ({ role: "assistant", content: "parent-done" }),
    ];
    const agent = new Agent(config);
    const orch = new Orchestrator(config, process.cwd());
    agent.attachOrchestrator(orch);

    expect(await agent.run("mulai")).toBe("parent-done");
    const sent = orch.bridgeFor(agent, 0).send("tidak-ada", "hai");
    expect(sent).toContain("tidak ditemukan");
  });

  test("beberapa tool call dalam satu balasan, hasilnya berurutan sesuai id", async () => {
    let toolIds: string[] = [];
    script = [
      () => ({
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "c1", type: "function", function: { name: "list_agents", arguments: "{}" } },
          { id: "c2", type: "function", function: { name: "list_agents", arguments: "{}" } },
        ],
      }),
      (b) => {
        toolIds = (b.messages ?? [])
          .filter((m: any) => m.role === "tool")
          .map((m: any) => m.tool_call_id);
        return { role: "assistant", content: "ok" };
      },
    ];
    const agent = new Agent(config);
    agent.attachOrchestrator(new Orchestrator(config, process.cwd()));

    expect(await agent.run("jalan")).toBe("ok");
    expect(toolIds).toEqual(["c1", "c2"]);
  });

  test("fork mewarisi history parent ke anak", async () => {
    let childSawParent = false;
    script = [
      () => toolCall("task", { description: "forked", prompt: "lanjut", fork: true }),
      (b) => {
        childSawParent = (b.messages ?? []).some((m: any) => m.content === "mulai");
        return { role: "assistant", content: "anak-selesai" };
      },
      () => ({ role: "assistant", content: "induk-selesai" }),
    ];
    const agent = new Agent(config);
    agent.attachOrchestrator(new Orchestrator(config, process.cwd()));

    expect(await agent.run("mulai")).toBe("induk-selesai");
    expect(childSawParent).toBe(true);
  });

  test("subagent pakai model induk walau file agent menyebut model lain", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "nf-model-"));
    mkdirSync(join(cwd, ".nusa-forge", "agents"), { recursive: true });
    writeFileSync(
      join(cwd, ".nusa-forge", "agents", "lain.md"),
      `---\nname: lain\ndescription: coba\nmodel: router/tak-ada\n---\nbody\n`
    );

    let childModel = "";
    script = [
      () => toolCall("task", { description: "m", prompt: "x", agent: "lain" }),
      (b) => {
        childModel = b.model;
        return { role: "assistant", content: "anak" };
      },
      () => ({ role: "assistant", content: "induk" }),
    ];
    const agent = new Agent(config);
    agent.attachOrchestrator(new Orchestrator(config, cwd));

    expect(await agent.run("mulai")).toBe("induk");
    expect(childModel).toBe("test-model");
  });
});
