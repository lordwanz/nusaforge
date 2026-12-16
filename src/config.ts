import { readFileSync, existsSync, mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { isModelLevel, type ModelLevel } from "./agent";
import type { McpServerConfig } from "./mcp";
import { setTlsRuntime } from "./tls";

export interface Config {
  apiKey: string;
  baseUrl: string;
  model: string;
  modelLevel: ModelLevel;
  systemPrompt?: string;
  maxIterations: number;
  allowShell: boolean;
  contextLimit?: number;
  tokenBudget?: number;
  tlsInsecure?: boolean;
  tlsCaFile?: string;
  mcpServers?: Record<string, McpServerConfig>;
}

const DEFAULT: Config = {
  apiKey: "",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
  modelLevel: "high",
  maxIterations: 25,
  allowShell: false,
};

export function configPath(): string {
  const base =
    process.env.XDG_CONFIG_HOME ??
    (process.platform === "win32"
      ? process.env.APPDATA ?? join(homedir(), "AppData", "Roaming")
      : join(homedir(), ".config"));
  return join(base, "nusa-forge", "config.json");
}

/** Hanya pakai env kalau non-empty dan bukan placeholder (fix bug wizard / config tertimpa) */
function isPlaceholderKey(v: string): boolean {
  const s = v.trim();
  return s === "" || s === "sk-..." || s === "your-api-key";
}

function envOr(name: string, fallback: string): string {
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : fallback;
}

function envKeyOr(name: string, fallback: string): string {
  const v = process.env[name];
  return v && !isPlaceholderKey(v) ? v.trim() : fallback;
}

export function configExists(): boolean {
  return existsSync(configPath());
}

export function loadConfig(): Config {
  const cfg: Config = { ...DEFAULT };
  const path = configPath();

  if (existsSync(path)) {
    try {
      const raw = JSON.parse(readFileSync(path, "utf8"));
      if (raw && typeof raw === "object") {
        if (typeof raw.apiKey === "string") cfg.apiKey = raw.apiKey;
        if (typeof raw.baseUrl === "string" && raw.baseUrl.trim()) cfg.baseUrl = raw.baseUrl.trim();
        if (typeof raw.model === "string" && raw.model.trim()) cfg.model = raw.model.trim();
        if (typeof raw.modelLevel === "string" && isModelLevel(raw.modelLevel)) cfg.modelLevel = raw.modelLevel;
        if (typeof raw.systemPrompt === "string" && raw.systemPrompt.trim()) {
          cfg.systemPrompt = raw.systemPrompt;
        }
        if (typeof raw.maxIterations === "number" && Number.isFinite(raw.maxIterations) && raw.maxIterations >= 1) {
          cfg.maxIterations = Math.floor(raw.maxIterations);
        }
        if (typeof raw.contextLimit === "number" && Number.isFinite(raw.contextLimit) && raw.contextLimit >= 1024) {
          cfg.contextLimit = Math.floor(raw.contextLimit);
        }
        if (typeof raw.tokenBudget === "number" && Number.isFinite(raw.tokenBudget) && raw.tokenBudget >= 100) {
          cfg.tokenBudget = Math.floor(raw.tokenBudget);
        }
        if (typeof raw.allowShell === "boolean") cfg.allowShell = raw.allowShell;
        if (typeof raw.tlsInsecure === "boolean") cfg.tlsInsecure = raw.tlsInsecure;
        if (typeof raw.tlsCaFile === "string" && raw.tlsCaFile.trim()) {
          cfg.tlsCaFile = raw.tlsCaFile.trim();
        }
        if (raw.mcpServers && typeof raw.mcpServers === "object" && !Array.isArray(raw.mcpServers)) {
          cfg.mcpServers = raw.mcpServers as Record<string, McpServerConfig>;
        }
      }
    } catch (e) {
      console.warn(`warn: config parse error at ${path}:`, e);
    }
  }

  // env override HANYA kalau non-empty (dan key bukan placeholder)
  cfg.apiKey  = envKeyOr("NUSA_FORGE_API_KEY", cfg.apiKey);
  if (!cfg.apiKey) cfg.apiKey = envKeyOr("OPENAI_API_KEY", "");
  cfg.baseUrl = envOr("NUSA_FORGE_BASE_URL", cfg.baseUrl);
  cfg.model   = envOr("NUSA_FORGE_MODEL", cfg.model);

  const levelEnv = process.env.NUSA_FORGE_LEVEL?.trim().toLowerCase();
  if (levelEnv && isModelLevel(levelEnv)) cfg.modelLevel = levelEnv;

  const shellEnv = process.env.NUSA_FORGE_ALLOW_SHELL?.trim().toLowerCase();
  if (shellEnv === "1" || shellEnv === "true") cfg.allowShell = true;
  else if (shellEnv === "0" || shellEnv === "false") cfg.allowShell = false;

  setTlsRuntime({ insecure: Boolean(cfg.tlsInsecure), caFile: cfg.tlsCaFile });
  return cfg;
}

export function saveConfig(cfg: Config): string {
  const path = configPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  return path;
}

/** Perbarui sebagian field di config.json tanpa menimpa field lain */
export function updateConfig(patch: Partial<Config>): string {
  const path = configPath();
  let base: Record<string, unknown> = {};
  if (existsSync(path)) {
    try {
      const raw = JSON.parse(readFileSync(path, "utf8"));
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        base = raw as Record<string, unknown>;
      }
    } catch {
      base = {};
    }
  } else {
    base = { ...loadConfig() };
  }
  const next = { ...base, ...patch };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(next, null, 2) + "\n", "utf8");
  return path;
}

export function deleteConfig(): void {
  const path = configPath();
  if (existsSync(path)) unlinkSync(path);
}