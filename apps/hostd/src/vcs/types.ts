import type { ChangedFile, VcsKind, VcsStatus } from "@projai/contracts";

/**
 * One version-control system on this computer (roadmap 16). Everything hostd does with checkouts goes through this
 * interface, so supporting another system (SVN, roadmap 18) is a new file in this folder plus its `VcsKind`.
 * Paths may start with "~" (this computer's home) where noted.
 */
export interface Vcs {
  kind: VcsKind;
  /** The entry that marks a checkout's root folder (".git": a folder in clones, a file in worktrees). */
  marker: string;
  /** Whether `dir` is inside a checkout of this system. */
  detect(dir: string): Promise<boolean>;
  /** Status; with `fetch`, after updating from the server first. */
  status(dir: string, fetch: boolean): Promise<VcsStatus>;
  /** The files it tracks plus untracked ones that aren't ignored, relative with "/"; throws outside a checkout. */
  files(root: string): Promise<string[]>;
  /** Files changed since revision `base` (null: the current one), untracked included; `base` comes back resolved. */
  changes(root: string, base: string | null): Promise<{ base: string | null; files: ChangedFile[] }>;
  /** Files as they were at `rev`, base64 (null: not in that revision). */
  show(root: string, rev: string, files: string[]): Promise<{ files: { rel: string; data: string | null }[] }>;
  /**
   * A separate checkout of `repo` with `branch` in `dir` ("~" allowed). Where making a missing branch changes the
   * server (SVN), it is made only with `serverBranch`; otherwise this fails with "NEEDS_SERVER_BRANCH <url>: …".
   */
  checkoutAdd(repo: string, dir: string, branch: string, opts?: { serverBranch?: boolean }): Promise<{ dir: string; newBranch: boolean }>;
  /** What removing a separate checkout would lose. */
  checkoutState(dir: string): Promise<{ dirty: number; unpushed: number }>;
  /** Removes a separate checkout made from `repo` (with `force`: even with changes); the branch stays. */
  checkoutRemove(repo: string, dir: string, force: boolean): Promise<void>;
}
