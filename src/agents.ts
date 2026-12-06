import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface AgentDefinition {
  name: string;
  description: string;
  /** allowlist tool; kosong berarti semua tool default */
  tools?: string[];
  maxIterations?: number;
  /** izinkan subagent memakai server MCP dari config */
  mcp?: boolean;
  /** isi body file dijadikan system prompt subagent */
  system?: string;
  file: string;
}

/** Folder definisi agent: .nusa-forge/agents di workspace, lalu agents/ */
export function agentDirs(cwd: string): string[] {
  return [join(cwd, ".nusa-forge", "agents"), join(cwd, "agents")];
}

function parseDoc(text: string): { meta: Record<string, string>; body: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  return { meta, body: text.slice(m[0].length) };
}

function firstLine(body: string): string | undefined {
  return body
    .split(/\r?\n/)
    .find((l) => l.trim() && !l.trim().startsWith("#"))
    ?.trim()
    .slice(0, 120);
}

export function listAgents(cwd: string): AgentDefinition[] {
  const out: AgentDefinition[] = [];
  const seen = new Set<string>();
  for (const dir of agentDirs(cwd)) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
      const file = join(dir, entry.name);
      const { meta, body } = parseDoc(readFileSync(file, "utf8"));
      const name = (meta.name ?? entry.name.replace(/\.md$/i, "")).toLowerCase();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const tools = meta.tools
        ?.split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const maxIter = Number(meta.max_iterations ?? meta.maxiterations);
      out.push({
        name,
        description: meta.description ?? firstLine(body) ?? "(tanpa deskripsi)",
        tools: tools && tools.length > 0 ? tools : undefined,
        maxIterations: Number.isFinite(maxIter) && maxIter >= 1 ? Math.floor(maxIter) : undefined,
        mcp: meta.mcp === "true" || undefined,
        system: body.trim() || undefined,
        file: resolve(file),
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function readAgent(cwd: string, name: string): AgentDefinition | undefined {
  return listAgents(cwd).find((a) => a.name === name.toLowerCase());
}
