import { Agent } from "./agent";
import type { Config } from "./config";
import { readAgent, type AgentDefinition } from "./agents";
import type { AgentBridge, SpawnRequest } from "./tools";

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

  private async makeAgent(def: AgentDefinition | undefined, parent: Agent): Promise<Agent> {
    const agent = new Agent({ ...this.cfg });
    // subagent selalu pakai model sesi induk; model di file agent diabaikan
    agent.setModel(parent.getModel() || this.cfg.model);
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
