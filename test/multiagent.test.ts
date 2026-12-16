import { afterAll, describe, expect, test } from "bun:test";
import { Agent } from "../src/agent";
import type { Config } from "../src/config";
import { Orchestrator } from "../src/orchestrator";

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
    const message = step ? await step(body) : { role: "assistant", content: "unscripted" };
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

describe("multi-agent", () => {
  test("discuss_agents menjalankan diskusi multi-ronde dan meneruskan catatan ronde sebelumnya", async () => {
    const seenBoards: string[] = [];
    script = [
      // Parent memanggil tool discuss_agents
      () =>
        toolCall("discuss_agents", {
          topic: "Pilih database untuk MVP",
          rounds: 2,
          participants: [
            { name: "Architect", role: "Fokus skalabilitas" },
            { name: "Pragmatist", role: "Fokus kecepatan rilis" },
          ],
        }),
      // Ronde 1: Architect
      (b) => {
        seenBoards.push(b.messages.at(-1).content);
        return { role: "assistant", content: "Usul saya PostgreSQL." };
      },
      // Ronde 1: Pragmatist (harus melihat usul Architect)
      (b) => {
        seenBoards.push(b.messages.at(-1).content);
        return { role: "assistant", content: "SQLite lebih cepat untuk MVP, tapi Postgres oke." };
      },
      // Ronde 2: Architect
      (b) => {
        seenBoards.push(b.messages.at(-1).content);
        return { role: "assistant", content: "Sepakat pakai Postgres managed." };
      },
      // Ronde 2: Pragmatist
      (b) => {
        seenBoards.push(b.messages.at(-1).content);
        return { role: "assistant", content: "Setuju, final PostgreSQL." };
      },
      // Parent merangkum hasil diskusi
      (b) => {
        const toolResult = b.messages.find((m: any) => m.role === "tool")?.content ?? "";
        expect(toolResult).toContain("Ronde 1");
        expect(toolResult).toContain("Ronde 2");
        expect(toolResult).toContain("Architect");
        expect(toolResult).toContain("Pragmatist");
        return { role: "assistant", content: "Kesimpulan: PostgreSQL." };
      },
    ];

    const parent = new Agent({ ...config });
    parent.attachOrchestrator(new Orchestrator(config, process.cwd()));

    const out = await parent.run("Diskusikan pilihan DB");
    expect(out).toBe("Kesimpulan: PostgreSQL.");
    expect(seenBoards[1]).toContain("Usul saya PostgreSQL.");
    expect(seenBoards[2]).toContain("SQLite lebih cepat");
    expect(seenBoards[3]).toContain("Sepakat pakai Postgres managed.");
  });

  test("team_tasks membagi tugas paralel ke beberapa agen dan mendukung ringkasan diskusi", async () => {
    const orch = new Orchestrator(config, process.cwd());
    const parent = new Agent({ ...config });
    parent.attachOrchestrator(orch);

    script = [
      // Dua tugas paralel (urutan request bisa salah satu dulu)
      (b) => {
        const userText = b.messages.at(-1).content as string;
        if (userText.includes("skema")) {
          return { role: "assistant", content: "Skema tabel users selesai." };
        }
        return { role: "assistant", content: "Audit keamanan endpoint selesai." };
      },
      (b) => {
        const userText = b.messages.at(-1).content as string;
        if (userText.includes("skema")) {
          return { role: "assistant", content: "Skema tabel users selesai." };
        }
        return { role: "assistant", content: "Audit keamanan endpoint selesai." };
      },
      // Cross-review ronde 1 (discussSummary: true)
      () => ({ role: "assistant", content: "Review: skema sudah sesuai audit." }),
      () => ({ role: "assistant", content: "Review: tidak ada celah tersisa." }),
    ];

    const out = await orch.teamTasks(
      {
        tasks: [
          { name: "db-agent", role: "Database Designer", task: "Buat skema tabel users" },
          { name: "sec-agent", role: "Security Auditor", task: "Audit keamanan endpoint" },
        ],
        discussSummary: true,
      },
      parent
    );

    expect(out).toContain("Hasil Tugas Tim (2 agen)");
    expect(out).toContain("Skema tabel users selesai.");
    expect(out).toContain("Audit keamanan endpoint selesai.");
    expect(out).toContain("Diskusi Multi-Agent");
  });

  test("discuss dan teamTasks memakai model spesifik per peserta bila dipilih", async () => {
    const orch = new Orchestrator(config, process.cwd());
    const parent = new Agent({ ...config });
    parent.attachOrchestrator(orch);

    const seenModels: string[] = [];
    script = [
      (b) => {
        seenModels.push(b.model);
        return { role: "assistant", content: "Pendapat model A." };
      },
      (b) => {
        seenModels.push(b.model);
        return { role: "assistant", content: "Pendapat model B." };
      },
      (b) => {
        seenModels.push(b.model);
        return { role: "assistant", content: "Tugas model A beres." };
      },
      (b) => {
        seenModels.push(b.model);
        return { role: "assistant", content: "Tugas model B beres." };
      },
    ];

    const disc = await orch.discuss(
      {
        topic: "Tes pilih model",
        rounds: 1,
        participants: [
          { name: "model-a", model: "claude-sonnet-4-5" },
          { name: "model-b", model: "deepseek-reasoner" },
        ],
      },
      parent
    );
    expect(disc).toContain("claude-sonnet-4-5");
    expect(disc).toContain("deepseek-reasoner");

    const team = await orch.teamTasks(
      {
        tasks: [
          { name: "task-a", model: "claude-sonnet-4-5", task: "Kerjakan bagian A" },
          { name: "task-b", model: "deepseek-reasoner", task: "Kerjakan bagian B" },
        ],
      },
      parent
    );
    expect(team).toContain("Tugas model A beres.");
    expect(team).toContain("Tugas model B beres.");
    expect(seenModels).toContain("claude-sonnet-4-5");
    expect(seenModels).toContain("deepseek-reasoner");
  });
});
