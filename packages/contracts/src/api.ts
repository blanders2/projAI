import { z } from "zod";
import {
  AgentAvailability,
  Attachment,
  ClaudeHistorySession,
  McpServer,
  PromptImage,
  AgentKind,
  DirListing,
  Host,
  HubSettings,
  AgentQuestion,
  PermissionOption,
  Platform,
  QuestionAnswers,
  Project,
  ProjectGroup,
  PushSubscriptionInfo,
  RemoteMode,
  RemoteStatus,
  SessionControls,
  TurnStats,
  Repo,
  VcsKind,
  VcsStatus,
  Session,
  Snapshot,
  SessionEvent,
  StoredEvent,
} from "./model.ts";
import { Artifact, ArtifactCommand, ArtifactRule } from "./artifacts.ts";
import { GitSshCheck, TrackerAuth } from "./githubAuth.ts";
import { ChangedFile } from "./compare.ts";
import { SessionLog } from "./worktrees.ts";
import { SkillBundle, SkillInfo } from "./skills.ts";
import { AgentLocations, LocationToolName, ReadMention } from "./locations.ts";
import {
  LocalItemKind,
  ProjectTracker,
  TrackerAccount,
  TrackerKind,
  TrackerSource,
  TrackerStatus,
  TrackerWorkflow,
  WorkItem,
  WorkItemLink,
} from "./trackers.ts";

/** A choice on a tracker (Plan.io time entry activities). */
const NamedId = z.object({ id: z.string(), name: z.string() });

/** What a report on a work item can do: comment, change status, log time. Each is optional. */
const ReportParams = z.object({
  item: WorkItem,
  /** The session the report is about (its time, and the agent's last reply as the default summary). */
  sessionId: z.string().nullable(),
  comment: z.string().trim().max(20_000).nullable(),
  statusId: z.string().nullable(),
  hours: z.number().min(0).max(24).nullable(),
  activityId: z.string().nullable().optional(),
  /** YYYY-MM-DD; defaults to today. */
  spentOn: z.string().nullable().optional(),
});

/**
 * Method tables. Each entry is { params, result } as zod schemas. The server
 * validates params; clients get static types from the same table.
 */
export type MethodTable = Record<string, { params: z.ZodType; result: z.ZodType }>;

const Ok = z.object({ ok: z.literal(true) });
const McpAction = z.enum(["reconnect", "enable", "disable"]);

/** Hub <-> UI (web or desktop), over WebSocket. */
export const HubMethods = {
  "state.snapshot": { params: z.object({}), result: Snapshot },
  /** About this hub, for Settings. */
  "hub.info": {
    params: z.object({}),
    result: z.object({ version: z.string(), dataDir: z.string(), background: z.boolean(), platform: z.string() }),
  },
  /** Changes hub settings (only the fields given; `notify` may be partial). Returns the full settings. */
  "settings.update": {
    params: HubSettings.omit({ notify: true }).partial().extend({ notify: HubSettings.shape.notify.partial().optional() }),
    result: HubSettings,
  },
  /** Who is asking: this computer, or a paired remote device. */
  "client.info": {
    params: z.object({}),
    result: z.object({ remote: z.boolean(), deviceName: z.string().nullable() }),
  },

  "hosts.add": {
    params: z.object({
      name: z.string().min(1),
      kind: z.enum(["local", "ssh"]),
      sshTarget: z.string().min(1).nullable(),
    }),
    result: Host,
  },
  "hosts.remove": { params: z.object({ hostId: z.string() }), result: Ok },
  "hosts.connect": { params: z.object({ hostId: z.string() }), result: Ok },
  /** Browse folders on a host. `path: null` starts at the host's home directory. */
  "hosts.listDir": { params: z.object({ hostId: z.string(), path: z.string().nullable() }), result: DirListing },
  /** The skills in each skill directory (Settings → Skills), read on the computer that holds it. */
  "skills.list": {
    params: z.object({}),
    result: z.object({ dirs: z.array(z.object({ hostId: z.string(), path: z.string(), skills: z.array(SkillInfo), error: z.string().nullable() })) }),
  },
  /** Whether a git server (default github.com) accepts this computer's SSH key, as git would use it. */
  "hosts.checkGitSsh": { params: z.object({ hostId: z.string(), server: z.string().optional() }), result: GitSshCheck },

  "projects.create": { params: z.object({ name: z.string().min(1) }), result: Project },
  "projects.rename": { params: z.object({ projectId: z.string(), name: z.string().min(1) }), result: Project },
  "projects.remove": { params: z.object({ projectId: z.string() }), result: Ok },
  /** Puts a project in a sidebar group (null: no group). */
  "projects.setGroup": { params: z.object({ projectId: z.string(), groupId: z.string().nullable() }), result: Ok },
  /** Folds a project up (or out) in the sidebar. */
  "projects.setCollapsed": { params: z.object({ projectId: z.string(), collapsed: z.boolean() }), result: Ok },
  "projectGroups.create": { params: z.object({ name: z.string().trim().min(1).max(100) }), result: ProjectGroup },
  "projectGroups.rename": { params: z.object({ groupId: z.string(), name: z.string().trim().min(1).max(100) }), result: Ok },
  /** Deletes a group; its projects stay, without a group. */
  "projectGroups.remove": { params: z.object({ groupId: z.string() }), result: Ok },
  "projectGroups.setCollapsed": { params: z.object({ groupId: z.string(), collapsed: z.boolean() }), result: Ok },

  /** Adds a location: a repository instance (default; must be a git checkout) or a folder (must not be one). */
  // ---- compare in your diff tool (roadmap 15) --------------------------------------------
  /** What changed in a session's main location since it started (or the last commit): git's view, untracked included. */
  "compare.changes": {
    params: z.object({ sessionId: z.string() }),
    result: z.object({ base: z.string().nullable(), baseLabel: z.string(), files: z.array(ChangedFile), error: z.string().nullable() }),
  },
  /** Opens a session's changes in the diff tool: one file (its version at the start against now), or all of them. */
  "compare.session": { params: z.object({ sessionId: z.string(), file: z.string().nullable() }), result: z.object({ command: z.string() }) },
  /** Opens two instances of a repository (whole folders, or one file in both) in the diff tool. */
  "compare.instances": {
    params: z.object({ leftRepoId: z.string(), rightRepoId: z.string(), file: z.string().nullable() }),
    result: z.object({ command: z.string() }),
  },
  /** Opens an artifact's local working copy against the original on its computer. */
  "compare.artifactCopy": { params: z.object({ repoId: z.string(), artifactId: z.string() }), result: z.object({ command: z.string() }) },
  /** Which known diff tools are installed on the computer running projAI. */
  "compare.tools": { params: z.object({}), result: z.object({ installed: z.array(z.string()) }) },
  /** Terminal presets found on the hub's computer (ids), and its platform (which presets apply). */
  "terminal.tools": { params: z.object({}), result: z.object({ installed: z.array(z.string()), platform: z.string() }) },

  // ---- worktrees (roadmap 17) and session logs ---------------------------------------------------
  /**
   * Makes a git worktree of each instance (on its computer, next to it or under the worktree folder) on `branch`:
   * the local branch if there is one, else the remote's, else a new one. With `item`, the worktrees are associated
   * with that work item. Each becomes an instance (`worktreeOf` its source). Failures are reported per instance.
   */
  /**
   * Worktrees (separate checkouts) of instances on `branch`. An SVN branch that doesn't exist yet is made on the server
   * only with `serverBranch` (it's a commit everyone sees); without it that instance fails with `needsServerBranch`,
   * the URL it would make, so you can be asked first.
   */
  "worktrees.create": {
    params: z.object({ sourceRepoIds: z.array(z.string()).min(1), branch: z.string().min(1), item: WorkItem.nullable(), serverBranch: z.boolean().optional() }),
    result: z.object({
      repos: z.array(Repo),
      failed: z.array(z.object({ repoId: z.string(), error: z.string(), needsServerBranch: z.string().nullable() })),
    }),
  },
  /**
   * Removes a worktree (git worktree remove) and its instance. Without `force` it refuses, returning what would be lost,
   * when there are uncommitted changes or commits on no remote. Its branch stays. Sessions in it must not be working.
   */
  "worktrees.remove": {
    params: z.object({ repoId: z.string(), force: z.boolean() }),
    result: z.object({ removed: z.boolean(), dirty: z.number(), unpushed: z.number() }),
  },
  /** A work item is done: save its sessions' logs and remove its worktrees (those with unsaved work only with `force`). */
  "worktrees.finishItem": {
    params: z.object({ itemKey: z.string(), force: z.boolean() }),
    result: z.object({
      removed: z.array(z.string()),
      blocked: z.array(z.object({ repoId: z.string(), name: z.string(), dirty: z.number(), unpushed: z.number() })),
      logs: z.number(),
    }),
  },
  /** Saves (or updates) a session's log now; it must be linked to a work item. */
  "logs.save": { params: z.object({ sessionId: z.string() }), result: SessionLog },
  "logs.remove": { params: z.object({ logId: z.string() }), result: Ok },


  // ---- trackers (read-only for now) -----------------------------------------
  /**
   * Connects a tracker account after checking the credentials. GitHub: a token, or the GitHub CLI's login on this
   * computer (`baseUrl` defaults to https://api.github.com). Plan.io: the site URL and your API key. Secrets stay on
   * the hub.
   */
  "trackers.addAccount": {
    /** `auth: "gh-cli"` uses the GitHub CLI's login on this computer instead of a token (GitHub only). */
    params: z.object({ kind: TrackerKind, baseUrl: z.string().nullable(), token: z.string().optional(), auth: TrackerAuth.optional() }),
    result: TrackerAccount,
  },
  /** Disconnects an account; projects keep their names but lose the trackers that used it. */
  "trackers.removeAccount": { params: z.object({ accountId: z.string() }), result: Ok },
  /** What an account can attach: GitHub repositories and Projects boards, or Plan.io projects (with parents). */
  "trackers.catalog": {
    params: z.object({ accountId: z.string(), query: z.string().optional() }),
    result: z.object({ sources: z.array(TrackerSource) }),
  },
  /** Creates a tracker project: named after the tracker project, and following its name. */
  "projects.createFromTracker": { params: z.object({ accountId: z.string(), source: TrackerSource }), result: Project },
  /** Attaches a tracker to a project; `adoptName` makes it a tracker project named after it. */
  "trackers.link": {
    params: z.object({ projectId: z.string(), accountId: z.string(), source: TrackerSource, adoptName: z.boolean() }),
    result: ProjectTracker,
  },
  /** Detaches a tracker (a project named after it becomes a custom project, keeping its name). Nothing changes on the tracker. */
  "trackers.unlink": { params: z.object({ trackerId: z.string() }), result: Ok },

  // ---- work items ---------------------------------------------------------------
  /**
   * A project's work items: its trackers' (fetched now, briefly cached) and its own. Trackers that can't be
   * reached are reported in `errors` while the others still list.
   */
  "workItems.list": {
    params: z.object({ projectId: z.string(), includeClosed: z.boolean().optional(), refresh: z.boolean().optional() }),
    result: z.object({ items: z.array(WorkItem), errors: z.array(z.object({ trackerId: z.string(), message: z.string() })) }),
  },
  /** Finds one work item from a pasted issue URL, `#123` or `owner/repo#123`. */
  "workItems.resolve": { params: z.object({ projectId: z.string(), text: z.string().min(1) }), result: WorkItem },
  /** Adds one of the project's own work items. */
  "workItems.create": {
    params: z.object({ projectId: z.string(), title: z.string().trim().min(1).max(300), description: z.string().nullable(), kind: LocalItemKind }),
    result: WorkItem,
  },
  /** Changes one of the project's own work items (tracker items are changed on the tracker). */
  "workItems.update": {
    params: z.object({
      key: z.string(),
      title: z.string().trim().min(1).max(300).optional(),
      description: z.string().nullable().optional(),
      kind: LocalItemKind.optional(),
      open: z.boolean().optional(),
    }),
    result: WorkItem,
  },
  "workItems.remove": { params: z.object({ key: z.string() }), result: Ok },
  /**
   * Associates a session or a repository instance (exactly one) with a work item. The item comes as listed;
   * the hub checks it belongs to the project. A session's first association is its main one.
   */
  "workItems.associate": {
    params: z.object({
      item: WorkItem,
      sessionId: z.string().nullable(),
      repoId: z.string().nullable(),
      note: z.string().trim().max(200).nullable(),
    }),
    result: WorkItemLink,
  },
  "workItems.dissociate": { params: z.object({ linkId: z.string() }), result: Ok },

  // ---- work items drive sessions (writes to trackers) --------------------------------
  /** A tracker's statuses (and Plan.io time activities), with its workflow or a suggested one. */
  "trackers.statuses": {
    params: z.object({ trackerId: z.string() }),
    result: z.object({ statuses: z.array(TrackerStatus), activities: z.array(NamedId), workflow: TrackerWorkflow, saved: z.boolean() }),
  },
  "trackers.setWorkflow": { params: z.object({ trackerId: z.string(), workflow: TrackerWorkflow }), result: ProjectTracker },
  /** Time spent on a work item: the sessions it is the main work item of, per session and per day, and what was logged. */
  "workItems.time": {
    params: z.object({ projectId: z.string(), itemKey: z.string() }),
    result: z.object({
      sessions: z.array(z.object({ sessionId: z.string(), agentMs: z.number(), youMs: z.number(), loggedHours: z.number() })),
      byDay: z.array(z.object({ date: z.string(), agentMs: z.number(), youMs: z.number() })),
      loggedHours: z.number(),
    }),
  },
  /**
   * What a report from a session on a work item would say: the agent's last reply as a draft summary, the
   * session's time not logged yet, and the statuses to choose from (with the workflow's suggestion).
   */
  "workItems.reportDraft": {
    params: z.object({ item: WorkItem, sessionId: z.string().nullable(), completing: z.boolean() }),
    result: z.object({
      summary: z.string(),
      unloggedMs: z.number(),
      suggestedHours: z.number(),
      statuses: z.array(TrackerStatus),
      suggestedStatusId: z.string().nullable(),
      activities: z.array(NamedId),
      activityId: z.string().nullable(),
      /** What this tracker can take: GitHub has no time tracking (time then goes into the comment). */
      canLogTime: z.boolean(),
    }),
  },
  /** Posts a comment, changes the status and/or logs time on a work item; each part reports its own outcome. */
  "workItems.report": {
    params: ReportParams,
    result: z.object({ done: z.array(z.string()), errors: z.array(z.string()) }),
  },
  /** Makes this the session's main work item. */
  "workItems.setMain": { params: z.object({ linkId: z.string() }), result: Ok },
  /** "This is a bug": a new project work item from a session (prefilled from it), associated with it. */
  "workItems.captureFromSession": {
    params: z.object({ sessionId: z.string(), title: z.string().trim().min(1).max(300), description: z.string().nullable(), kind: LocalItemKind }),
    result: z.object({ item: WorkItem, link: WorkItemLink }),
  },

  // ---- artifacts (detected files: schematics, boards, ...) -------------------------------
  /** Scan one location (or all) for artifacts now. */
  "artifacts.rescan": { params: z.object({ repoId: z.string().nullable() }), result: Ok },
  /** Your own rules and which built-in ones are off. Local-only: rules hold commands run on your computers. */
  "artifacts.setRules": { params: z.object({ custom: z.array(ArtifactRule), disabled: z.array(z.string()) }), result: Ok },
  /** Renders an artifact on the computer that holds it (the rule's preview command); images are served at their urls. */
  "artifacts.preview": {
    params: z.object({ repoId: z.string(), artifactId: z.string() }),
    result: z.object({ images: z.array(z.object({ name: z.string(), url: z.string() })), cached: z.boolean() }),
  },
  /**
   * Opens an artifact on this computer: in place if it is here, else in a local working copy (made now, or
   * refreshed if you haven't changed it). Returns what was opened.
   */
  "artifacts.open": { params: z.object({ repoId: z.string(), artifactId: z.string() }), result: z.object({ path: z.string(), copied: z.boolean() }) },
  /**
   * Sends changes made in a local working copy back to the computer it came from. Refuses (listing the files) if
   * the original changed since the copy was made, unless `force`.
   */
  "artifacts.sendBack": {
    params: z.object({ repoId: z.string(), artifactId: z.string(), force: z.boolean() }),
    result: z.object({ written: z.array(z.string()), conflicts: z.array(z.string()) }),
  },
  /** Forgets a local working copy (and deletes it from this computer). */
  "artifacts.dropCopy": { params: z.object({ repoId: z.string(), artifactId: z.string() }), result: Ok },

  "repos.add": {
    params: z.object({
      projectId: z.string(),
      hostId: z.string(),
      path: z.string().min(1),
      name: z.string().min(1).nullable(),
      /** A repository instance (the default: a checkout, its version-control system detected) or a plain folder. */
      kind: z.enum(["instance", "folder"]).optional(),
    }),
    result: Repo,
  },
  "repos.remove": { params: z.object({ repoId: z.string() }), result: Ok },
  "repos.refresh": { params: z.object({ repoId: z.string(), fetch: z.boolean() }), result: Ok },
  /** Files in the repo matching `query` (fuzzy, best first), for @-mentions. Paths are relative, with "/". */
  "repos.searchFiles": {
    params: z.object({ repoId: z.string(), query: z.string(), limit: z.number().int().min(1).max(200).optional() }),
    result: z.object({ files: z.array(z.string()) }),
  },

  /** Stores an image to send with a message. `data` is base64. Shown again at /api/attachments/<id>. */
  "attachments.upload": {
    params: z.object({ name: z.string(), mimeType: z.string(), data: z.string().min(1) }),
    result: Attachment,
  },

  "actions.openInEditor": { params: z.object({ repoId: z.string() }), result: z.object({ command: z.string() }) },
  "actions.openInShell": { params: z.object({ repoId: z.string() }), result: z.object({ command: z.string() }) },

  /** Which agent CLIs are installed on a host. */
  "agents.detect": { params: z.object({ hostId: z.string() }), result: z.object({ agents: z.array(AgentAvailability) }) },
  /**
   * Installs an agent CLI on a computer with its vendor's installer (or npm), without admin rights. Returns what ran,
   * its output, and the agents found afterwards; signing in is still done once on that computer.
   */
  "agents.install": {
    params: z.object({ hostId: z.string(), agent: AgentKind }),
    result: z.object({ ok: z.boolean(), command: z.string(), output: z.string(), agents: z.array(AgentAvailability) }),
  },

  /** Starts the agent on the repo's host and opens an ACP session. Resolves once the session is ready. */
  "sessions.create": {
    params: z.object({ repoId: z.string(), agent: AgentKind, locations: z.array(z.string()).optional() }),
    result: Session,
  },
  /**
   * The other locations a session works in. Only while the agent isn't in a turn; a running agent is stopped and
   * picks them up when it resumes at the next message. Other computers' locations need Claude Code.
   */
  "sessions.setLocations": { params: z.object({ sessionId: z.string(), repoIds: z.array(z.string()) }), result: Session },
  /**
   * Sends a message. Returns once accepted; the turn streams in via `sessionEvents`. Resumes a stopped session
   * first. While the agent is working, a Claude session takes it at once ("steering": Claude reads it at
   * its next step, like typing into the terminal while it works); other agents, or `queue: true`, put it in the
   * queue to go out when the turn ends.
   */
  "sessions.prompt": {
    params: z.object({ sessionId: z.string(), text: z.string().min(1), attachments: z.array(Attachment).optional(), queue: z.boolean().optional() }),
    result: z.object({ queued: z.boolean(), steered: z.boolean().optional() }),
  },
  /** Claude Code conversations on the repo's machine, newest first (e.g. ones you had in the terminal). */
  "sessions.claudeHistory": { params: z.object({ repoId: z.string() }), result: z.object({ sessions: z.array(ClaudeHistorySession) }) },
  /**
   * Brings a Claude Code conversation into projAI: a stopped session with its history, which continues it
   * (resuming the same Claude session) when you send a message. Returns the existing session if already imported.
   */
  "sessions.importClaude": { params: z.object({ repoId: z.string(), claudeSessionId: z.string() }), result: Session },
  /** Removes a queued message; with `send`, sends it now instead (if the agent is free, or steers it into a Claude turn). */
  "sessions.dequeue": { params: z.object({ sessionId: z.string(), id: z.string(), send: z.boolean() }), result: Ok },
  /** Asks the agent to stop the current turn. */
  "sessions.cancel": { params: z.object({ sessionId: z.string() }), result: Ok },
  "sessions.respondPermission": {
    params: z.object({ sessionId: z.string(), requestId: z.string(), optionId: z.string().nullable() }),
    result: Ok,
  },
  /** Answers an agent's question; `answers: null` dismisses it. */
  "sessions.answerQuestion": {
    params: z.object({ sessionId: z.string(), requestId: z.string(), answers: QuestionAnswers.nullable() }),
    result: Ok,
  },
  /**
   * Claude sessions: go back to just before the user message at `seq`. `conversation` drops it and everything after
   * (the message text comes back so it can be edited and resent); `code` restores files Claude edited since then.
   */
  "sessions.rewind": {
    params: z.object({ sessionId: z.string(), seq: z.number().int(), conversation: z.boolean(), code: z.boolean() }),
    result: z.object({ text: z.string().nullable(), attachments: z.array(Attachment), filesChanged: z.array(z.string()) }),
  },
  /** Ends the agent process. The transcript is kept; the session can be resumed if the agent supports it. */
  "sessions.stop": { params: z.object({ sessionId: z.string() }), result: Ok },
  "sessions.remove": { params: z.object({ sessionId: z.string() }), result: Ok },
  "sessions.rename": { params: z.object({ sessionId: z.string(), title: z.string().trim().min(1).max(200) }), result: Ok },
  /** Pins the session to the top of its project's list (or unpins it). */
  "sessions.setPinned": { params: z.object({ sessionId: z.string(), pinned: z.boolean() }), result: Ok },
  /**
   * Marks the session complete (or reopens it). Completing ends its agent process if it's idle (the session stays
   * resumable) and unpins it; it is refused while the agent is working.
   */
  "sessions.setCompleted": { params: z.object({ sessionId: z.string(), completed: z.boolean() }), result: Ok },
  /** Switch model / mode. Applied now if the agent runs, and remembered for when it resumes. */
  "sessions.setModel": { params: z.object({ sessionId: z.string(), model: z.string() }), result: Ok },
  "sessions.setMode": { params: z.object({ sessionId: z.string(), mode: z.string() }), result: Ok },
  "sessions.setEffort": { params: z.object({ sessionId: z.string(), effort: z.string() }), result: Ok },
  /** Claude sessions: the MCP servers Claude Code loaded, with status and tools. The agent must be running. */
  "sessions.mcpStatus": { params: z.object({ sessionId: z.string() }), result: z.object({ servers: z.array(McpServer) }) },
  "sessions.mcpAction": {
    params: z.object({ sessionId: z.string(), server: z.string(), action: McpAction }),
    result: z.object({ servers: z.array(McpServer) }),
  },
  "sessions.transcript": { params: z.object({ sessionId: z.string() }), result: z.object({ events: z.array(StoredEvent) }) },

  // Remote access. These are refused for remote clients (see LOCAL_ONLY_METHODS).
  "remote.status": { params: z.object({}), result: RemoteStatus },
  "remote.configure": { params: z.object({ mode: RemoteMode }), result: RemoteStatus },
  /** A one-time code (shown as a QR code) that pairs one device. */
  "remote.createPairing": {
    params: z.object({}),
    result: z.object({ code: z.string(), url: z.string().nullable(), expiresAt: z.string() }),
  },
  "remote.revokeDevice": { params: z.object({ deviceId: z.string() }), result: Ok },

  // Push notifications (Web Push). Phones call these, so they are not local-only.
  "push.config": { params: z.object({}), result: z.object({ publicKey: z.string() }) },
  /** Registers this browser for notifications (tied to the calling device, if remote). */
  "push.subscribe": { params: z.object({ subscription: PushSubscriptionInfo }), result: Ok },
  "push.unsubscribe": { params: z.object({ endpoint: z.string() }), result: Ok },
  /** Sends a test notification to one subscription. */
  "push.test": { params: z.object({ endpoint: z.string() }), result: Ok },
} satisfies MethodTable;

/**
 * Methods a paired remote device may not call: managing remote access itself,
 * and launching programs on this computer's desktop.
 */
export const LOCAL_ONLY_METHODS: readonly (keyof typeof HubMethods)[] = [
  // Tracker credentials are entered and removed on this computer only.
  "trackers.addAccount",
  "trackers.removeAccount",
  // Artifact rules run commands on your computers; opening and copies act on this computer's desktop.
  "artifacts.setRules",
  "artifacts.open",
  "artifacts.sendBack",
  "artifacts.dropCopy",
  // The diff tool opens on this computer's desktop.
  "compare.session",
  "compare.instances",
  "compare.artifactCopy",
  "remote.status",
  "remote.configure",
  "remote.createPairing",
  "remote.revokeDevice",
  "actions.openInEditor",
  "actions.openInShell",
  "terminal.tools",
];
export type HubMethods = typeof HubMethods;

/** Hub -> UI push notifications. */
export const HubEvents = {
  snapshot: Snapshot,
  /** New or changed transcript events (upsert by seq: streamed text grows the last event). */
  sessionEvents: z.object({ sessionId: z.string(), events: z.array(StoredEvent) }),
} as const;
export type HubEvents = typeof HubEvents;

/** Hub <-> hostd, over the daemon's stdio (locally or through ssh). */
export const HostdMethods = {
  ping: {
    params: z.object({}),
    result: z.object({
      version: z.string(),
      platform: Platform,
      hostname: z.string(),
      nodeVersion: z.string(),
      home: z.string(),
    }),
  },
  /** Which version-control system `path` is a checkout of (it or a folder above it), if any. */
  "vcs.detect": { params: z.object({ path: z.string() }), result: z.object({ vcs: VcsKind.nullable() }) },
  /** A checkout's status; with `fetch`, after updating from the server (git: `fetch`). */
  "vcs.status": {
    params: z.object({ vcs: VcsKind, path: z.string(), fetch: z.boolean() }),
    result: VcsStatus,
  },
  "fs.list": { params: z.object({ path: z.string().nullable() }), result: DirListing },
  /** Files under `path` (in a checkout: the ones its version control lists, ignored ones left out), fuzzy-matched. */
  "fs.searchFiles": {
    params: z.object({ path: z.string(), query: z.string(), limit: z.number().int() }),
    result: z.object({ files: z.array(z.string()) }),
  },
  /** Artifacts under `path` by the given rules (checking file contents where a rule asks). */
  "artifacts.scan": {
    params: z.object({ path: z.string(), rules: z.array(ArtifactRule) }),
    result: z.object({ artifacts: z.array(Artifact), truncated: z.boolean() }),
  },
  /** Runs a rule's command on `file` (absolute) with a fresh {out} folder; returns what it wrote there (base64). */
  "artifacts.render": {
    params: z.object({ file: z.string(), command: ArtifactCommand, maxBytes: z.number().int() }),
    result: z.object({ files: z.array(z.object({ name: z.string(), data: z.string() })) }),
  },
  /** Every file under `dir` (absolute), base64, with hashes; for working copies. Fails over `maxBytes` in total. */
  "fs.readTree": {
    params: z.object({ dir: z.string(), maxBytes: z.number().int() }),
    result: z.object({ files: z.array(z.object({ rel: z.string(), data: z.string(), sha256: z.string() })) }),
  },
  "fs.hashTree": {
    params: z.object({ dir: z.string() }),
    result: z.object({ files: z.array(z.object({ rel: z.string(), sha256: z.string() })) }),
  },
  /** Writes files (relative paths, which must stay inside `dir`). */
  /** `ssh -T git@<server>` without prompts; the hub reads the answer (parseSshCheck). */
  "git.sshCheck": {
    params: z.object({ server: z.string() }),
    result: z.object({ exitCode: z.number().nullable(), output: z.string(), missing: z.boolean() }),
  },
  /**
   * A separate checkout of the checkout at `path`, with `branch` in `dir` (git: a worktree of the local branch, else
   * the remote's, else a new one from the current commit; SVN: a checkout of the branch's URL, a missing branch made
   * on the server only with `serverBranch`, else it fails with "NEEDS_SERVER_BRANCH <url>: …").
   */
  "vcs.checkoutAdd": {
    params: z.object({ vcs: VcsKind, path: z.string(), dir: z.string(), branch: z.string(), serverBranch: z.boolean().optional() }),
    result: z.object({ dir: z.string(), newBranch: z.boolean() }),
  },
  /** What removing a separate checkout would lose: uncommitted changes, and commits that are on no remote. */
  "vcs.checkoutState": {
    params: z.object({ vcs: VcsKind, dir: z.string() }),
    result: z.object({ dirty: z.number(), unpushed: z.number() }),
  },
  /** Removes a separate checkout (with `force`: even with changes); the branch stays. */
  "vcs.checkoutRemove": { params: z.object({ vcs: VcsKind, path: z.string(), dir: z.string(), force: z.boolean() }), result: Ok },
  /** The skills in a skill directory here ("~" = home). */
  "skills.scan": { params: z.object({ dir: z.string() }), result: z.object({ dir: z.string(), skills: z.array(SkillInfo) }) },
  /** Every skill's files in a skill directory here, for agents on any computer. */
  "skills.read": {
    params: z.object({ dir: z.string() }),
    result: z.object({ skills: z.array(SkillInfo), files: z.array(z.object({ rel: z.string(), data: z.string() })) }),
  },
  /** Files changed since revision `base` (default: the current one) in a checkout here, untracked ones included; `base` comes back resolved. */
  "vcs.changes": {
    params: z.object({ vcs: VcsKind, path: z.string(), base: z.string().nullable() }),
    result: z.object({ base: z.string().nullable(), files: z.array(ChangedFile) }),
  },
  /** Files as they were at a revision (null data: not there at that revision). */
  "vcs.show": {
    params: z.object({ vcs: VcsKind, path: z.string(), rev: z.string(), files: z.array(z.string()) }),
    result: z.object({ files: z.array(z.object({ rel: z.string(), data: z.string().nullable() })) }),
  },
  /** Files under `root` (`files` null: every file its version control lists, or all for a folder), base64, up to `maxBytes`. */
  "fs.readFiles": {
    params: z.object({ root: z.string(), files: z.array(z.string()).nullable(), maxBytes: z.number() }),
    result: z.object({ files: z.array(z.object({ rel: z.string(), data: z.string().nullable() })) }),
  },
  "fs.writeFiles": {
    params: z.object({ dir: z.string(), files: z.array(z.object({ rel: z.string(), data: z.string() })) }),
    result: Ok,
  },
  /** A location tool, run here for a session whose agent is on another computer. Paths stay inside `root`. */
  "location.tool": {
    params: z.object({ root: z.string(), tool: LocationToolName, input: z.record(z.string(), z.unknown()) }),
    result: z.object({ text: z.string(), isError: z.boolean() }),
  },
  /** @-mentioned files in a location here, read for an agent on another computer. */
  "location.mentions": {
    params: z.object({
      root: z.string(),
      paths: z.array(z.string()),
      exports: z.array(z.object({ patterns: z.array(z.string()), command: ArtifactCommand })).optional(),
    }),
    result: z.object({ mentions: z.array(ReadMention) }),
  },

  /** Claude Code sessions recorded for the folder `cwd` (read from Claude's own files; no model calls). */
  "claude.sessions": {
    params: z.object({ cwd: z.string() }),
    result: z.object({
      sessions: z.array(
        z.object({
          sessionId: z.string(),
          title: z.string(),
          firstPrompt: z.string().nullable(),
          gitBranch: z.string().nullable(),
          updatedAt: z.string(),
        }),
      ),
    }),
  },
  /** One Claude Code session's conversation, as transcript events. */
  "claude.history": {
    params: z.object({ cwd: z.string(), sessionId: z.string() }),
    result: z.object({ events: z.array(SessionEvent) }),
  },

  "agent.install": {
    params: z.object({ agent: AgentKind }),
    result: z.object({ ok: z.boolean(), command: z.string(), output: z.string(), agents: z.array(AgentAvailability) }),
  },
  "agent.detect": { params: z.object({}), result: z.object({ agents: z.array(AgentAvailability) }) },
  /**
   * Launches an agent and creates (or, with loadSessionId, reloads) an ACP session.
   * `key` is the hub's session id; every later call and notification uses it.
   */
  "agent.start": {
    params: z.object({
      key: z.string(),
      agent: AgentKind,
      cwd: z.string(),
      loadSessionId: z.string().nullable(),
      /** Model / mode to apply if the agent offers them (remembered from earlier). */
      model: z.string().nullable().optional(),
      mode: z.string().nullable().optional(),
      effort: z.string().nullable().optional(),
      /** The session has a work item: give the agent the work-item tools (Claude). */
      workItemTools: z.boolean().optional(),
      /** The session's other locations. */
      locations: AgentLocations.nullable().optional(),
      /** Skills from Settings → Skills, copied to this computer for the agent. */
      skills: SkillBundle.nullable().optional(),
      /** Claude: suggest the next message after each turn (a `prompt_suggestion` update). */
      promptSuggestions: z.boolean().optional(),
    }),
    result: z.object({
      acpSessionId: z.string(),
      agentInfo: z.string().nullable(),
      canResume: z.boolean(),
      controls: SessionControls.nullable().optional(),
      acceptsImages: z.boolean().optional(),
    }),
  },
  "agent.setModel": { params: z.object({ key: z.string(), model: z.string() }), result: Ok },
  "agent.setMode": { params: z.object({ key: z.string(), mode: z.string() }), result: Ok },
  "agent.setEffort": { params: z.object({ key: z.string(), effort: z.string() }), result: Ok },
  "agent.mcpStatus": { params: z.object({ key: z.string() }), result: z.object({ servers: z.array(McpServer) }) },
  "agent.mcpAction": {
    params: z.object({ key: z.string(), server: z.string(), action: McpAction }),
    result: z.object({ servers: z.array(McpServer) }),
  },
  /** Runs one turn. Resolves when the turn ends (can take many minutes). `messageId` is a UUID for the prompt. */
  /** `files`: paths @-mentioned in the message (relative to cwd); hostd reads them and sends them along. */
  "agent.prompt": {
    params: z.object({
      key: z.string(),
      text: z.string(),
      messageId: z.string().optional(),
      images: z.array(PromptImage).optional(),
      files: z.array(z.string()).optional(),
      /** @-mentioned artifacts are sent as what these commands export (e.g. a schematic's netlist) when they work. */
      exports: z.array(z.object({ patterns: z.array(z.string()), command: ArtifactCommand })).optional(),
      /** Mentioned files from locations on other computers, already read there. */
      mentions: z.array(ReadMention).optional(),
    }),
    result: z.object({ stopReason: z.string(), checkpoint: z.string().nullable().optional(), stats: TurnStats.nullable().optional() }),
  },
  "agent.answer": {
    params: z.object({ key: z.string(), requestId: z.string(), answers: QuestionAnswers.nullable() }),
    result: Ok,
  },
  /**
   * Claude only. `code`: restore files to their state at the prompt `messageId`. `conversation`: fork the session
   * so it ends at `resumeAt` (the kept turn's checkpoint; null = start over empty). Returns the session id to use now.
   */
  "agent.rewind": {
    params: z.object({
      key: z.string(),
      cwd: z.string(),
      messageId: z.string(),
      resumeAt: z.string().nullable(),
      conversation: z.boolean(),
      code: z.boolean(),
    }),
    result: z.object({ acpSessionId: z.string(), filesChanged: z.array(z.string()), codeError: z.string().nullable() }),
  },
  /**
   * Claude sessions: a message for the turn that is running (or about to). Claude Code folds it into that turn at its
   * next step; if the turn ends first, it starts a turn of its own (reported through `agent.selfTurn`).
   */
  "agent.steer": {
    params: z.object({
      key: z.string(),
      text: z.string(),
      messageId: z.string().optional(),
      images: z.array(PromptImage).optional(),
      files: z.array(z.string()).optional(),
      exports: z.array(z.object({ patterns: z.array(z.string()), command: ArtifactCommand })).optional(),
      mentions: z.array(ReadMention).optional(),
    }),
    result: Ok,
  },
  "agent.cancel": { params: z.object({ key: z.string() }), result: Ok },
  "agent.permission": {
    params: z.object({ key: z.string(), requestId: z.string(), optionId: z.string().nullable() }),
    result: Ok,
  },
  "agent.stop": { params: z.object({ key: z.string() }), result: Ok },
  /** Claude sessions: turn the work-item tools (and the work-item skill's instructions) on or off. */
  "agent.setWorkItemTools": { params: z.object({ key: z.string(), enabled: z.boolean() }), result: Ok },
} satisfies MethodTable;
export type HostdMethods = typeof HostdMethods;

export const WORK_ITEM_TOOLS = ["read_work_item", "comment_on_work_item", "set_work_item_status", "log_time_on_work_item"] as const;
export const WorkItemToolName = z.enum(WORK_ITEM_TOOLS);
export type WorkItemToolName = z.infer<typeof WorkItemToolName>;

/** hostd -> hub requests: the agents' work-item tools act through the hub, which holds the tracker credentials. */
export const HubFromHostdMethods = {
  /** A location tool call from a session's agent, for one of its locations on another computer. */
  "location.tool": {
    params: z.object({ key: z.string(), tool: LocationToolName, input: z.record(z.string(), z.unknown()) }),
    result: z.object({ text: z.string(), isError: z.boolean() }),
  },
  "workItem.tool": {
    params: z.object({ key: z.string(), tool: WorkItemToolName, input: z.record(z.string(), z.unknown()) }),
    result: z.object({ text: z.string(), isError: z.boolean() }),
  },
} satisfies MethodTable;
export type HubFromHostdMethods = typeof HubFromHostdMethods;

/** hostd -> hub notifications. */
export const HostdNotifications = {
  /** A raw ACP session/update payload. `replay` is true while session/load replays history. */
  "agent.update": z.object({ key: z.string(), update: z.record(z.string(), z.unknown()), replay: z.boolean() }),
  "agent.permissionRequest": z.object({
    key: z.string(),
    requestId: z.string(),
    toolCall: z.record(z.string(), z.unknown()).nullable(),
    options: z.array(PermissionOption),
  }),
  "agent.questionRequest": z.object({ key: z.string(), requestId: z.string(), questions: z.array(AgentQuestion) }),
  /**
   * Claude started or finished a turn on its own, with no prompt from you (e.g. woken by a background command
   * finishing or a Monitor event). Turns you started end through `agent.prompt`'s result instead.
   */
  "agent.selfTurn": z.discriminatedUnion("state", [
    z.object({ key: z.string(), state: z.literal("started") }),
    z.object({
      key: z.string(),
      state: z.literal("ended"),
      stopReason: z.string(),
      checkpoint: z.string().nullable(),
      stats: TurnStats.nullable(),
      /** Set when the turn failed. */
      error: z.string().optional(),
    }),
  ]),
  /** The agent process ended (crash, killed, host shutting down). */
  "agent.exited": z.object({ key: z.string(), reason: z.string() }),
} as const;

export type ParamsOf<T extends MethodTable, M extends keyof T> = z.input<T[M]["params"]>;
export type ResultOf<T extends MethodTable, M extends keyof T> = z.output<T[M]["result"]>;
