import { z } from "zod";
import { shQuote } from "./git.ts";
import type { AgentKind, Platform } from "./model.ts";

/**
 * Sessions run in the agents' own apps; projAI organizes them, opens them, and follows them.
 *
 * - Claude: Claude's desktop app (a `claude://` link) or the `claude` CLI in your terminal. projAI's Claude plugin,
 *   installed on each computer (`integration.*`), brings the shared skills, the projAI tools (an MCP server), and
 *   hooks that tell projAI what every Claude session there is doing (`HookEvent`).
 * - Grok, Gemini, OpenCode: their own CLI in your terminal, in the session's folder.
 */

// ---- Claude's hooks ---------------------------------------------------------------------------------------

/** The Claude Code hooks projAI's plugin listens to. */
export const HOOKS = ["SessionStart", "UserPromptSubmit", "Notification", "PostToolUse", "Stop", "SessionEnd"] as const;
export const HookName = z.enum(HOOKS);
export type HookName = z.infer<typeof HookName>;

/** One hook call, as the plugin's hook script writes it down on the agent's computer (and hostd passes it on). */
export const HookEvent = z.object({
  hook: HookName,
  /** When it happened (ISO). */
  ts: z.string(),
  /** Claude Code's session id. */
  sessionId: z.string().min(1),
  cwd: z.string(),
  /** UserPromptSubmit: what you typed. */
  prompt: z.string().optional(),
  /** Notification: e.g. "permission_prompt", "idle_prompt". */
  notificationType: z.string().optional(),
  message: z.string().optional(),
  /** SessionStart: startup, resume, clear or compact. SessionEnd: why it ended. */
  source: z.string().optional(),
  reason: z.string().optional(),
});
export type HookEvent = z.infer<typeof HookEvent>;

/** The plugin's hooks/hooks.json: every hook runs `command` (the hook script), which never blocks Claude. */
export function hookConfig(command: string) {
  const hooks: Record<string, { hooks: { type: "command"; command: string; timeout: number }[] }[]> = {};
  for (const name of HOOKS) hooks[name] = [{ hooks: [{ type: "command", command, timeout: 10 }] }];
  return { description: "projAI: tells projAI what this session is doing", hooks };
}

/** A command line for a hook or MCP server: quoted for the shell Claude runs it with (sh, or cmd/Git Bash on Windows). */
export function commandLine(argv: readonly string[], platform: Platform | string): string {
  return argv.map((a) => (platform === "win32" ? `"${a.replace(/"/g, '""')}"` : /^[\w@%+=:,./-]+$/.test(a) ? a : shQuote(a))).join(" ");
}

/** What a hook event does to a session: its new status, and what is worth recording or a notification. */
export function hookEffect(e: HookEvent): {
  status: "idle" | "running" | "awaiting-approval" | "stopped" | null;
  record: "user" | "turn_end" | null;
  notify: "approval" | "question" | "done" | null;
} {
  switch (e.hook) {
    case "SessionStart":
      return { status: "idle", record: null, notify: null };
    case "UserPromptSubmit":
      return { status: "running", record: "user", notify: null };
    case "PostToolUse":
      return { status: "running", record: null, notify: null };
    case "Stop":
      return { status: "idle", record: "turn_end", notify: "done" };
    case "SessionEnd":
      return { status: "stopped", record: null, notify: null };
    case "Notification":
      if (e.notificationType === "permission_prompt") return { status: "awaiting-approval", record: null, notify: "approval" };
      if (e.notificationType === "elicitation_dialog") return { status: "awaiting-approval", record: null, notify: "question" };
      return { status: null, record: null, notify: null };
  }
}

// ---- which location a folder belongs to --------------------------------------------------------------------

const trimSep = (p: string) => (p.length > 1 ? p.replace(/[\\/]+$/, "") : p);

/** `child` is `parent` or inside it (Windows paths compared case-insensitively, either slash). */
export function isInside(parent: string, child: string, platform: Platform | string | null): boolean {
  const win = platform === "win32" || /^[a-zA-Z]:[\\/]/.test(parent);
  const norm = (p: string) => {
    const t = trimSep(win ? p.replace(/\\/g, "/") : p);
    return win ? t.toLowerCase() : t;
  };
  const a = norm(parent);
  const b = norm(child);
  return b === a || b.startsWith(a.endsWith("/") ? a : `${a}/`);
}

/**
 * The location a folder on a computer belongs to: the deepest one containing it (a worktree inside its instance
 * wins over the instance). Claude's desktop app may work in a worktree of its own inside the location.
 */
export function locationOf<T extends { hostId: string; path: string }>(
  locations: readonly T[],
  hostId: string,
  cwd: string,
  platform: Platform | string | null,
): T | null {
  let best: T | null = null;
  for (const l of locations) {
    if (l.hostId !== hostId || !isInside(l.path, cwd, platform)) continue;
    if (!best || l.path.length > best.path.length) best = l;
  }
  return best;
}

// ---- opening sessions ---------------------------------------------------------------------------------------

/** Opens a new Claude Code session in Claude's desktop app, in `folder` (the app asks you to confirm it). */
export function claudeNewLink(folder: string, prompt?: string | null): string {
  return `claude://code/new?folder=${encodeURIComponent(folder)}${prompt ? `&q=${encodeURIComponent(prompt.slice(0, 14_000))}` : ""}`;
}

/**
 * Opens a new Claude Code session in Claude's desktop app on another computer, over the app's own SSH connection
 * (Claude runs there; the app asks you to confirm the host). Null when the app's link can't carry it: the app takes
 * `[user@]host` (an alias from ~/.ssh/config works) and an absolute Unix folder without `..`, quotes or backslashes.
 */
export function claudeSshNewLink(sshTarget: string, folder: string, prompt?: string | null): string | null {
  if (!sshTargetForApp(sshTarget) || !folderForApp(folder)) return null;
  return (
    `claude://code/new?ssh_host=${encodeURIComponent(sshTarget)}&ssh_folder=${encodeURIComponent(folder)}` +
    (prompt ? `&q=${encodeURIComponent(prompt.slice(0, 14_000))}` : "")
  );
}

const sshTargetForApp = (t: string) => {
  const at = t.indexOf("@");
  const user = at === -1 ? null : t.slice(0, at);
  const host = t.slice(at + 1);
  return (
    host.length <= 253 &&
    /^[a-zA-Z0-9.:_][a-zA-Z0-9.:_-]*$/.test(host) &&
    (user === null || (user.length <= 64 && /^[a-zA-Z0-9._][a-zA-Z0-9._-]*$/.test(user)))
  );
};

const folderForApp = (f: string) =>
  /^(?:\/(?!\/)|~(?:\/|$))/.test(f) &&
  f.length <= 1024 &&
  f === f.trim() &&
  !/[\\'‘-‛\p{Cc}]/u.test(f) &&
  !f.split("/").includes("..") &&
  (f.match(/ /g)?.length ?? 0) <= 8;

/**
 * Whether Claude sessions on `host` can open in Claude's desktop app: this computer, or another one the app reaches
 * over SSH (Linux and macOS; not Windows, whose folders the app's SSH link doesn't take). The folder may still be
 * one the link can't carry (`claudeSshNewLink` returns null); the session then opens in the terminal.
 */
export function claudeAppReaches(host: { kind: "local" | "ssh"; sshTarget: string | null; platform: Platform | null }): boolean {
  if (host.kind === "local") return true;
  return host.platform !== "win32" && !!host.sshTarget && sshTargetForApp(host.sshTarget);
}

/**
 * Opens a session in Claude's desktop app. The app takes only its own ids here (`local_<uuid>`, or "last"), not
 * Claude Code's session id; the hub finds the app's id in the app's session files (claudeApp.ts).
 */
export function claudeResumeLink(appSessionId: string): string {
  return `claude://code/continue?session=${encodeURIComponent(appSessionId)}`;
}

export interface LaunchOptions {
  /** The agent's session id: a new one projAI picked (Claude, Grok), or the one to continue. */
  sessionId: string | null;
  /** Continue `sessionId` instead of starting it. */
  resume: boolean;
  cwd: string;
  /** Extra instructions for agents that take them on the command line (Grok: `--rules`). */
  rules: string | null;
  /** A first message to start with (Claude, Grok: the interactive session begins with it). */
  prompt?: string | null;
}

/** The agent's CLI, started in a terminal: `command` is its executable (or an override's argv). */
export function launchArgs(kind: AgentKind, command: readonly string[], o: LaunchOptions): string[] {
  switch (kind) {
    case "claude":
      return [
        ...command,
        ...(o.sessionId ? (o.resume ? ["--resume", o.sessionId] : ["--session-id", o.sessionId]) : []),
        ...(o.prompt ? ["--", o.prompt] : []),
      ];
    case "grok":
      return [
        ...command,
        "--cwd",
        o.cwd,
        ...(o.sessionId ? (o.resume ? ["--resume", o.sessionId] : ["--session-id", o.sessionId]) : []),
        ...(o.rules ? ["--rules", o.rules] : []),
        ...(o.prompt ? ["--", o.prompt] : []),
      ];
    case "gemini":
    case "opencode":
      return [...command];
  }
}

/** Agents whose sessions projAI can name up front, so it can continue them later. */
export const knowsSessionIds = (kind: AgentKind) => kind === "claude" || kind === "grok";

/**
 * The command `ssh -t` runs on another computer: change to `cwd`, then run `argv` (an absolute executable, since
 * the non-interactive PATH over ssh is the bare one). Windows OpenSSH runs it through cmd.exe.
 */
export function remoteRunCommand(cwd: string, argv: readonly string[], platform: Platform | null): string {
  if (platform === "win32") return `cd /d "${cwd}" && ${argv.map((a) => `"${a.replace(/"/g, '""')}"`).join(" ")}`;
  return `cd ${shQuote(cwd)} && exec ${argv.map(shQuote).join(" ")}`;
}

// ---- the integration on a computer ---------------------------------------------------------------------------

/** projAI's Claude plugin on one computer. */
export const IntegrationStatus = z.object({
  /** installed: the current version is in use; outdated: an older one; missing: not installed; no-claude: Claude Code isn't installed. */
  state: z.enum(["installed", "outdated", "missing", "no-claude", "error"]),
  version: z.string().nullable(),
  error: z.string().nullable(),
});
export type IntegrationStatus = z.infer<typeof IntegrationStatus>;

export const PLUGIN_NAME = "projai";
export const PLUGIN_ID = `${PLUGIN_NAME}@${PLUGIN_NAME}`;
