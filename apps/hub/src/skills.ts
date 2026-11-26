import { createHash } from "node:crypto";
import { skillSlug, type SkillBundle, type SkillInfo } from "@projai/contracts";
import type { HostManager } from "./hostManager.ts";
import type { Store } from "./store.ts";

/**
 * Skill directories from Settings → Skills: listed for Settings, and gathered into one bundle (read on the computers
 * that hold them) that every agent gets when it starts, wherever it runs.
 */

const CACHE_MS = 20_000;

export class SkillService {
  private cache: { at: number; key: string; result: Promise<{ bundle: SkillBundle | null; problems: string[] }> } | null = null;

  constructor(
    private store: Store,
    private hosts: HostManager,
    private log: (m: string) => void,
  ) {}

  private where(hostId: string, path: string) {
    const h = this.store.getHost(hostId);
    return `${path} on ${h ? (h.kind === "local" ? "this computer" : h.name) : "a removed computer"}`;
  }

  /** Each directory's skills, or why it couldn't be read. */
  async list(): Promise<{ hostId: string; path: string; skills: SkillInfo[]; error: string | null }[]> {
    return Promise.all(
      this.store.getHubSettings().skillDirs.map(async (d) => {
        try {
          const r = await (await this.hosts.peer(d.hostId)).call("skills.scan", { dir: d.path }, { timeoutMs: 30_000 });
          return { ...d, skills: r.skills, error: null };
        } catch (err) {
          return { ...d, skills: [], error: err instanceof Error ? err.message : String(err) };
        }
      }),
    );
  }

  /** All skills for an agent that is starting (cached briefly), and what couldn't be included. */
  bundle(): Promise<{ bundle: SkillBundle | null; problems: string[] }> {
    const dirs = this.store.getHubSettings().skillDirs;
    const key = JSON.stringify(dirs);
    if (this.cache && this.cache.key === key && Date.now() - this.cache.at < CACHE_MS) return this.cache.result;
    const result = this.gather(dirs);
    this.cache = { at: Date.now(), key, result };
    return result;
  }

  private async gather(dirs: { hostId: string; path: string }[]) {
    if (!dirs.length) return { bundle: null, problems: [] };
    const problems: string[] = [];
    const skills: SkillBundle["skills"] = [];
    const files: SkillBundle["files"] = [];
    const taken = new Set<string>();
    for (const d of dirs) {
      try {
        const r = await (await this.hosts.peer(d.hostId)).call("skills.read", { dir: d.path }, { timeoutMs: 60_000 });
        for (const s of r.skills) {
          const slug = skillSlug(s.name);
          if (taken.has(slug)) {
            problems.push(`"${s.name}" in ${this.where(d.hostId, d.path)} has the same name as an earlier skill, so it was left out`);
            continue;
          }
          taken.add(slug);
          skills.push({ name: s.name, description: s.description });
          files.push(...r.files.filter((f) => f.rel.startsWith(`${slug}/`)));
        }
      } catch (err) {
        problems.push(`Skills in ${this.where(d.hostId, d.path)} couldn't be read: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!skills.length) return { bundle: null, problems };
    const h = createHash("sha256");
    for (const f of files) h.update(f.rel).update("\0").update(f.data).update("\0");
    for (const s of skills) h.update(s.name).update("\0").update(s.description).update("\0");
    const bundle = { hash: h.digest("hex").slice(0, 16), skills, files };
    if (problems.length) this.log(`[skills] ${problems.join("; ")}`);
    return { bundle, problems };
  }
}
