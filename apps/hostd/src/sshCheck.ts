import { execFile } from "node:child_process";
import { GIT_ENV } from "./vcs/git.ts";

/**
 * `ssh -T git@<server>`, as git would run it: without prompts (BatchMode), so it fails instead of waiting for a
 * passphrase or a host key confirmation. The caller reads the answer (parseSshCheck in contracts). Part of signing
 * in to GitHub, so git-only by nature.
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
