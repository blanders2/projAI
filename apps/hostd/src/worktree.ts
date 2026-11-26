import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { validBranchName } from "@projai/contracts";
import { GIT_ENV } from "./git.ts";
import { expandHome } from "./paths.ts";

/**
 * Git worktrees on this computer (roadmap 17): another checkout of an instance on its own branch, sharing the
 * instance's history, so making one is instant and needs no download.
 */

function git(cwd: string, args: string[], timeoutMs = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", cwd, ...args], { env: GIT_ENV, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      reject(new Error(String(stderr || err.message).trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ") || `git ${args[0]} failed`));
    });
  });
}

const has = (cwd: string, ref: string) =>
  git(cwd, ["rev-parse", "--verify", "--quiet", ref], 10_000).then(
    () => true,
    () => false,
  );

/** Checks out `branch` in a new worktree at `dir`: the local branch, else the remote's (tracking it), else a new one. */
export async function worktreeAdd(repo: string, dirInput: string, branch: string) {
  if (!validBranchName(branch)) throw new Error(`"${branch}" isn't a valid branch name`);
  const dir = path.resolve(expandHome(dirInput.trim()));
  const entries = await fs.readdir(dir).catch(() => null);
  if (entries && entries.length) throw new Error(`${dir} already exists and isn't empty`);
  await fs.mkdir(path.dirname(dir), { recursive: true });
  if (await has(repo, `refs/heads/${branch}`)) {
    await git(repo, ["worktree", "add", dir, branch]);
    return { dir, newBranch: false };
  }
  if (await has(repo, `refs/remotes/origin/${branch}`)) {
    await git(repo, ["worktree", "add", "--track", "-b", branch, dir, `origin/${branch}`]);
    return { dir, newBranch: false };
  }
  await git(repo, ["worktree", "add", "-b", branch, dir]);
  return { dir, newBranch: true };
}

/** What removing it would lose: changed or untracked files, and commits on no remote. */
export async function worktreeState(dirInput: string) {
  const dir = path.resolve(expandHome(dirInput));
  if (!(await fs.stat(dir).catch(() => null))) return { dirty: 0, unpushed: 0 };
  const status = await git(dir, ["status", "--porcelain"]);
  const unpushed = await git(dir, ["rev-list", "--count", "HEAD", "--not", "--remotes"]).catch(() => "0");
  return { dirty: status.split("\n").filter(Boolean).length, unpushed: Number(unpushed.trim()) || 0 };
}

/** `git worktree remove` (the branch stays); a worktree whose folder is already gone is pruned instead. */
export async function worktreeRemove(repo: string, dirInput: string, force: boolean) {
  const dir = path.resolve(expandHome(dirInput));
  if (!(await fs.stat(dir).catch(() => null))) await git(repo, ["worktree", "prune"]);
  else await git(repo, ["worktree", "remove", ...(force ? ["--force"] : []), dir]);
}
