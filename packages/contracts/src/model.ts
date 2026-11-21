import { z } from "zod";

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
  createdAt: z.string(),
});
export type Project = z.infer<typeof Project>;

/** A repository checkout on one host, belonging to one project. */
export const Repo = z.object({
  id: z.string(),
  projectId: z.string(),
  hostId: z.string(),
  name: z.string(),
  /** Absolute path on the host, in that host's native format (C:\src\x on Windows). */
  path: z.string(),
  createdAt: z.string(),
});
export type Repo = z.infer<typeof Repo>;

/** What `git status` says about a checkout. Produced by hostd, no ids attached. */
export const GitStatus = z.object({
  branch: z.string().nullable(),
  upstream: z.string().nullable(),
  ahead: z.number().int(),
  behind: z.number().int(),
  /** Count of changed, staged, or untracked entries. */
  dirty: z.number().int(),
  /** ISO time of the last successful `git fetch` performed by hostd, if any. */
  fetchedAt: z.string().nullable(),
  /** Set when the most recent fetch failed (offline, auth); counts may be stale. */
  fetchError: z.string().nullable(),
});
export type GitStatus = z.infer<typeof GitStatus>;

export const RepoStatus = z.object({
  repoId: z.string(),
  git: GitStatus.nullable(),
  checkedAt: z.string(),
  error: z.string().nullable(),
});
export type RepoStatus = z.infer<typeof RepoStatus>;

/** One folder in a directory listing from a host. */
export const DirEntry = z.object({
  name: z.string(),
  path: z.string(),
  isGitRepo: z.boolean(),
  hidden: z.boolean(),
});
export type DirEntry = z.infer<typeof DirEntry>;

export const DirListing = z.object({
  /** Absolute, normalized path that was listed. "" means "the drives" on Windows. */
  path: z.string(),
  /** Parent folder, or null at the top. */
  parent: z.string().nullable(),
  isGitRepo: z.boolean(),
  home: z.string(),
  separator: z.enum(["/", "\\"]),
  entries: z.array(DirEntry),
  /** True if the folder had more subfolders than were returned. */
  truncated: z.boolean(),
});
export type DirListing = z.infer<typeof DirListing>;

export const AgentKind =z.enum(["claude", "opencode", "gemini", "grok"]);
export type AgentKind = z.infer<typeof AgentKind>;

export const SessionStatus = z.enum(["idle", "running", "awaiting-approval", "error", "stopped"]);
export type SessionStatus = z.infer<typeof SessionStatus>;

/** An agent session working out of one repo. Agent wiring lands in milestone 2. */
export const Session = z.object({
  id: z.string(),
  projectId: z.string(),
  repoId: z.string(),
  agent: AgentKind,
  title: z.string(),
  status: SessionStatus,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Session = z.infer<typeof Session>;

export const Snapshot = z.object({
  hosts: z.array(Host),
  hostStates: z.array(HostState),
  projects: z.array(Project),
  repos: z.array(Repo),
  repoStatuses: z.array(RepoStatus),
  sessions: z.array(Session),
});
export type Snapshot = z.infer<typeof Snapshot>;
