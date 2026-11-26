import { z } from "zod";
import { reduceTranscript, type TranscriptItem } from "./transcript.ts";
import type { Session, StoredEvent } from "./model.ts";

/**
 * Work-item workspaces: a directory for one work item on one computer, with the project's repositories cloned into
 * it on a branch named after the item. The clones become repository instances associated with the item. When the
 * item is done, the directory moves into an archive folder together with the sessions' logs.
 */

export const Workspace = z.object({
  id: z.string(),
  projectId: z.string(),
  hostId: z.string(),
  /** The directory on that computer (absolute, its own path format). */
  path: z.string(),
  itemKey: z.string(),
  itemRef: z.string(),
  itemTitle: z.string(),
  itemUrl: z.string().nullable(),
  branch: z.string(),
  /** The repository instances cloned into it. */
  repoIds: z.array(z.string()),
  status: z.enum(["active", "archived"]),
  /** Where it went when archived. */
  archivedPath: z.string().nullable(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Workspace = z.infer<typeof Workspace>;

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

/** Folder name for an item's workspace: "123-login-times-out", or the title alone for items without a number. */
export function workspaceDirName(item: { ref: string; title: string }): string {
  const n = numberOf(item.ref);
  const slug = slugify(item.title, 40) || "work-item";
  return n ? `${n}-${slug}` : slug;
}

/** Branch for an item: "fix/123-login-times-out" for bugs, "feature/…" otherwise. */
export function workItemBranch(item: { ref: string; title: string; kind: string | null }): string {
  const prefix = item.kind && /bug|defect|fix/i.test(item.kind) ? "fix" : "feature";
  return `${prefix}/${workspaceDirName(item)}`;
}

/** Whether `name` is a branch name git accepts (the common rules of `git check-ref-format`). */
export function validBranchName(name: string): boolean {
  if (!name || name.length > 200) return false;
  if (/[\s~^:?*[\\\x00-\x1f\x7f]|\.\.|@\{|\/\/|^\/|\/$|\.$|\.lock$|^-|^@$/.test(name)) return false;
  return !name.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"));
}

/** Where a new workspace goes by default: `<root>/<project>/<item folder>`, in the root's own separator style. */
export function defaultWorkspacePath(root: string, projectName: string, item: { ref: string; title: string }): string {
  const sep = /^[a-zA-Z]:[\\/]/.test(root) || root.includes("\\") ? "\\" : "/";
  const base = root.replace(/[\\/]+$/, "");
  return [base, slugify(projectName, 40) || "project", workspaceDirName(item)].join(sep);
}

/** A repository name as a folder name inside a workspace (from its clone URL's last part). */
export function cloneFolderName(url: string): string {
  const last = url.replace(/[\\/]+$/, "").split(/[\\/:]/).pop() ?? "repo";
  return last.replace(/\.git$/i, "") || "repo";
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
