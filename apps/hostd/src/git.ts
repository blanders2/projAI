import { execFile } from "node:child_process";
import { parsePorcelainV2, pickRemoteUrl, type GitStatus } from "@projai/contracts";

export const GIT_ENV = {
  ...process.env,
  // Never block on a credential prompt; there is no terminal attached.
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
  LC_ALL: "C",
};

function git(cwd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", cwd, ...args], { env: GIT_ENV, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const detail = (stderr || err.message).trim().split(/\r?\n/).slice(-3).join(" ");
        reject(new Error(detail || `git ${args[0]} failed`));
      } else resolve(stdout);
    });
  });
}

/** Last successful fetch per checkout, for this daemon's lifetime. */
const lastFetch = new Map<string, string>();
/** Avoid piling up fetches if the hub asks faster than the network answers. */
const inflightFetch = new Map<string, Promise<void>>();

export async function gitStatus(path: string, fetch: boolean): Promise<GitStatus> {
  let fetchError: string | null = null;
  if (fetch) {
    let p = inflightFetch.get(path);
    if (!p) {
      p = git(path, ["fetch", "--quiet", "--prune"], 120_000)
        .then(() => void lastFetch.set(path, new Date().toISOString()))
        .finally(() => inflightFetch.delete(path));
      inflightFetch.set(path, p);
    }
    try {
      await p;
    } catch (err) {
      fetchError = err instanceof Error ? err.message : String(err);
    }
  }
  const [out, remotes] = await Promise.all([
    git(path, ["status", "--porcelain=v2", "--branch"], 30_000),
    // Exits 1 when there are no remotes.
    git(path, ["config", "--get-regexp", "^remote\\..*\\.url$"], 10_000).catch(() => ""),
  ]);
  return { ...parsePorcelainV2(out, lastFetch.get(path) ?? null, fetchError), remoteUrl: pickRemoteUrl(remotes) };
}

/**
 * `ssh -T git@<server>`, as git would run it: without prompts (BatchMode), so it fails instead of waiting for a
 * passphrase or a host key confirmation. The caller reads the answer (parseSshCheck in contracts).
 */
export function sshCheck(server: string): Promise<{ exitCode: number | null; output: string; missing: boolean }> {
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(server)) return Promise.reject(new Error(`Not a server name: ${server}`));
  const ssh = process.env.PROJAI_SSH || "ssh";
  return new Promise((resolve) => {
    execFile(
      ssh,
      ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", `git@${server}`],
      { env: GIT_ENV, timeout: 30_000, windowsHide: true },
      (err, stdout, stderr) => {
        const output = `${stdout}${stderr}`.slice(-4000);
        const code = err ? (err as NodeJS.ErrnoException).code : 0;
        if (code === "ENOENT") resolve({ exitCode: null, output: "", missing: true });
        else resolve({ exitCode: typeof code === "number" ? code : err ? null : 0, output: output || (err?.message ?? ""), missing: false });
      },
    );
  });
}
