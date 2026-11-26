import type { WorkItem } from "@projai/contracts";
import { call } from "./hub.ts";

/**
 * Makes worktrees (separate checkouts). An SVN branch that doesn't exist yet would be a new commit on the server,
 * seen by everyone, so you're asked first; only then is it made (`serverBranch`).
 */
export async function createWorktrees(sourceRepoIds: string[], branch: string, item: WorkItem | null) {
  const first = await call("worktrees.create", { sourceRepoIds, branch, item });
  const needs = first.failed.filter((f) => f.needsServerBranch);
  if (!needs.length) return first;
  const ok = confirm(
    `"${branch}" doesn't exist on the SVN server yet. Make it?\n\n${needs.map((f) => `• ${f.needsServerBranch}`).join("\n")}\n\n` +
      "This is a commit on the server (an svn copy of the current checkout), seen by everyone using the repository.",
  );
  const others = first.failed.filter((f) => !f.needsServerBranch);
  if (!ok) {
    if (!first.repos.length) throw new Error("No worktree made: the SVN branch wasn't created.");
    return { repos: first.repos, failed: [...others, ...needs.map((f) => ({ ...f, error: "Not made: you didn't create the SVN branch" }))] };
  }
  const second = await call("worktrees.create", { sourceRepoIds: needs.map((f) => f.repoId), branch, item, serverBranch: true });
  return { repos: [...first.repos, ...second.repos], failed: [...others, ...second.failed] };
}
