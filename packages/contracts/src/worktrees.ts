import { z } from "zod";
import { reduceTranscript, type TranscriptItem } from "./transcript.ts";
import type { Session, StoredEvent } from "./model.ts";

/**
 * Worktrees (roadmap 17): a separate checkout of a repository instance on its own branch, made with
 * `git worktree add` on the computer that holds the instance (instant, sharing its history). A session can get one,
 * and so can a work item (one per repository, on the item's branch). Sessions linked to a work item keep a log on the
 * computer running projAI (compressed, within a size limit), not on the computers where the work happens.
 */

/** A saved log of a session linked to a work item (the file is on the hub's computer, gzip-compressed Markdown). */
export const SessionLog = z.object({
  id: z.string(),
  projectId: z.string(),
  itemKey: z.string(),
  itemRef: z.string(),
  itemTitle: z.string(),
  sessionId: z.string(),
  sessionTitle: z.string(),
  /** Compressed size on disk. */
  bytes: z.number(),
  savedAt: z.string(),
});
export type SessionLog = z.infer<typeof SessionLog>;

/** Lower-case words joined by "-", at most `max` characters, for folder and branch names. */
export function slugify(text: string, max = 40): string {
  const s = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  return (cut.includes("-") ? cut.slice(0, cut.lastIndexOf("-")) : cut).replace(/-+$/, "");
}

/** The item's number, if its reference has one ("#123", "owner/repo#123" -> "123"). */
const numberOf = (ref: string) => /#(\d+)$/.exec(ref)?.[1] ?? null;

/** A short name for an item: "123-login-times-out", or the title alone for items without a number. */
export function workItemSlug(item: { ref: string; title: string }): string {
  const n = numberOf(item.ref);
  const slug = slugify(item.title, 40) || "work-item";
  return n ? `${n}-${slug}` : slug;
}

/** Branch for an item: "fix/123-login-times-out" for bugs, "feature/…" otherwise. */
export function workItemBranch(item: { ref: string; title: string; kind: string | null }): string {
  const prefix = item.kind && /bug|defect|fix/i.test(item.kind) ? "fix" : "feature";
  return `${prefix}/${workItemSlug(item)}`;
}

/**
 * Where a worktree goes: next to its instance, in `<instance>.worktrees/<branch>` (no setting needed per computer),
 * or under `root` as `<root>/<project>/<branch>/<instance>`; in the instance's own path style ("~" stays for hostd).
 */
export function worktreePath(instancePath: string, instanceName: string, branch: string, root: string | null, projectName: string): string {
  const win = /^[a-zA-Z]:[\\/]/.test(instancePath) || (instancePath.includes("\\") && !instancePath.includes("/"));
  const sep = win ? "\\" : "/";
  const leaf = slugify(branch.replace(/\//g, "-"), 60) || "worktree";
  const name = instanceName.replace(/[\\/:]+/g, "-");
  if (root) return [root.replace(/[\\/]+$/, ""), slugify(projectName, 40) || "project", leaf, name].join(sep);
  const parent = instancePath.replace(/[\\/]+$/, "");
  const cut = Math.max(parent.lastIndexOf("/"), parent.lastIndexOf("\\"));
  const dir = cut >= 0 ? parent.slice(0, cut) : ".";
  return [dir, `${parent.slice(cut + 1)}.worktrees`, leaf].join(sep);
}

/** Whether `name` is a branch name git accepts (the common rules of `git check-ref-format`). */
export function validBranchName(name: string): boolean {
  if (!name || name.length > 200) return false;
  if (/[\s~^:?*[\\\x00-\x1f\x7f]|\.\.|@\{|\/\/|^\/|\/$|\.$|\.lock$|^-|^@$/.test(name)) return false;
  return !name.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"));
}

/**
 * A session's transcript as Markdown, for the archive: your messages, the agent's replies, the tools it used
 * (with titles and status), plans, approvals, notices and errors. Thinking is left out.
 */
export function transcriptMarkdown(session: Pick<Session, "title" | "agent" | "createdAt" | "updatedAt">, events: readonly StoredEvent[], where: string): string {
  const out: string[] = [`# ${session.title}`, "", `- Agent: ${session.agent}`, `- Where: ${where}`, `- Started: ${session.createdAt}`, `- Last activity: ${session.updatedAt}`, ""];
  const quote = (t: string) =>
    t
      .trimEnd()
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n");
  for (const item of reduceTranscript([...events]).items as TranscriptItem[]) {
    switch (item.type) {
      case "user":
        out.push("## You", "", quote(item.text), "");
        break;
      case "agent":
        if (item.text.trim()) out.push(item.text.trim(), "");
        break;
      case "tool":
        out.push(`- **${item.title || item.kind}** (${item.status})`);
        for (const c of item.content) if (c.type === "diff") out.push(`  - changed \`${c.path}\``);
        break;
      case "plan":
        out.push("**Plan**", "", ...item.entries.map((e) => `- [${e.status === "completed" ? "x" : " "}] ${e.content}`), "");
        break;
      case "permission":
        out.push(`- Asked: ${item.title} → ${item.chosen === undefined ? "no answer" : item.chosen === null ? "cancelled" : (item.options.find((o) => o.optionId === item.chosen)?.name ?? item.chosen)}`);
        break;
      case "question":
        out.push(`- Question: ${item.questions.map((q) => q.question).join(" / ")}`);
        break;
      case "command_output":
        out.push("```", item.text.trimEnd(), "```", "");
        break;
      case "turn_end":
        out.push("");
        break;
      case "error":
        out.push(`**Error:** ${item.message}`, "");
        break;
      case "notice":
        out.push(`_${item.message}_`, "");
        break;
      default:
        break;
    }
  }
  return `${out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}
