import fs from "node:fs/promises";
import path from "node:path";
import { parseSkillFrontmatter, skillSlug, type SkillInfo } from "@projai/contracts";
import { expandHome } from "./paths.ts";

/**
 * Skill directories: reading the skills in one (on the computer that holds it). The hub bundles them and every
 * computer's projAI Claude plugin carries them (integration.ts).
 */

const MAX_FILE = 1024 * 1024;
const MAX_TOTAL = 8 * 1024 * 1024;
const SKIP = new Set([".git", "node_modules", ".DS_Store"]);

async function skillAt(dir: string, rel: string): Promise<SkillInfo | null> {
  const text = await fs.readFile(path.join(dir, rel, "SKILL.md"), "utf8").catch(() => null);
  if (text === null) return null;
  const fm = parseSkillFrontmatter(text);
  return { name: fm.name ?? path.basename(path.join(dir, rel)), description: fm.description ?? "", rel };
}

export async function scanSkills(dirInput: string): Promise<{ dir: string; skills: SkillInfo[] }> {
  const dir = path.resolve(expandHome(dirInput.trim()));
  const st = await fs.stat(dir).catch(() => null);
  if (!st?.isDirectory()) throw new Error(`${dir} isn't a folder on this computer`);
  // The folder is one skill, or holds skill folders.
  const self = await skillAt(dir, "");
  if (self) return { dir, skills: [self] };
  const skills: SkillInfo[] = [];
  for (const e of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory() || SKIP.has(e.name)) continue;
    const s = await skillAt(dir, e.name);
    if (s) skills.push(s);
  }
  return { dir, skills };
}

async function walk(root: string): Promise<string[]> {
  const out: string[] = [];
  const queue = [""];
  while (queue.length) {
    const rel = queue.shift()!;
    for (const e of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) queue.push(p);
      else if (e.isFile()) out.push(p);
    }
  }
  return out.sort();
}

/** Every skill's files, as `<skill name>/<file>` (files over 1 MB are left out; at most 8 MB in all). */
export async function readSkills(dirInput: string) {
  const { dir, skills } = await scanSkills(dirInput);
  const files: { rel: string; data: string }[] = [];
  let total = 0;
  for (const s of skills) {
    const folder = path.join(dir, s.rel);
    for (const rel of await walk(folder)) {
      const st = await fs.stat(path.join(folder, rel));
      if (st.size > MAX_FILE) continue;
      total += st.size;
      if (total > MAX_TOTAL) throw new Error(`The skills in ${dir} are larger than 8 MB`);
      files.push({ rel: `${skillSlug(s.name)}/${rel}`, data: (await fs.readFile(path.join(folder, rel))).toString("base64") });
    }
  }
  return { skills, files };
}
