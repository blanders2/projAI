import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cloneFolderName, validBranchName } from "@projai/contracts";
import { GIT_ENV } from "./git.ts";
import { inside } from "./locationFiles.ts";

/**
 * Work-item workspaces on this computer: a directory with fresh clones on the item's branch, and moving it into the
 * archive with the session logs when the item is done.
 */

/** "~" and "~/x" are this computer's home. */
export function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(os.homedir(), p.slice(2));
  return p;
}

function git(cwd: string | null, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", cwd ? ["-C", cwd, ...args] : args, { env: GIT_ENV, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const detail = String(stderr || err.message).trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ");
      reject(new Error((err as { killed?: boolean }).killed ? `git ${args[0]} took too long` : detail || `git ${args[0]} failed`));
    });
  });
}

const exists = (p: string) =>
  fs.stat(p).then(
    () => true,
    () => false,
  );

export async function createWorkspace(dirInput: string, branch: string, remotes: string[]) {
  if (!validBranchName(branch)) throw new Error(`"${branch}" isn't a valid branch name`);
  const dir = path.resolve(expandHome(dirInput.trim()));
  const st = await fs.stat(dir).catch(() => null);
  if (st && !st.isDirectory()) throw new Error(`${dir} exists and isn't a folder`);
  await fs.mkdir(dir, { recursive: true });
  const clones: { remote: string; path: string | null; error: string | null; newBranch: boolean }[] = [];
  for (const remote of remotes) {
    const target = path.join(dir, cloneFolderName(remote));
    try {
      if (remote.startsWith("-")) throw new Error("Not a git remote");
      if (await exists(target)) throw new Error(`${target} already exists`);
      await git(null, ["clone", "--quiet", "--", remote, target], 15 * 60_000);
      // The item's branch: the remote's if it has one (someone started it), else a new one from the default branch.
      const onRemote = await git(target, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], 10_000).then(
        () => true,
        () => false,
      );
      await git(target, onRemote ? ["checkout", "--quiet", branch] : ["checkout", "--quiet", "-b", branch], 60_000);
      clones.push({ remote, path: target, error: null, newBranch: !onRemote });
    } catch (err) {
      clones.push({ remote, path: null, error: err instanceof Error ? err.message : String(err), newBranch: false });
    }
  }
  return { dir, clones };
}

export async function archiveWorkspace(dirInput: string, archiveDirInput: string, files: { rel: string; content: string }[]) {
  const dir = path.resolve(expandHome(dirInput));
  const archiveDir = path.resolve(expandHome(archiveDirInput));
  if (!(await fs.stat(dir).catch(() => null))?.isDirectory()) throw new Error(`The workspace folder ${dir} isn't there`);
  if (archiveDir === dir || archiveDir.startsWith(dir + path.sep)) throw new Error("The archive can't be inside the workspace");
  await fs.mkdir(archiveDir, { recursive: true });
  let target = path.join(archiveDir, path.basename(dir));
  for (let n = 2; await exists(target); n++) target = path.join(archiveDir, `${path.basename(dir)}-${n}`);
  try {
    await fs.rename(dir, target);
  } catch (err) {
    // Another disk: copy, then remove the original.
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    await fs.cp(dir, target, { recursive: true, verbatimSymlinks: true });
    await fs.rm(dir, { recursive: true, force: true });
  }
  for (const f of files) {
    const abs = inside(target, f.rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, f.content);
  }
  return { path: target };
}
