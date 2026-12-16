import { Agent } from "./agent";
import type { Config } from "./config";
import { readAgent, type AgentDefinition } from "./agents";
import type {
  AgentBridge,
  DiscussRequest,
  SpawnRequest,
  TeamTasksRequest,
} from "./tools";

type Status = "running" | "done" | "error" | "cancelled";

// root = depth 1; anak pada depth 2 tidak diberi bridge, jadi rekursi berhenti
const MAX_DEPTH = 2;

interface Handle {
  name: string;
  description: string;
  agent: Agent;
  status: Status;
  busy: boolean;
  report?: string;
  parent?: Agent;
  controller?: AbortController;
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "subagent"
  );
}

export class Orchestrator {
  private handles = new Map<string, Handle>();

  constructor(private cfg: Config, private cwd: string) {}

  bridgeFor(owner: Agent, depth: number): AgentBridge {
    return {
      task: (req) => this.task(req, owner, depth),
      send: (to, msg) => this.send(to, msg, owner),
      cancel: (to) => this.cancel(to),
      list: () => this.list(),
      discuss: (req, signal) => this.discuss(req, owner, signal),
      teamTasks: (req, signal) => this.teamTasks(req, owner, signal),
    };
  }

  list(): Array<{ name: string; description: string; status: string; report?: string }> {
    return [...this.handles.values()].map((h) => ({
      name: h.name,
      description: h.description,
      status: h.status,
      report: h.report,
    }));
  }

  async task(req: SpawnRequest, parent: Agent, depth: number): Promise<string> {
    const def = req.agent ? readAgent(this.cwd, req.agent) : undefined;
    if (req.agent && !def) return `error: agent '${req.agent}' tidak ditemukan`;
    const name = this.uniqueName(def?.name ?? slug(req.description));
    const child = await this.makeAgent(def, parent);
    if (req.fork) {
      child.inheritHistory(parent.messagesList());
      if (def?.system) child.setSystemPrompt(def.system);
    }
    if (depth + 1 < MAX_DEPTH) child.attachOrchestrator(this, depth + 1);
    const handle: Handle = {
      name,
      description: req.description,
      agent: child,
      status: "running",
      busy: true,
      parent,
    };
    this.handles.set(name, handle);

    if (req.background) {
      this.startRun(handle, req.prompt);
      return `subagent '${name}' berjalan di background (cek list_agents / kirim lewat send_message)`;
    }

    handle.controller = new AbortController();
    const signal = handle.controller.signal;
    try {
      const out = await child.run(req.prompt, (line) => console.error(`[${name}]${line}`), signal);
      handle.status = "done";
      handle.report = out;
      handle.busy = false;
      return out;
    } catch (e: any) {
      handle.busy = false;
      if (signal.aborted) {
        handle.status = "cancelled";
        handle.report = "dibatalkan";
        throw new Error("aborted");
      }
      handle.status = "error";
      handle.report = `error: ${e.message}`;
      throw e;
    } finally {
      parent.absorb(child);
    }
  }

  send(to: string, message: string, owner: Agent): string {
    const handle = this.handles.get(to);
    if (!handle) return `error: subagent '${to}' tidak ditemukan (lihat list_agents)`;
    handle.parent = handle.parent ?? owner;
    if (handle.busy) {
      handle.agent.queueMessage(message);
      return `pesan diantrikan ke subagent '${to}'`;
    }
    this.startRun(handle, message);
    return `pesan dikirim ke subagent '${to}'`;
  }

  cancel(to: string): string {
    const handle = this.handles.get(to);
    if (!handle) return `error: subagent '${to}' tidak ditemukan (lihat list_agents)`;
    if (!handle.busy) return `subagent '${to}' sudah ${handle.status}`;
    handle.controller?.abort();
    return `subagent '${to}' dibatalkan`;
  }

  async discuss(
    req: DiscussRequest,
    parent: Agent,
    signal?: AbortSignal,
    onEvent?: (line: string) => void
  ): Promise<string> {
    if (req.participants.length < 2) {
      return "error: diskusi multi-agent membutuhkan minimal 2 peserta";
    }
    const rounds = Math.max(1, Math.min(4, Math.floor(req.rounds ?? 2)));
    const participants = await Promise.all(
      req.participants.map(async (p) => {
        const def = p.agent ? readAgent(this.cwd, p.agent) : readAgent(this.cwd, p.name);
        const child = await this.makeAgent(def, parent, p.model);
        const roleDesc = p.role ?? def?.description ?? p.name;
        const baseSys =
          def?.system ??
          child.messagesList().find((m) => m.role === "system")?.content ??
          "";
        child.setSystemPrompt(
          `${baseSys}\n\nKamu adalah "${p.name}" (${roleDesc}) dalam diskusi tim multi-agent. Berikan analisis tajam, tanggapi poin rekanmu secara konstruktif, dan tetap ringkas.`
        );
        return { name: p.name, role: roleDesc, model: child.getModel(), agent: child };
      })
    );

    const transcript: Array<{ round: number; name: string; role: string; model: string; text: string }> = [];
    try {
      for (let r = 1; r <= rounds; r++) {
        for (const p of participants) {
          if (signal?.aborted) throw new Error("aborted");
          const board =
            transcript.length > 0
              ? transcript
                  .map((e) => `[Ronde ${e.round} · ${e.name} (${e.role})]\n${e.text}`)
                  .join("\n\n---\n\n")
              : "(belum ada tanggapan — kamu pembicara pertama)";

          const roundGuide =
            r === 1
              ? "Berikan pandangan awal, usulan, dan potensi risiko dari sudut pandang peranmu."
              : r === rounds
                ? "Ini ronde terakhir: tanggapi argumen rekanmu, selesaikan perbedaan, dan rumuskan rekomendasi final."
                : "Tanggapi poin-poin rekanmu di atas: setujui yang kuat, kritisi celahnya, dan pertajam solusi.";

          const prompt = [
            `Topik Diskusi: ${req.topic}`,
            `Ronde: ${r} dari ${rounds}`,
            "",
            "Catatan Diskusi Sejauh Ini:",
            board,
            "",
            `Instruksi untuk ${p.name}: ${roundGuide}`,
          ].join("\n");

          onEvent?.(`[ronde ${r}/${rounds}] ${p.name} [${p.model}] sedang berbicara…`);
          const reply = await p.agent.run(
            prompt,
            (line) => console.error(`[${p.name}]${line}`),
            signal
          );
          transcript.push({ round: r, name: p.name, role: p.role, model: p.model, text: reply.trim() });
          onEvent?.(`[${p.name} · ${p.model}]\n${reply.trim()}`);
        }
      }
    } finally {
      for (const p of participants) parent.absorb(p.agent);
    }

    const lines = [`# Diskusi Multi-Agent: ${req.topic}`, ""];
    for (let r = 1; r <= rounds; r++) {
      lines.push(`## Ronde ${r}`);
      for (const entry of transcript.filter((t) => t.round === r)) {
        lines.push(`### ${entry.name} (${entry.role} · ${entry.model})`);
        lines.push(entry.text);
        lines.push("");
      }
    }
    return lines.join("\n").trim();
  }

  async teamTasks(
    req: TeamTasksRequest,
    parent: Agent,
    signal?: AbortSignal,
    onEvent?: (line: string) => void
  ): Promise<string> {
    if (req.tasks.length === 0) return "error: daftar tugas tim kosong";

    const prepared = await Promise.all(
      req.tasks.map(async (item) => {
        const def = item.agent ? readAgent(this.cwd, item.agent) : readAgent(this.cwd, item.name);
        if (item.agent && !def) {
          return { item, handle: undefined as Handle | undefined, error: `agent '${item.agent}' tidak ditemukan` };
        }
        const unique = this.uniqueName(slug(item.name));
        const child = await this.makeAgent(def, parent, item.model);
        if (item.role) {
          const baseSys =
          def?.system ??
          child.messagesList().find((m) => m.role === "system")?.content ??
          "";
          child.setSystemPrompt(`${baseSys}\n\nPeranmu di tim: ${item.role}`);
        }
        const handle: Handle = {
          name: unique,
          description: item.task.slice(0, 80),
          agent: child,
          status: "running",
          busy: true,
          parent,
        };
        this.handles.set(unique, handle);
        return { item, handle, error: undefined as string | undefined };
      })
    );

    const results = await Promise.all(
      prepared.map(async ({ item, handle, error }) => {
        if (error || !handle) {
          return { name: item.name, task: item.task, ok: false, output: error ?? "gagal inisialisasi" };
        }
        onEvent?.(`[tim] ${handle.name} mulai mengerjakan: ${item.task}`);
        try {
          const out = await handle.agent.run(
            item.task,
            (line) => console.error(`[${handle.name}]${line}`),
            signal
          );
          handle.status = "done";
          handle.report = out;
          handle.busy = false;
          onEvent?.(`[tim] ${handle.name} selesai`);
          return { name: handle.name, task: item.task, ok: true, output: out.trim() };
        } catch (e: any) {
          handle.busy = false;
          handle.status = signal?.aborted ? "cancelled" : "error";
          const msg = `error: ${e.message}`;
          handle.report = msg;
          return { name: handle.name, task: item.task, ok: false, output: msg };
        } finally {
          parent.absorb(handle.agent);
        }
      })
    );

    const lines = [`# Hasil Tugas Tim (${results.length} agen)`, ""];
    for (const r of results) {
      lines.push(`## ${r.name} ${r.ok ? "✓" : "✗"}`);
      lines.push(`**Tugas:** ${r.task}`);
      lines.push(r.output);
      lines.push("");
    }

    if (req.discussSummary && results.filter((r) => r.ok).length >= 2) {
      const summaryTopic =
        `Review hasil kerja tim berikut, temukan ketidakkonsistenan atau langkah lanjutan:\n` +
        results.map((r) => `- ${r.name} (${r.task}): ${r.output.slice(0, 500)}`).join("\n");
        const review = await this.discuss(
        {
          topic: summaryTopic,
          participants: req.tasks.map((t) => ({ name: t.name, role: t.role, agent: t.agent, model: t.model })),
          rounds: 1,
        },
        parent,
        signal,
        onEvent
      );
      lines.push(review);
    }

    return lines.join("\n").trim();
  }

  private startRun(handle: Handle, input: string): void {
    handle.busy = true;
    handle.status = "running";
    const controller = new AbortController();
    handle.controller = controller;
    const signal = controller.signal;
    handle.agent
      .run(input, (line) => console.error(`[${handle.name}]${line}`), signal)
      .then((out) => {
        handle.status = "done";
        handle.report = out;
        handle.busy = false;
        handle.parent?.absorb(handle.agent);
        handle.parent?.queueMessage(`[subagent ${handle.name} selesai]\n${out}`);
      })
      .catch((e: any) => {
        handle.busy = false;
        if (signal.aborted) {
          handle.status = "cancelled";
          handle.report = "dibatalkan";
        } else {
          handle.status = "error";
          handle.report = `error: ${e.message}`;
        }
        handle.parent?.absorb(handle.agent);
      });
  }

  private async makeAgent(
    def: AgentDefinition | undefined,
    parent: Agent,
    modelOverride?: string
  ): Promise<Agent> {
    const agent = new Agent({ ...this.cfg });
    // subagent biasa pakai model sesi induk; multi-agent bisa tentukan model per peserta
    agent.setModel(modelOverride || parent.getModel() || this.cfg.model);
    if (def?.system) agent.setSystemPrompt(def.system);
    if (def?.maxIterations) agent.setMaxIterations(def.maxIterations);
    if (def?.tools) agent.setAllowedTools(def.tools);
    if (def?.mcp) await agent.initMcp();
    return agent;
  }

  private uniqueName(base: string): string {
    let name = base;
    let i = 2;
    while (this.handles.has(name)) name = `${base}-${i++}`;
    return name;
  }
}
