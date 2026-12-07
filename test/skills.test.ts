import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSkills, readSkill, installExternalSkill, createSkill } from "../src/skills";

describe("skills", () => {
  test("listSkills membaca dari .nusa-forge/skills, .agents/skills, dan skills/ dengan deduplikasi", () => {
    const dir = mkdtempSync(join(tmpdir(), "nf-skills-"));
    try {
      mkdirSync(join(dir, ".agents", "skills", "remotion-best-practices"), { recursive: true });
      writeFileSync(
        join(dir, ".agents", "skills", "remotion-best-practices", "SKILL.md"),
        "---\nname: remotion-best-practices\ndescription: Best practices for Remotion\n---\n\n# Remotion\n",
        "utf8"
      );

      mkdirSync(join(dir, ".nusa-forge", "skills", "remotion-best-practices"), { recursive: true });
      writeFileSync(
        join(dir, ".nusa-forge", "skills", "remotion-best-practices", "SKILL.md"),
        "---\nname: remotion-best-practices\ndescription: Workspace override\n---\n\n# Override\n",
        "utf8"
      );

      createSkill(dir, "custom-skill");

      const found = listSkills(dir);
      const remotion = found.filter((s) => s.name === "remotion-best-practices");
      expect(remotion).toHaveLength(1);
      expect(remotion[0].description).toBe("Workspace override");
      expect(readSkill(dir, "custom-skill")?.name).toBe("custom-skill");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("installExternalSkill memasang multi-skill dari folder luar ke .nusa-forge/skills", async () => {
    const ws = mkdtempSync(join(tmpdir(), "nf-ws-"));
    const ext = mkdtempSync(join(tmpdir(), "nf-ext-"));
    try {
      mkdirSync(join(ext, "skills", "remotion-create"), { recursive: true });
      writeFileSync(
        join(ext, "skills", "remotion-create", "SKILL.md"),
        "---\nname: remotion-create\ndescription: Create a Remotion video\n---\n\n# Create\n",
        "utf8"
      );
      mkdirSync(join(ext, "skills", "remotion-render"), { recursive: true });
      writeFileSync(
        join(ext, "skills", "remotion-render", "SKILL.md"),
        "---\nname: remotion-render\ndescription: Render Remotion video\n---\n\n# Render\n",
        "utf8"
      );

      const installed = await installExternalSkill(ws, ext);
      expect(installed.map((s) => s.name).sort()).toEqual(["remotion-create", "remotion-render"]);
      expect(existsSync(join(ws, ".nusa-forge", "skills", "remotion-create", "SKILL.md"))).toBe(true);
      expect(existsSync(join(ws, ".nusa-forge", "skills", "remotion-render", "SKILL.md"))).toBe(true);
    } finally {
      rmSync(ws, { recursive: true, force: true });
      rmSync(ext, { recursive: true, force: true });
    }
  });
});
