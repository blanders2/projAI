import type { Platform, VcsStatus } from "./model.ts";

/**
 * Parses `git status --porcelain=v2 --branch` output.
 * Header lines start with "# branch."; every other non-empty line except
 * ignored entries ("! ") is a changed, unmerged, or untracked entry.
 */
export function parsePorcelainV2(
  output: string,
  fetchedAt: string | null = null,
  fetchError: string | null = null,
): Omit<VcsStatus, "vcs" | "remoteUrl" | "identity"> {
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let dirty = 0;
  let revision: string | null = null;

  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("# branch.oid ")) {
      const oid = line.slice("# branch.oid ".length);
      revision = /^[0-9a-f]{7,64}$/.test(oid) ? oid : null; // "(initial)" before the first commit
    } else if (line.startsWith("# branch.head ")) {
      const head = line.slice("# branch.head ".length);
      branch = head === "(detached)" ? null : head;
    } else if (line.startsWith("# branch.upstream ")) {
      upstream = line.slice("# branch.upstream ".length);
    } else if (line.startsWith("# branch.ab ")) {
      const m = /^# branch\.ab \+(\d+) -(\d+)$/.exec(line);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    } else if (line.startsWith("#") || line.startsWith("! ")) {
      continue;
    } else {
      dirty++;
    }
  }
  return { branch, upstream, ahead, behind, dirty, fetchedAt, fetchError, revision };
}

/**
 * The remote that identifies a checkout, from `git config --get-regexp ^remote\..*\.url$` output:
 * `origin` if there is one, otherwise the first remote listed.
 */
export function pickRemoteUrl(configOutput: string): string | null {
  const remotes: [string, string][] = [];
  for (const line of configOutput.split(/\r?\n/)) {
    const m = /^remote\.(.+)\.url\s+(.+)$/.exec(line.trim());
    if (m) remotes.push([m[1]!, m[2]!.trim()]);
  }
  return (remotes.find(([n]) => n === "origin") ?? remotes[0])?.[1] ?? null;
}

export type SyncState = "unknown" | "error" | "no-upstream" | "up-to-date" | "behind" | "ahead" | "diverged";

/** One word for the sidebar dot. Dirty is shown separately. */
export function syncState(vcs: VcsStatus | null, error: string | null): SyncState {
  if (error) return "error";
  if (!vcs) return "unknown";
  if (!vcs.upstream) return "no-upstream";
  if (vcs.ahead > 0 && vcs.behind > 0) return "diverged";
  if (vcs.behind > 0) return "behind";
  if (vcs.ahead > 0) return "ahead";
  return "up-to-date";
}

/** Converts a host-native path into the path part of a vscode-remote URI. */
export function toRemoteUriPath(path: string, platform: Platform | null): string {
  if (platform === "win32" || /^[a-zA-Z]:[\\/]/.test(path)) {
    // C:\src\app  ->  /c:/src/app
    const forward = path.replace(/\\/g, "/");
    const drive = /^([a-zA-Z]):(.*)$/.exec(forward);
    if (drive) return `/${drive[1]!.toLowerCase()}:${drive[2] || "/"}`;
    return forward.startsWith("/") ? forward : `/${forward}`;
  }
  return path;
}

/**
 * Arguments for the `code` CLI. Remote hosts go through the VS Code
 * Remote - SSH extension, which uses the same ~/.ssh/config as we do.
 */
export function vscodeArgs(
  repo: { path: string },
  host: { kind: "local" | "ssh"; sshTarget: string | null; platform: Platform | null },
): string[] {
  if (host.kind === "local") return [repo.path];
  const target = host.sshTarget ?? "";
  const uri = `vscode-remote://ssh-remote+${encodeURIComponent(target)}${encodeUriPath(toRemoteUriPath(repo.path, host.platform))}`;
  return ["--folder-uri", uri];
}

function encodeUriPath(path: string): string {
  return path
    .split("/")
    .map((seg) => encodeURIComponent(seg).replace(/%3A/gi, ":"))
    .join("/");
}

/** Quote for a POSIX shell. */
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * The remote command that starts an interactive shell in the repo.
 * Windows OpenSSH runs commands through cmd.exe unless the host's
 * DefaultShell is changed; this assumes the default.
 */
export function remoteShellCommand(path: string, platform: Platform | null): string {
  if (platform === "win32") return `cd /d "${path}" && cmd`;
  return `cd ${shQuote(path)} && exec "\${SHELL:-/bin/sh}" -l`;
}
