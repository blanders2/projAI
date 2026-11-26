import { z } from "zod";

/**
 * Skill directories (Settings → Skills): folders of agent skills (each a folder with a SKILL.md, as Claude Code and
 * the Agent Skills format use), on any computer, given to every session of every agent in every project. projAI
 * copies them to the computer the agent runs on: Claude loads them as a plugin; other agents are told where each
 * skill's SKILL.md is and to read it when a task matches.
 */

export const SkillDir = z.object({
  hostId: z.string(),
  /** A folder of skill folders, or one skill's own folder; "~" is that computer's home. */
  path: z.string().min(1),
});
export type SkillDir = z.infer<typeof SkillDir>;

export const SkillInfo = z.object({
  name: z.string(),
  description: z.string(),
  /** The skill's folder relative to the skill directory ("" when the directory is the skill). */
  rel: z.string(),
});
export type SkillInfo = z.infer<typeof SkillInfo>;

/** Every skill's files, as sent to the agent's computer when it starts (`hash` names the copy there). */
export const SkillBundle = z.object({
  hash: z.string(),
  skills: z.array(z.object({ name: z.string(), description: z.string() })),
  /** `<skill name>/<path in its folder>`, base64. */
  files: z.array(z.object({ rel: z.string(), data: z.string() })),
});
export type SkillBundle = z.infer<typeof SkillBundle>;

/** The `name` and `description` from a SKILL.md's YAML front matter (simple `key: value` lines, quotes allowed). */
export function parseSkillFrontmatter(text: string): { name: string | null; description: string | null } {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out: { name: string | null; description: string | null } = { name: null, description: null };
  if (!m) return out;
  const lines = m[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^(name|description):\s*(.*)$/.exec(lines[i]!);
    if (!kv) continue;
    let value = kv[2]!.trim();
    // Folded or literal blocks: the indented lines that follow.
    if (value === ">" || value === "|" || value === ">-" || value === "|-") {
      const block: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) block.push(lines[++i]!.trim());
      value = block.join(" ");
    }
    value = value.replace(/^(['"])([\s\S]*)\1$/, "$2");
    out[kv[1] as "name" | "description"] = value || null;
  }
  return out;
}

/** A skill name usable as a folder and a command name. */
export function skillSlug(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "skill"
  );
}

/** What agents without native skill support are told (with each SKILL.md's path on their computer). */
export function skillsContext(skills: readonly { name: string; description: string; path: string }[]): string {
  if (!skills.length) return "";
  return [
    "Skills you can use (set up in projAI). When a task matches one, read its SKILL.md first and follow it; it may point to more files next to it.",
    ...skills.map((s) => `- ${s.name}: ${s.description} (${s.path})`),
  ].join("\n");
}
