import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { normalizeRemote, parsePorcelainV2, pickRemoteUrl, validBranchName, type ChangedFile } from "@projai/contracts";
import { expandHome } from "../paths.ts";
import type { Vcs } from "./types.ts";

/** Git, through the `git` command (no library, so it behaves like the user's own git and its config). */

export const GIT_ENV: NodeJS.ProcessEnv = {
  ...withoutAskpass(process.env),
  // Never block on a credential prompt; there is no terminal attached.
  GIT_TERMINAL_PROMPT: "0",
  // Nor open a password window (KDE's ksshaskpass, GNOME's seahorse): an empty GIT_ASKPASS makes git skip
  // core.askPass and SSH_ASKPASS too, so a fetch that needs a password fails instead of asking on every poll.
  GIT_ASKPASS: "",
  GCM_INTERACTIVE: "never",
  LC_ALL: "C",
};

/** The environment without password-window programs (ssh would open SSH_ASKPASS for a key's passphrase). */
function withoutAskpass(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { SSH_ASKPASS: _a, SSH_ASKPASS_REQUIRE: _b, ...rest } = env;
  return rest;
}

function git(cwd: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", cwd, ...args], { env: GIT_ENV, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const detail = String(stderr || err.message).trim().split(/\r?\n/).filter(Boolean).slice(-3).join(" ");
      reject(new Error(detail || `git ${args[0]} failed`));
    });
  });
}

function gitBuffer(cwd: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", cwd, ...args], { env: GIT_ENV, timeout: 60_000, maxBuffer: 256 * 1024 * 1024, windowsHide: true, encoding: "buffer" }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      reject(new Error(String(stderr || err.message).trim().split(/\r?\n/).slice(-2).join(" ") || `git ${args[0]} failed`));
    });
  });
}

const has = (cwd: string, ref: string) =>
  git(cwd, ["rev-parse", "--verify", "--quiet", ref], 10_000).then(
    () => true,
    () => false,
  );

/** Last successful fetch per checkout, for this daemon's lifetime. */
const lastFetch = new Map<string, string>();
/** Avoid piling up fetches if the hub asks faster than the network answers. */
const inflightFetch = new Map<string, Promise<void>>();

export const gitVcs: Vcs = {
  kind: "git",
  marker: ".git",

  async detect(dir) {
    return (await git(dir, ["rev-parse", "--is-inside-work-tree"], 10_000).catch(() => "")).trim() === "true";
  },

  async status(dir, fetch) {
    let fetchError: string | null = null;
    if (fetch) {
      let p = inflightFetch.get(dir);
      if (!p) {
        p = git(dir, ["fetch", "--quiet", "--prune"], 120_000)
          .then(() => void lastFetch.set(dir, new Date().toISOString()))
          .finally(() => inflightFetch.delete(dir));
        inflightFetch.set(dir, p);
      }
      try {
        await p;
      } catch (err) {
        fetchError = err instanceof Error ? err.message : String(err);
      }
    }
    const [out, remotes] = await Promise.all([
      git(dir, ["status", "--porcelain=v2", "--branch"], 30_000),
      // Exits 1 when there are no remotes.
      git(dir, ["config", "--get-regexp", "^remote\\..*\\.url$"], 10_000).catch(() => ""),
    ]);
    const remoteUrl = pickRemoteUrl(remotes);
    return { vcs: "git", ...parsePorcelainV2(out, lastFetch.get(dir) ?? null, fetchError), remoteUrl, identity: normalizeRemote(remoteUrl) };
  },

  async files(root) {
    const out = await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], 20_000);
    return out.split("\0").filter(Boolean);
  },

  async changes(root, baseInput) {
    const base = await git(root, ["rev-parse", "--verify", "--quiet", `${baseInput ?? "HEAD"}^{commit}`])
      .then((s) => s.trim() || null)
      .catch(() => null);
    const files: ChangedFile[] = [];
    if (base) {
      // -z: NUL-separated "status\0path" (renames: "Rxx\0old\0new").
      const parts = (await git(root, ["diff", "--name-status", "-z", "--find-renames", base])).split("\0").filter(Boolean);
      for (let i = 0; i < parts.length; i++) {
        const status = parts[i]!;
        if (status.startsWith("R") || status.startsWith("C")) {
          files.push({ path: parts[i + 2]!, status: status[0]! });
          i += 2;
        } else {
          files.push({ path: parts[i + 1]!, status: status[0]! });
          i += 1;
        }
      }
    }
    const untracked = await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
    for (const p of untracked.split("\0").filter(Boolean)) if (!files.some((f) => f.path === p)) files.push({ path: p, status: "?" });
    return { base, files: files.sort((a, b) => a.path.localeCompare(b.path)) };
  },

  async show(root, rev, rels) {
    if (!/^[\w./~^-]+$/.test(rev) || rev.startsWith("-")) throw new Error(`Not a revision: ${rev}`);
    const files: { rel: string; data: string | null }[] = [];
    for (const rel of rels) {
      const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
      const data = await gitBuffer(root, ["show", `${rev}:${clean}`]).catch(() => null);
      files.push({ rel: clean, data: data ? data.toString("base64") : null });
    }
    return { files };
  },

  // Separate checkouts are worktrees: they share the instance's history, so making one is instant.
  async checkoutAdd(repo, dirInput, branch) {
    if (!validBranchName(branch)) throw new Error(`"${branch}" isn't a valid branch name`);
    const dir = path.resolve(expandHome(dirInput.trim()));
    const entries = await fs.readdir(dir).catch(() => null);
    if (entries && entries.length) throw new Error(`${dir} already exists and isn't empty`);
    await fs.mkdir(path.dirname(dir), { recursive: true });
    if (await has(repo, `refs/heads/${branch}`)) {
      await git(repo, ["worktree", "add", dir, branch], 120_000);
      return { dir, newBranch: false };
    }
    if (await has(repo, `refs/remotes/origin/${branch}`)) {
      await git(repo, ["worktree", "add", "--track", "-b", branch, dir, `origin/${branch}`], 120_000);
      return { dir, newBranch: false };
    }
    await git(repo, ["worktree", "add", "-b", branch, dir], 120_000);
    return { dir, newBranch: true };
  },

  async checkoutState(dirInput) {
    const dir = path.resolve(expandHome(dirInput));
    if (!(await fs.stat(dir).catch(() => null))) return { dirty: 0, unpushed: 0 };
    const status = await git(dir, ["status", "--porcelain"]);
    const unpushed = await git(dir, ["rev-list", "--count", "HEAD", "--not", "--remotes"]).catch(() => "0");
    return { dirty: status.split("\n").filter(Boolean).length, unpushed: Number(unpushed.trim()) || 0 };
  },

  async checkoutRemove(repo, dirInput, force) {
    const dir = path.resolve(expandHome(dirInput));
    // A worktree whose folder is already gone is pruned instead.
    if (!(await fs.stat(dir).catch(() => null))) await git(repo, ["worktree", "prune"], 120_000);
    else await git(repo, ["worktree", "remove", ...(force ? ["--force"] : []), dir], 120_000);
  },
};
