import { z } from "zod";
import { ProjectTracker, TrackerAccount, WorkItem, WorkItemLink } from "./trackers.ts";
import { ArtifactCopy, ArtifactRule, LocationArtifacts } from "./artifacts.ts";
import { SessionLog } from "./worktrees.ts";
import { SkillDir } from "./skills.ts";

/** A machine that repositories live on. "local" is the machine running the hub. */
export const HostKind = z.enum(["local", "ssh"]);
export type HostKind = z.infer<typeof HostKind>;

export const Platform = z.enum(["linux", "win32", "darwin"]);
export type Platform = z.infer<typeof Platform>;

export const Host = z.object({
  id: z.string(),
  name: z.string(),
  kind: HostKind,
  /** ssh destination as you would type it: an alias from ~/.ssh/config or user@host. */
  sshTarget: z.string().nullable(),
  /** Filled in after the first successful connection. */
  platform: Platform.nullable(),
  createdAt: z.string(),
});
export type Host = z.infer<typeof Host>;

export const HostConnectionState = z.enum(["disconnected", "connecting", "connected", "error"]);
export type HostConnectionState = z.infer<typeof HostConnectionState>;

export const HostState = z.object({
  hostId: z.string(),
  state: HostConnectionState,
  error: z.string().nullable(),
  hostdVersion: z.string().nullable(),
});
export type HostState = z.infer<typeof HostState>;

export const Project = z.object({
  id: z.string(),
  name: z.string(),
  /**
   * Tracker projects: the attached tracker whose name this project follows (it can't be renamed in projAI).
   * Null for custom projects, which you name yourself.
   */
  nameTrackerId: z.string().nullable(),
  /** The sidebar group it's in, if any. */
  groupId: z.string().nullable(),
  /** Folded up in the sidebar (remembered on the hub, so every device shows the same). */
  collapsed: z.boolean(),
  createdAt: z.string(),
});
export type Project = z.infer<typeof Project>;

/** A named group of projects in the sidebar, which can be folded up. */
export const ProjectGroup = z.object({
  id: z.string(),
  name: z.string(),
  collapsed: z.boolean(),
  createdAt: z.string(),
});
export type ProjectGroup = z.infer<typeof ProjectGroup>;

/**
 * The version-control systems projAI works with (roadmap 16): each is implemented once in hostd (`vcs/<kind>.ts`)
 * behind one interface, so the hub and UI don't depend on which one a location uses. Subversion since roadmap 18.
 */
export const VcsKind = z.enum(["git", "svn"]);
export type VcsKind = z.infer<typeof VcsKind>;

/** What a location is: a repository instance (a checkout of one of the `VcsKind`s) or a plain folder. */
export const LocationKind = z.enum([...VcsKind.options, "folder"]);
export type LocationKind = z.infer<typeof LocationKind>;

/**
 * A location in a project, on one computer: a repository instance (`kind` is its version-control system, detected
 * when it is added) or a folder (`kind: "folder"`, a directory that isn't a checkout). Sessions run in either.
 * (Named `Repo` for history.)
 */
export const Repo = z.object({
  id: z.string(),
  projectId: z.string(),
  hostId: z.string(),
  kind: LocationKind,
  name: z.string(),
  /** Absolute path on the host, in that host's native format (C:\src\x on Windows). */
  path: z.string(),
  /** Its remote (git) or repository URL, as last seen, for display. */
  remoteUrl: z.string().nullable(),
  /**
   * What makes instances one repository, as last seen (git: the normalized remote). Null until the first status, or
   * with no remote; `repositoryKey` falls back to the normalized `remoteUrl`.
   */
  identity: z.string().nullable(),
  /** No longer in use (e.g. a removed worktree): kept for its sessions' sake, but not listed or polled. */
  archived: z.boolean(),
  /** A separate checkout made by projAI (git: a worktree): the instance it was made from (same computer). */
  worktreeOf: z.string().nullable(),
  createdAt: z.string(),
});
export type Repo = z.infer<typeof Repo>;

/** The state of a checkout, from its version-control system. Produced by hostd, no ids attached. */
export const VcsStatus = z.object({
  vcs: VcsKind,
  /** The branch (git), or the path in the repository for systems without branches of their own; null if detached. */
  branch: z.string().nullable(),
  /** What `ahead`/`behind` are counted against (git: the upstream branch); null when there's nothing to compare. */
  upstream: z.string().nullable(),
  /** Local commits not on the server (always 0 where commits go straight to the server). */
  ahead: z.number().int(),
  /** Revisions on the server not here yet, as of the last update from it. */
  behind: z.number().int(),
  /** Count of changed, added or untracked entries. */
  dirty: z.number().int(),
  /** ISO time of the last successful update from the server (git: `fetch`) by hostd, if any. */
  fetchedAt: z.string().nullable(),
  /** Set when the most recent update from the server failed (offline, auth); counts may be stale. */
  fetchError: z.string().nullable(),
  /** The checked-out revision (git: the full commit sha); null before the first commit. */
  revision: z.string().nullable(),
  /** Where the repository lives (git: `origin`, or the first remote), for display; null if none. */
  remoteUrl: z.string().nullable(),
  /** What groups instances into one repository (git: the normalized remote); null if nothing identifies it. */
  identity: z.string().nullable(),
});
export type VcsStatus = z.infer<typeof VcsStatus>;

export const RepoStatus = z.object({
  repoId: z.string(),
  vcs: VcsStatus.nullable(),
  checkedAt: z.string(),
  error: z.string().nullable(),
});
export type RepoStatus = z.infer<typeof RepoStatus>;

/** One folder in a directory listing from a host. */
export const DirEntry = z.object({
  name: z.string(),
  path: z.string(),
  /** The version-control checkout this folder is (its own root), or null. */
  vcs: VcsKind.nullable(),
  hidden: z.boolean(),
});
export type DirEntry = z.infer<typeof DirEntry>;

export const DirListing = z.object({
  /** Absolute, normalized path that was listed. "" means "the drives" on Windows. */
  path: z.string(),
  /** Parent folder, or null at the top. */
  parent: z.string().nullable(),
  vcs: VcsKind.nullable(),
  home: z.string(),
  separator: z.enum(["/", "\\"]),
  entries: z.array(DirEntry),
  /** True if the folder had more subfolders than were returned. */
  truncated: z.boolean(),
});
export type DirListing = z.infer<typeof DirListing>;

export const AgentKind = z.enum(["claude", "opencode", "gemini", "grok"]);
export type AgentKind = z.infer<typeof AgentKind>;

export const Money = z.object({ amount: z.number(), currency: z.string() });
export type Money = z.infer<typeof Money>;

/** Per-turn numbers (kept in transcripts read from an agent's history). */
export const TurnStats = z.object({
  durationMs: z.number().nullable(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  cost: Money.nullable(),
});
export type TurnStats = z.infer<typeof TurnStats>;

/** An image that was sent with a message (in transcripts from before sessions ran in the agents' own apps). */
export const Attachment = z.object({ kind: z.literal("image"), id: z.string(), name: z.string(), mimeType: z.string() });
export type Attachment = z.infer<typeof Attachment>;

/**
 * Sessions run in the agent's own app (Claude's desktop app, or its CLI in a terminal); projAI follows them through
 * the hooks of its Claude plugin (see native.ts).
 *
 * starting           projAI opened the agent and waits for it to report the session (you may need to confirm the folder)
 * idle               open, waiting for you
 * running            a turn is in progress
 * awaiting-approval  the agent waits for your permission (answer it in the agent's window)
 * stopped            not open anywhere that projAI knows of; Open continues it
 * error              could not be opened; see `error`
 */
export const SessionStatus = z.enum(["starting", "idle", "running", "awaiting-approval", "stopped", "error"]);
export type SessionStatus = z.infer<typeof SessionStatus>;

/**
 * An agent session working in one location (its folder; other folders are added in the agent's own app). The agent
 * runs on that location's computer. A chat (`isChat`) has no project and no location: it is started only from the
 * sidebar's +, runs on the hub's computer in a folder of its own (`agentCwd`), and has no issues or worktrees.
 */
export const Session = z.object({
  id: z.string(),
  /** Null for a chat. */
  projectId: z.string().nullable(),
  /** Null for a chat. */
  repoId: z.string().nullable(),
  /** The main location's revision when the session started: its changes are compared against this (null: the latest). */
  baseRevision: z.string().nullable(),
  agent: AgentKind,
  title: z.string(),
  status: SessionStatus,
  /** The agent's own session id (Claude Code's, Grok's), used to continue it. Null until it is known. */
  agentSessionId: z.string().nullable(),
  /**
   * The folder the agent reported working in, when it isn't the location itself (e.g. a worktree the agent made).
   * For a chat: its own folder on the hub's computer (always set).
   */
  agentCwd: z.string().nullable(),
  error: z.string().nullable(),
  /** You named it: automatic titles (from your first message) no longer replace it. */
  renamed: z.boolean(),
  /** Pinned to the top of its project's session list; pinned sessions keep the order they were pinned in. */
  pinnedAt: z.string().nullable(),
  /** Marked complete: listed under "Completed". Sending a message reopens it. */
  completedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Session = z.infer<typeof Session>;

export const PermissionOption = z.object({
  optionId: z.string(),
  name: z.string(),
  kind: z.string(), // allow_once | allow_always | reject_once | reject_always
});
export type PermissionOption = z.infer<typeof PermissionOption>;

/**
 * What a session's transcript is made of, as stored by the hub.
 * `update` carries the agent's raw ACP `session/update` payload so nothing is
 * lost; `reduceTranscript` (transcript.ts) turns events into display items.
 */
/** A multiple-choice question an agent asks the user (Claude's AskUserQuestion tool). */
export const AgentQuestion = z.object({
  question: z.string(),
  header: z.string(),
  multiSelect: z.boolean(),
  options: z.array(z.object({ label: z.string(), description: z.string() })),
});
export type AgentQuestion = z.infer<typeof AgentQuestion>;

/** Answers keyed by question text; multi-select answers are joined with ", ". */
export const QuestionAnswers = z.record(z.string(), z.string());
export type QuestionAnswers = z.infer<typeof QuestionAnswers>;

export const SessionEvent = z.discriminatedUnion("kind", [
  /** `messageId` identifies the prompt to the agent (Claude: the user message UUID, used for rewinding). */
  z.object({
    kind: z.literal("user"),
    text: z.string(),
    messageId: z.string().optional(),
    attachments: z.array(Attachment).optional(),
    /** Sent while the agent was working (Claude): it joins the running turn instead of waiting for it to end. */
    steered: z.boolean().optional(),
  }),
  z.object({ kind: z.literal("update"), update: z.record(z.string(), z.unknown()) }),
  z.object({
    kind: z.literal("permission"),
    requestId: z.string(),
    toolCall: z.record(z.string(), z.unknown()).nullable(),
    options: z.array(PermissionOption),
  }),
  z.object({ kind: z.literal("permission_resolved"), requestId: z.string(), optionId: z.string().nullable() }),
  /** `checkpoint`: the agent's id for the end of this turn (Claude: last chain entry UUID), to rewind back to. */
  z.object({
    kind: z.literal("turn_end"),
    stopReason: z.string(),
    checkpoint: z.string().nullable().optional(),
    stats: TurnStats.nullable().optional(),
  }),
  z.object({ kind: z.literal("error"), message: z.string() }),
  z.object({ kind: z.literal("notice"), message: z.string() }),
  z.object({ kind: z.literal("question"), requestId: z.string(), questions: z.array(AgentQuestion) }),
  z.object({ kind: z.literal("question_resolved"), requestId: z.string(), answers: QuestionAnswers.nullable() }),
  /**
   * The user rewound to just before the user message at `toSeq`. With `conversation`, everything from that
   * message on is dropped from view (kept in storage); `code` reports files restored on disk.
   */
  z.object({
    kind: z.literal("rewind"),
    toSeq: z.number().int(),
    conversation: z.boolean(),
    code: z.boolean(),
    filesChanged: z.array(z.string()),
  }),
]);
export type SessionEvent = z.infer<typeof SessionEvent>;

export const StoredEvent = z.object({ seq: z.number().int(), ts: z.string(), event: SessionEvent });
export type StoredEvent = z.infer<typeof StoredEvent>;

/** A Claude Code conversation found on the repo's machine (e.g. one you had in the terminal). */
export const ClaudeHistorySession = z.object({
  claudeSessionId: z.string(),
  title: z.string(),
  firstPrompt: z.string().nullable(),
  gitBranch: z.string().nullable(),
  updatedAt: z.string(),
  /** The projAI session that already continues it, if any. */
  sessionId: z.string().nullable(),
});
export type ClaudeHistorySession = z.infer<typeof ClaudeHistorySession>;

export const AgentAvailability = z.object({
  kind: AgentKind,
  available: z.boolean(),
  /** The command that starts it, e.g. ["/home/me/.local/bin/claude"]. */
  command: z.array(z.string()),
  /** How to install it when unavailable. */
  hint: z.string().nullable(),
});
export type AgentAvailability = z.infer<typeof AgentAvailability>;

/** Hub-wide preferences, edited in Settings and sent to every client in the snapshot. */
export const HubSettings = z.object({
  /** How often each repository instance's git status is checked. */
  statusIntervalSec: z.number().int().min(10).max(3600),
  /** How often instances are fetched from their remote; 0 = only when you press refresh. */
  fetchIntervalMin: z.number().int().min(0).max(1440),
  /** Agent preselected in the New session dialog (when installed on that computer); null = the first available. */
  defaultAgent: AgentKind.nullable(),
  /** How a session started from a work item begins: research, triage and plan first (default), work, or wait for you. */
  workItemStart: z.enum(["plan", "work", "none"]),
  /** What sends a notification (push to paired devices, or this computer's own notifications). */
  /** Where worktrees go: null = next to their instance (`<instance>.worktrees/<branch>`), or a folder ("~" = that computer's home). */
  worktreeRoot: z.string().min(1).nullable(),
  /** Logs of sessions linked to work items, kept on this computer (compressed): at most this many MB, and (if set) days. */
  logs: z.object({ maxMB: z.number().int().min(1).max(100_000), keepDays: z.number().int().min(0).max(36_500) }),
  /** Your diff tool on the computer running projAI, with {left} {right} {leftLabel} {rightLabel}; null: the first found. */
  diffTool: z.array(z.string().min(1)).min(1).nullable(),
  /** The terminal "Open in shell" uses on the computer running projAI, with {cwd} {title} {command}; null: the first found. */
  terminal: z.array(z.string().min(1)).min(1).nullable(),
  /** Where Claude sessions open on this computer: Claude's desktop app, or the `claude` CLI in your terminal. */
  claudeOpenIn: z.enum(["app", "terminal"]),
  /**
   * projAI's Claude plugin (shared skills, status hooks, the projAI tools) is kept installed for Claude Code on every
   * connected computer. Off: projAI removes it, and no longer sees what sessions are doing.
   */
  claudeIntegration: z.boolean(),
  /** The session window's Details panel (left): shown or not on wide screens, and which sections are folded up. */
  sessionPanel: z.object({ open: z.boolean(), collapsed: z.array(z.string()) }),
  /**
   * The sidebar's sections ("sessions": active sessions of every project, "projects") that are folded up, and
   * "open:completedChats" when the completed chats (folded until opened) are listed.
   */
  sidebar: z.object({ collapsed: z.array(z.enum(["sessions", "projects", "open:completedChats"])) }),
  /** Skill directories given to every agent in every project (Settings → Skills). */
  skillDirs: z.array(SkillDir),
  notify: z.object({
    /** An agent asks for permission or asks a question. */
    approvals: z.boolean(),
    /** An agent finishes a turn. */
    turnEnd: z.boolean(),
    /** A turn fails or an agent stops unexpectedly. */
    failures: z.boolean(),
  }),
});
export type HubSettings = z.infer<typeof HubSettings>;
export const DEFAULT_SETTINGS: HubSettings = {
  statusIntervalSec: 30,
  fetchIntervalMin: 5,
  defaultAgent: null,
  workItemStart: "plan",
  worktreeRoot: null,
  logs: { maxMB: 200, keepDays: 0 },
  skillDirs: [],
  sessionPanel: { open: true, collapsed: [] },
  sidebar: { collapsed: [] },
  diffTool: null,
  terminal: null,
  claudeOpenIn: "app",
  claudeIntegration: true,
  notify: { approvals: true, turnEnd: false, failures: true },
};

/** Settings from storage or from a hub of another version: each missing or invalid field (and each missing
 * notification switch) falls back to its default, so one new or changed field never discards the rest. */
export function settingsWithDefaults(raw: unknown): HubSettings {
  const saved = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(HubSettings.shape)) {
    const fallback = DEFAULT_SETTINGS[key as keyof HubSettings];
    let value = saved[key];
    if (key === "notify" && value !== null && typeof value === "object") value = { ...DEFAULT_SETTINGS.notify, ...value };
    const parsed = (schema as z.ZodType).safeParse(value);
    out[key] = parsed.success ? parsed.data : fallback;
  }
  return out as HubSettings;
}

export const Snapshot = z.object({
  hosts: z.array(Host),
  hostStates: z.array(HostState),
  projects: z.array(Project),
  projectGroups: z.array(ProjectGroup),
  repos: z.array(Repo),
  repoStatuses: z.array(RepoStatus),
  sessions: z.array(Session),
  settings: HubSettings,
  /** Connected tracker accounts (no secrets), trackers attached to projects, the projects' own work items, and
   * associations of sessions and instances with work items. Tracker items themselves are listed on demand. */
  trackerAccounts: z.array(TrackerAccount),
  projectTrackers: z.array(ProjectTracker),
  localWorkItems: z.array(WorkItem),
  workItemLinks: z.array(WorkItemLink),
  /** Artifact rules in effect (built-in and your own), what each location's last scan found, and local copies. */
  artifactRules: z.array(ArtifactRule),
  artifacts: z.array(LocationArtifacts),
  artifactCopies: z.array(ArtifactCopy),
  /** Saved logs of sessions linked to work items (newest first). */
  sessionLogs: z.array(SessionLog),
});
export type Snapshot = z.infer<typeof Snapshot>;

// ---- remote access ----------------------------------------------------------

/**
 * off              only this computer can use projAI
 * tailscale-serve  the remote listener sits on loopback and `tailscale serve` publishes it over HTTPS on the tailnet
 * tailnet-ip       the remote listener binds this machine's Tailscale IP directly (plain HTTP inside WireGuard)
 */
export const RemoteMode = z.enum(["off", "tailscale-serve", "tailnet-ip"]);
export type RemoteMode = z.infer<typeof RemoteMode>;

/** A phone/tablet/browser paired for remote access. */
export const Device = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
});
export type Device = z.infer<typeof Device>;

export const TailscaleInfo = z.object({
  installed: z.boolean(),
  running: z.boolean(),
  /** MagicDNS name of this machine, e.g. "tpt.tail1234.ts.net". */
  dnsName: z.string().nullable(),
  ipv4: z.string().nullable(),
  /** HTTPS certificates are enabled for the tailnet (needed for tailscale serve). */
  httpsAvailable: z.boolean(),
  error: z.string().nullable(),
});
export type TailscaleInfo = z.infer<typeof TailscaleInfo>;

export const RemoteStatus = z.object({
  mode: RemoteMode,
  listening: z.boolean(),
  /** Address to open on the phone. */
  url: z.string().nullable(),
  error: z.string().nullable(),
  /** A command the user can run themselves if projAI could not set things up. */
  manualCommand: z.string().nullable(),
  tailscale: TailscaleInfo,
  devices: z.array(Device),
  /** The hub runs as a background service, so it stays up when the desktop window closes. */
  background: z.boolean(),
});
export type RemoteStatus = z.infer<typeof RemoteStatus>;

// ---- notifications ---------------------------------------------------------

/** A browser's Web Push subscription (PushSubscription.toJSON()). */
export const PushSubscriptionInfo = z.object({
  endpoint: z.string().url(),
  keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
});
export type PushSubscriptionInfo = z.infer<typeof PushSubscriptionInfo>;

/** What a notification says; the service worker shows it and opens `url` on tap. */
export const PushPayload = z.object({
  title: z.string(),
  body: z.string(),
  /** Same tag replaces an earlier notification (one per session). */
  tag: z.string(),
  url: z.string(),
});
export type PushPayload = z.infer<typeof PushPayload>;
