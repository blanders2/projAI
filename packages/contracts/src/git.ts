import type { GitStatus, Platform } from "./model.ts";

/**
 * Parses `git status --porcelain=v2 --branch` output.
 * Header lines start with "# branch."; every other non-empty line except
 * ignored entries ("! ") is a changed, unmerged, or untracked entry.
 */
export function parsePorcelainV2(
  output: string,
  fetchedAt: string | null = null,
  fetchError: string | null = null,
): GitStatus {
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let dirty = 0;

  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("# branch.head ")) {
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
  return { branch, upstream, ahead, behind, dirty, fetchedAt, fetchError };
}

export type SyncState = "unknown" | "error" | "no-upstream" | "up-to-date" | "behind" | "ahead" | "diverged";

/** One word for the sidebar dot. Dirty is shown separately. */
export function syncState(git: GitStatus | null, error: string | null): SyncState {
  if (error) return "error";
  if (!git) return "unknown";
  if (!git.upstream) return "no-upstream";
  if (git.ahead > 0 && git.behind > 0) return "diverged";
  if (git.behind > 0) return "behind";
  if (git.ahead > 0) return "ahead";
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
