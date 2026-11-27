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

/** One choice in a session's model or mode picker. */
export const ControlChoice = z.object({ id: z.string(), name: z.string(), description: z.string().nullable() });
export type ControlChoice = z.infer<typeof ControlChoice>;

/**
 * What the agent lets you switch mid-session, and what's selected. Claude: its models and permission modes
 * (Ask / Accept edits / Plan / Bypass). ACP agents: their session modes and "model" config option, if any.
 * `model`/`mode` are also remembered and reapplied when a stopped session resumes.
 */
export const SessionControls = z.object({
  models: z.array(ControlChoice),
  model: z.string().nullable(),
  modes: z.array(ControlChoice),
  mode: z.string().nullable(),
  /** Thinking effort (Claude: the model's effort levels; ACP: a "thought_level" config option). Empty: none. */
  efforts: z.array(ControlChoice).optional(),
  effort: z.string().nullable().optional(),
});
export type SessionControls = z.infer<typeof SessionControls>;

export const Money = z.object({ amount: z.number(), currency: z.string() });
export type Money = z.infer<typeof Money>;

/**
 * How much the session is using. Claude: context from getContextUsage(), cost summed from its turns
 * (API-equivalent; subscription plans aren't billed per token), rate limits from rate_limit_event.
 * ACP agents: their usage_update (context used/size, running cost).
 */
export const SessionUsage = z.object({
  contextUsed: z.number().nullable(),
  contextSize: z.number().nullable(),
  cost: Money.nullable(),
  rateLimit: z
    .object({
      status: z.enum(["ok", "warning", "limited"]),
      /** e.g. "five_hour", "seven_day" */
      window: z.string().nullable(),
      /** 0..1 */
      utilization: z.number().nullable(),
      resetsAt: z.string().nullable(),
    })
    .nullable(),
});
export type SessionUsage = z.infer<typeof SessionUsage>;

/** Per-turn numbers shown under a reply. */
export const TurnStats = z.object({
  durationMs: z.number().nullable(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  cost: Money.nullable(),
});
export type TurnStats = z.infer<typeof TurnStats>;

/**
 * An image sent with a message. It is uploaded to the hub first (`attachments.upload`), stored there, and read
 * back when the message goes out. (Files are sent by @-mentioning them in the text; see mentions.ts.)
 */
export const Attachment = z.object({ kind: z.literal("image"), id: z.string(), name: z.string(), mimeType: z.string() });
export type Attachment = z.infer<typeof Attachment>;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
/** Claude rejects larger images; the UI scales them down first. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** An image as an agent receives it. */
export const PromptImage = z.object({ mimeType: z.string(), data: z.string() });
export type PromptImage = z.infer<typeof PromptImage>;

/** A message typed while the agent was busy; sent when the current turn ends. */
export const QueuedMessage = z.object({ id: z.string(), text: z.string(), attachments: z.array(Attachment).optional() });
export type QueuedMessage = z.infer<typeof QueuedMessage>;

/**
 * starting           agent process launching / session being created or resumed
 * idle               ready for a prompt
 * running            a turn is in progress
 * awaiting-approval  the agent is blocked on a permission prompt
 * stopped            no agent process (stopped by the user, app restarted, host dropped); resumable if canResume
 * error              could not start; see `error`
 */
export const SessionStatus = z.enum(["starting", "idle", "running", "awaiting-approval", "stopped", "error"]);
export type SessionStatus = z.infer<typeof SessionStatus>;

/** An agent session working out of one repo. The agent runs on the repo's host. */
export const Session = z.object({
  id: z.string(),
  projectId: z.string(),
  repoId: z.string(),
  /** Other locations of the project this session also works in (repository instances or folders), in order. */
  locations: z.array(z.string()),
  /** The main location's revision when the session started: its changes are compared against this (null: the latest). */
  baseRevision: z.string().nullable(),
  agent: AgentKind,
  title: z.string(),
  status: SessionStatus,
  /** The agent's own session id (ACP), used to resume. */
  acpSessionId: z.string().nullable(),
  /** "gemini-cli 0.70.0", as the agent reported itself. */
  agentInfo: z.string().nullable(),
  /** The agent supports session/load, so a stopped session can be continued. */
  canResume: z.boolean(),
  /** The agent accepts images in messages (Claude does; ACP agents say so when they start). */
  acceptsImages: z.boolean(),
  error: z.string().nullable(),
  /** Model and mode pickers; null until the agent has started once. */
  controls: SessionControls.nullable(),
  usage: SessionUsage.nullable(),
  /** Messages waiting for the current turn to end, oldest first. */
  queue: z.array(QueuedMessage),
  /** The queue stopped auto-sending (after you stopped a turn or it failed); send or clear it yourself. */
  queuePaused: z.boolean(),
  /**
   * The agent's guess at your next message (Claude's prompt suggestions), offered in the message box after a turn;
   * cleared when you send. Null when there is none, or suggestions are off (`HubSettings.promptSuggestions`).
   */
  suggestion: z.string().nullable(),
  /** You named it: automatic titles (first message, the agent's suggestion) no longer replace it. */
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

/** An MCP server as the agent sees it (Claude Code's mcpServerStatus). */
export const McpServer = z.object({
  name: z.string(),
  /** connected | failed | needs-auth | pending | disabled */
  status: z.string(),
  error: z.string().nullable(),
  /** Where it is configured: user, project, local, plugin, claudeai, ... */
  scope: z.string().nullable(),
  version: z.string().nullable(),
  tools: z.array(z.string()),
});
export type McpServer = z.infer<typeof McpServer>;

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
  /** The command that will be run, e.g. ["gemini", "--acp"]. */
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
  /** Claude suggests your next message after each turn (greyed out in the message box; Tab takes it). */
  promptSuggestions: z.boolean(),
  /** The session window's Details panel (left): shown or not on wide screens, and which sections are folded up. */
  sessionPanel: z.object({ open: z.boolean(), collapsed: z.array(z.string()) }),
  /** The sidebar's sections ("sessions": active sessions of every project, "projects") that are folded up. */
  sidebar: z.object({ collapsed: z.array(z.enum(["sessions", "projects"])) }),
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
  promptSuggestions: true,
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
