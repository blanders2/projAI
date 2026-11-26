import type { LocationKind, VcsKind } from "./model.ts";

/**
 * The version-control layer (roadmap 16), as the hub and UI see it. Each system is implemented in hostd
 * (`apps/hostd/src/vcs/<kind>.ts`) behind one interface; everything else asks "is this location versioned?" and
 * names things with the words below, instead of assuming git.
 */

export interface VcsInfo {
  /** Shown to people: "Git". */
  name: string;
  /** What one version is called: "commit" (git), "revision" (SVN). */
  revision: string;
  /** What a separate checkout made by projAI is called: "worktree" (git). */
  checkout: string;
  /** Whether there are local commits, so "ahead" and "unpushed" mean something. */
  localCommits: boolean;
}

export const VCS_INFO: Record<VcsKind, VcsInfo> = {
  git: { name: "Git", revision: "commit", checkout: "worktree", localCommits: true },
  svn: { name: "SVN", revision: "revision", checkout: "checkout", localCommits: false },
};

/** Whether a location is a checkout of a version-control system (not a plain folder). */
export function isVersioned<T extends { kind: LocationKind }>(repo: T): repo is T & { kind: VcsKind } {
  return repo.kind !== "folder";
}

/** A revision for display: a commit sha shortened to 7 characters, a revision number as it is. */
export function shortRevision(revision: string): string {
  return /^[0-9a-f]{40,64}$/.test(revision) ? revision.slice(0, 7) : revision;
}
