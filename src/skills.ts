import { readdirSync, readFileSync, existsSync, mkdirSync, writeFileSync, statSync, cpSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { tlsFetch } from "./tls";
import { spawnSync } from "node:child_process";

export interface SkillInfo {
  name: string;
  description: string;
  file: string;
}

/** Folder skill workspace + global (.nusa-forge, .agents, .claude, skills/) */
export function skillDirs(cwd: string): string[] {
  const home = homedir();
  const candidates = [
    join(cwd, ".nusa-forge", "skills"),
    join(cwd, ".agents", "skills"),
    join(cwd, ".claude", "skills"),
    join(cwd, "skills"),
    join(home, ".nusa-forge", "skills"),
    join(home, ".agents", "skills"),
    join(home, ".claude", "skills"),
  ];
  const seen = new Set<string>();
  return candidates.filter((d) => {
    const r = resolve(d);
    if (seen.has(r)) return false;
    seen.add(r);
    return true;
  });
}

export function globalSkillsDir(): string {
  return join(homedir(), ".nusa-forge", "skills");
}

function frontmatter(text: string): { name?: string; description?: string; body: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { body: text };
  const name = m[1].match(/^name:\s*(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, "");
  const desc = m[1].match(/^description:\s*(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, "");
  return { name, description: desc, body: text.slice(m[0].length) };
}

function parseSkillFile(file: string, fallbackName: string): SkillInfo {
  const { name, description, body } = frontmatter(readFileSync(file, "utf8"));
  const firstLine = body.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith("#"));
  return {
    name: fallbackName || name || "skill",
    description: description ?? (firstLine?.trim().slice(0, 120) || "(tanpa deskripsi)"),
    file: resolve(file),
  };
}

export function listSkills(cwd: string): SkillInfo[] {
  const out: SkillInfo[] = [];
  const seen = new Set<string>();
  for (const dir of skillDirs(cwd)) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const key = entry.name.toLowerCase();
      if (seen.has(key)) continue;
      const file = join(dir, entry.name, "SKILL.md");
      if (!existsSync(file)) continue;
      seen.add(key);
      out.push(parseSkillFile(file, entry.name));
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function readSkill(cwd: string, name: string): SkillInfo | undefined {
  return listSkills(cwd).find((s) => s.name.toLowerCase() === name.toLowerCase());
}

export function createSkill(cwd: string, name: string): SkillInfo {
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(name)) {
    throw new Error("nama skill hanya huruf, angka, dan tanda minus");
  }
  const dir = join(cwd, "skills", name);
  const file = join(dir, "SKILL.md");
  if (existsSync(file)) throw new Error(`skill '${name}' sudah ada: ${file}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    file,
    `---\nname: ${name}\ndescription: jelaskan kapan skill ini dipakai\n---\n\n# ${name}\n\nTulis instruksi skill di sini.\n`,
    "utf8"
  );
  return { name, description: "jelaskan kapan skill ini dipakai", file: resolve(file) };
}

function sanitizeSkillName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "external-skill";
}

function findSkillDirs(root: string, depth = 0): string[] {
  if (depth > 3 || !existsSync(root)) return [];
  if (existsSync(join(root, "SKILL.md"))) return [root];
  const found: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    found.push(...findSkillDirs(join(root, entry.name), depth + 1));
  }
  return found;
}

function parseGitHubSource(source: string): { repoUrl: string; subpath?: string } | undefined {
  const ghUrl = source.match(/^https?:\/\/github\.com\/([^/]+\/[^/#?]+?)(?:\.git)?(?:\/tree\/[^/]+\/(.+))?\/?$/i);
  if (ghUrl) {
    return { repoUrl: `https://github.com/${ghUrl[1]}.git`, subpath: ghUrl[2] };
  }
  const shorthand = source.match(/^([a-z0-9_.-]+\/[a-z0-9_.-]+)(?:\/(.+))?$/i);
  if (shorthand && !source.startsWith(".") && !source.startsWith("/") && !source.includes("\\")) {
    return { repoUrl: `https://github.com/${shorthand[1]}.git`, subpath: shorthand[2] };
  }
  return undefined;
}

/**
 * Pasang skill dari luar:
 * - path lokal ke folder skill / repo skills / file SKILL.md
 * - URL langsung ke file SKILL.md
 * - repo GitHub (`owner/repo` atau `https://github.com/owner/repo`)
 */
export async function installExternalSkill(
  cwd: string,
  source: string,
  opts?: { global?: boolean }
): Promise<SkillInfo[]> {
  const src = source.trim().replace(/^["']|["']$/g, "");
  if (!src) throw new Error("sumber skill kosong");

  const targetRoot = opts?.global ? globalSkillsDir() : join(cwd, ".nusa-forge", "skills");
  mkdirSync(targetRoot, { recursive: true });

  // 1. Path lokal
  const localPath = resolve(cwd, src);
  if (existsSync(localPath)) {
    const st = statSync(localPath);
    if (st.isFile()) {
      const content = readFileSync(localPath, "utf8");
      const fm = frontmatter(content);
      const name = sanitizeSkillName(fm.name || basename(dirname(localPath)));
      const destDir = join(targetRoot, name);
      mkdirSync(destDir, { recursive: true });
      const destFile = join(destDir, "SKILL.md");
      writeFileSync(destFile, content, "utf8");
      return [parseSkillFile(destFile, name)];
    }
    const dirs = findSkillDirs(localPath);
    if (dirs.length === 0) throw new Error(`tidak ditemukan SKILL.md di ${localPath}`);
    return dirs.map((d) => {
      const fm = frontmatter(readFileSync(join(d, "SKILL.md"), "utf8"));
      const name = sanitizeSkillName(fm.name || basename(d));
      const destDir = join(targetRoot, name);
      cpSync(d, destDir, { recursive: true, force: true });
      return parseSkillFile(join(destDir, "SKILL.md"), name);
    });
  }

  // 2. Repo GitHub (owner/repo atau https://github.com/owner/repo)
  const gh = parseGitHubSource(src);
  if (gh) {
    const tmp = join(tmpdir(), `nusa-skill-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
    try {
      const res = spawnSync("git", ["clone", "--depth", "1", gh.repoUrl, tmp], {
        encoding: "utf8",
        timeout: 30_000,
      });
      if (res.status !== 0) {
        throw new Error(res.stderr?.trim() || `gagal clone ${gh.repoUrl}`);
      }
      const scanRoot = gh.subpath ? join(tmp, gh.subpath) : tmp;
      const dirs = findSkillDirs(scanRoot);
      if (dirs.length === 0) throw new Error(`tidak ditemukan SKILL.md di ${src}`);
      return dirs.map((d) => {
        const fm = frontmatter(readFileSync(join(d, "SKILL.md"), "utf8"));
        const name = sanitizeSkillName(fm.name || basename(d));
        const destDir = join(targetRoot, name);
        cpSync(d, destDir, { recursive: true, force: true });
        return parseSkillFile(join(destDir, "SKILL.md"), name);
      });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  // 3. URL langsung ke SKILL.md
  if (/^https?:\/\//i.test(src)) {
    const res = await tlsFetch(src, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`gagal unduh skill (${res.status}): ${src}`);
    const content = await res.text();
    const fm = frontmatter(content);
    const urlParts = new URL(src).pathname.split("/").filter(Boolean);
    const parentSeg = urlParts.length >= 2 ? urlParts[urlParts.length - 2] : urlParts[0];
    const name = sanitizeSkillName(fm.name || parentSeg || "remote-skill");
    const destDir = join(targetRoot, name);
    mkdirSync(destDir, { recursive: true });
    const destFile = join(destDir, "SKILL.md");
    writeFileSync(destFile, content, "utf8");
    return [parseSkillFile(destFile, name)];
  }

  throw new Error(`sumber skill tidak ditemukan: ${src}`);
}