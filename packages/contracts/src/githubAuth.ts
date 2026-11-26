import { z } from "zod";

/**
 * Signing in to GitHub without pasting tokens: the tracker can use the GitHub CLI's login on the hub computer
 * (`gh auth token`), and git can use each computer's SSH key. GitHub's API only takes tokens, never SSH keys, so
 * the two are separate: SSH is for git (fetch, push), the CLI's token for issues and boards.
 */

/** "token": a token you pasted, stored on the hub. "gh-cli": asked from the GitHub CLI each time, never stored. */
export const TrackerAuth = z.enum(["token", "gh-cli"]);
export type TrackerAuth = z.infer<typeof TrackerAuth>;

/** The host `gh` knows a GitHub API base by: github.com for api.github.com, the server for GitHub Enterprise. */
export function githubHostname(apiBase: string): string {
  let host: string;
  try {
    host = new URL(apiBase).hostname.toLowerCase();
  } catch {
    return "github.com";
  }
  return host === "api.github.com" ? "github.com" : host;
}

export const GitSshCheck = z.object({
  /** The server checked, e.g. "github.com". */
  server: z.string(),
  ok: z.boolean(),
  /** Who GitHub says the key belongs to. */
  user: z.string().nullable(),
  /** What happened, in a sentence. */
  message: z.string(),
  /** What to do about it, when something is wrong. */
  hint: z.string().nullable(),
  /** Instances on this computer whose remote on that server uses HTTPS (so git uses a credential helper, not SSH). */
  httpsInstances: z.array(
    z.object({
      repoId: z.string(),
      name: z.string(),
      remoteUrl: z.string(),
      sshUrl: z.string(),
    }),
  ),
});
export type GitSshCheck = z.infer<typeof GitSshCheck>;

/**
 * Reads what `ssh -T git@<server>` said. GitHub answers a good key with "Hi <user>! You've successfully
 * authenticated, but GitHub does not provide shell access." and exits 1, since there is no shell.
 */
export function parseSshCheck(server: string, r: { exitCode: number | null; output: string; missing: boolean }): Omit<GitSshCheck, "httpsInstances"> {
  const out = r.output.trim();
  const base = { server, user: null as string | null };
  if (r.missing) {
    return {
      ...base,
      ok: false,
      message: "ssh isn't installed on this computer (or not on PATH).",
      hint: "Install OpenSSH (on Windows: Settings → Optional features → OpenSSH Client).",
    };
  }
  const hi = /\bHi ([^!\s]+)! You've successfully authenticated/i.exec(out) ?? /Welcome to GitLab, @([^!\s]+)!/i.exec(out);
  if (hi)
    return {
      ...base,
      ok: true,
      user: hi[1]!,
      message: `${server} accepts this computer's SSH key, as ${hi[1]}.`,
      hint: null,
    };
  const last = out.split(/\r?\n/).filter(Boolean).slice(-2).join(" ") || `ssh exited with ${r.exitCode ?? "no exit code"}`;
  if (/Host key verification failed|No .*host key is known/i.test(out)) {
    return {
      ...base,
      ok: false,
      message: `This computer doesn't know ${server}'s host key yet.`,
      hint: `Run \`ssh -T git@${server}\` once in a terminal on this computer and accept the key after checking its fingerprint against ${server === "github.com" ? "GitHub's published fingerprints (docs.github.com, \"GitHub's SSH key fingerprints\")" : "what your server's admin publishes"}.`,
    };
  }
  if (/Permission denied \(publickey/i.test(out)) {
    return {
      ...base,
      ok: false,
      message: `${server} refused this computer's SSH keys.`,
      hint:
        "Add this computer's public key (e.g. ~/.ssh/id_ed25519.pub) to your account under Settings → SSH and GPG keys, or create one with " +
        "`ssh-keygen -t ed25519`. A key with a passphrase needs ssh-agent running for projAI to use it (`ssh-add`). `gh auth login` can also " +
        "create and upload a key for you.",
    };
  }
  if (/Could not resolve hostname|Connection timed out|Network is unreachable|Connection refused|Operation timed out/i.test(out)) {
    return {
      ...base,
      ok: false,
      message: `Couldn't reach ${server} from this computer: ${last}`,
      hint: "Check the network (or proxy) on that computer.",
    };
  }
  return {
    ...base,
    ok: false,
    message: `ssh to ${server} didn't sign in: ${last}`,
    hint: null,
  };
}

/** The SSH form of an HTTPS remote on `server` (`https://github.com/o/r` -> `git@github.com:o/r.git`), else null. */
export function sshRemoteFor(url: string, server: string): string | null {
  const m = /^https?:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/i.exec(url.trim());
  if (!m || m[1]!.toLowerCase() !== server.toLowerCase()) return null;
  return `git@${m[1]}:${m[2]}.git`;
}

/** Where the GitHub CLI usually is, for apps started without your shell's PATH (macOS dock, services). */
export function ghCandidates(platform: string, home: string): string[] {
  if (platform === "win32") {
    return [
      "gh.exe",
      "C:\\Program Files\\GitHub CLI\\gh.exe",
      `${home}\\AppData\\Local\\Programs\\GitHub CLI\\gh.exe`,
      "C:\\ProgramData\\chocolatey\\bin\\gh.exe",
      `${home}\\scoop\\shims\\gh.exe`,
    ];
  }
  return [
    "gh",
    "/opt/homebrew/bin/gh",
    "/usr/local/bin/gh",
    "/usr/bin/gh",
    `${home}/.local/bin/gh`,
    "/home/linuxbrew/.linuxbrew/bin/gh",
    "/snap/bin/gh",
  ];
}
