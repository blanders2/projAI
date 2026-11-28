import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_SETTINGS, LocationKind, settingsWithDefaults } from "@projai/contracts";
import type { Device, HubSettings, PushSubscriptionInfo, Host, Platform, Project, ProjectGroup, Repo, Session, SessionEvent, StoredEvent } from "@projai/contracts";

export const LOCAL_HOST_ID = "local";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS hosts (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('local','ssh')),
  ssh_target  TEXT,
  platform    TEXT,
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_groups (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  collapsed   INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS repos (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  host_id     TEXT NOT NULL REFERENCES hosts(id),
  name        TEXT NOT NULL,
  path        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  UNIQUE (project_id, host_id, path)
);
CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  project_id  TEXT REFERENCES projects(id) ON DELETE CASCADE,
  repo_id     TEXT REFERENCES repos(id) ON DELETE CASCADE,
  agent       TEXT NOT NULL,
  title       TEXT NOT NULL,
  status      TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  created_at    TEXT NOT NULL,
  last_seen_at  TEXT
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint    TEXT PRIMARY KEY,
  device_id   TEXT REFERENCES devices(id) ON DELETE CASCADE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tracker_accounts (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  name        TEXT NOT NULL,
  base_url    TEXT NOT NULL,
  login       TEXT,
  secret      TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_trackers (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  account_id   TEXT NOT NULL REFERENCES tracker_accounts(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,
  ref          TEXT NOT NULL,
  name         TEXT NOT NULL,
  parent_name  TEXT,
  identifier   TEXT NOT NULL,
  url          TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  UNIQUE (project_id, account_id, kind, ref)
);
CREATE TABLE IF NOT EXISTS work_items (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  description  TEXT,
  kind         TEXT NOT NULL,
  open         INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS work_item_links (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_key        TEXT NOT NULL,
  item_ref        TEXT NOT NULL,
  item_title      TEXT NOT NULL,
  item_status     TEXT NOT NULL,
  item_open       INTEGER NOT NULL,
  item_url        TEXT,
  session_id      TEXT REFERENCES sessions(id) ON DELETE CASCADE,
  repo_id         TEXT REFERENCES repos(id) ON DELETE CASCADE,
  main            INTEGER NOT NULL DEFAULT 0,
  note            TEXT,
  branch_at_link  TEXT,
  created_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS time_logs (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_key    TEXT NOT NULL,
  session_id  TEXT,
  hours       REAL NOT NULL,
  spent_on    TEXT NOT NULL,
  logged_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS session_events (
  session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,
  ts          TEXT NOT NULL,
  data        TEXT NOT NULL,
  PRIMARY KEY (session_id, seq)
);
`;

/** Columns added after a table first shipped: [table, column, definition]. */
const ADDED_COLUMNS: [string, string, string][] = [
  ["sessions", "acp_session_id", "TEXT"],
  ["sessions", "agent_info", "TEXT"],
  ["sessions", "can_resume", "INTEGER NOT NULL DEFAULT 0"],
  ["sessions", "error", "TEXT"],
  ["sessions", "controls", "TEXT"],
  ["sessions", "usage", "TEXT"],
  ["sessions", "queue", "TEXT NOT NULL DEFAULT '[]'"],
  ["sessions", "queue_paused", "INTEGER NOT NULL DEFAULT 0"],
  ["sessions", "accepts_images", "INTEGER NOT NULL DEFAULT 0"],
  ["sessions", "renamed", "INTEGER NOT NULL DEFAULT 0"],
  ["sessions", "pinned_at", "TEXT"],
  ["sessions", "completed_at", "TEXT"],
  ["repos", "remote_url", "TEXT"],
  ["repos", "kind", "TEXT NOT NULL DEFAULT 'git'"],
  ["projects", "name_tracker_id", "TEXT"],
  ["project_trackers", "workflow", "TEXT"],
  ["tracker_accounts", "auth", "TEXT NOT NULL DEFAULT 'token'"],
  ["sessions", "locations", "TEXT NOT NULL DEFAULT '[]'"],
  ["repos", "archived", "INTEGER NOT NULL DEFAULT 0"],
  ["projects", "group_id", "TEXT"],
  ["projects", "collapsed", "INTEGER NOT NULL DEFAULT 0"],
  ["sessions", "base_commit", "TEXT"],
  ["repos", "worktree_of", "TEXT"],
  ["repos", "identity", "TEXT"],
  ["sessions", "suggestion", "TEXT"],
  ["sessions", "agent_cwd", "TEXT"],
];

type Row = Record<string, unknown>;
const s = (v: unknown) => (v == null ? null : String(v));

const toHost = (r: Row): Host => ({
  id: String(r.id),
  name: String(r.name),
  kind: r.kind as Host["kind"],
  sshTarget: s(r.ssh_target),
  platform: s(r.platform) as Platform | null,
  createdAt: String(r.created_at),
});
const toProject = (r: Row): Project => ({
  id: String(r.id),
  name: String(r.name),
  nameTrackerId: s(r.name_tracker_id),
  groupId: s(r.group_id),
  collapsed: Number(r.collapsed) === 1,
  createdAt: String(r.created_at),
});
const toRepo = (r: Row): Repo => ({
  id: String(r.id),
  projectId: String(r.project_id),
  hostId: String(r.host_id),
  kind: LocationKind.safeParse(r.kind).data ?? "folder",
  name: String(r.name),
  path: String(r.path),
  remoteUrl: s(r.remote_url),
  identity: s(r.identity),
  archived: Number(r.archived) === 1,
  worktreeOf: s(r.worktree_of),
  createdAt: String(r.created_at),
});
const toSession = (r: Row): Session => ({
  id: String(r.id),
  projectId: s(r.project_id),
  repoId: s(r.repo_id),
  baseRevision: s(r.base_commit),
  agent: r.agent as Session["agent"],
  title: String(r.title),
  status: r.status as Session["status"],
  agentSessionId: s(r.acp_session_id),
  agentCwd: s(r.agent_cwd),
  error: s(r.error),
  renamed: Number(r.renamed) === 1,
  pinnedAt: s(r.pinned_at),
  completedAt: s(r.completed_at),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
});

export type SessionPatch = Partial<
  Pick<Session, "title" | "baseRevision" | "status" | "agentSessionId" | "agentCwd" | "error" | "renamed" | "pinnedAt" | "completedAt">
>;

const SESSION_COLUMNS: Record<keyof SessionPatch, string> = {
  title: "title",
  baseRevision: "base_commit",
  status: "status",
  agentSessionId: "acp_session_id",
  agentCwd: "agent_cwd",
  error: "error",
  renamed: "renamed",
  pinnedAt: "pinned_at",
  completedAt: "completed_at",
};

export class Store {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    // The database holds tracker credentials: readable by you only (best effort; no-op on Windows).
    if (dbPath !== ":memory:") {
      try {
        fs.chmodSync(dbPath, 0o600);
      } catch {
        /* ignore */
      }
    }
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    const upgraded = this.migrate();
    // Sessions run in the agents' own apps and outlive the hub; their hooks catch projAI up when it is back. Only an
    // open request the app never answered is dropped. Upgrading from projAI's own agent processes: those are gone.
    this.db
      .prepare(`UPDATE sessions SET status = 'stopped' WHERE status IN (${upgraded ? "'starting','idle','running','awaiting-approval'" : "'starting'"})`)
      .run();
    this.db
      .prepare("INSERT OR IGNORE INTO hosts (id, name, kind, ssh_target, platform, created_at) VALUES (?, ?, 'local', NULL, ?, ?)")
      .run(LOCAL_HOST_ID, "This computer", process.platform, new Date().toISOString());
  }

  close() {
    this.db.close();
  }

  /** Adds missing columns; true when this database predates sessions in the agents' own apps (no agent_cwd yet). */
  private migrate(): boolean {
    let upgraded = false;
    for (const [table, column, def] of ADDED_COLUMNS) {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === column)) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
        if (column === "agent_cwd") upgraded = true;
      }
    }
    this.allowChats();
    return upgraded;
  }

  /**
   * Chats have no project or location: sessions made before them have NOT NULL on both columns, which SQLite can't
   * drop in place, so the table is rebuilt from its own definition without it (SQLite's documented way).
   */
  private allowChats() {
    const cols = this.db.prepare("PRAGMA table_info(sessions)").all() as { name: string; notnull: number }[];
    if (!cols.some((c) => (c.name === "project_id" || c.name === "repo_id") && Number(c.notnull) === 1)) return;
    const { sql } = this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get() as { sql: string };
    const next = sql
      .replace(/^CREATE TABLE\s+"?sessions"?/i, "CREATE TABLE sessions_rebuilt")
      .replace(/\b(project_id|repo_id)(\s+TEXT)\s+NOT NULL/gi, "$1$2");
    this.db.exec("PRAGMA foreign_keys = OFF");
    try {
      this.db.exec("BEGIN");
      try {
        this.db.exec(next);
        this.db.exec("INSERT INTO sessions_rebuilt SELECT * FROM sessions; DROP TABLE sessions; ALTER TABLE sessions_rebuilt RENAME TO sessions;");
        this.db.exec("COMMIT");
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
    } finally {
      this.db.exec("PRAGMA foreign_keys = ON");
    }
  }

  // hosts
  listHosts(): Host[] {
    return (this.db.prepare("SELECT * FROM hosts ORDER BY kind = 'local' DESC, name").all() as Row[]).map(toHost);
  }
  getHost(id: string): Host | undefined {
    const r = this.db.prepare("SELECT * FROM hosts WHERE id = ?").get(id) as Row | undefined;
    return r ? toHost(r) : undefined;
  }
  addHost(input: { name: string; kind: "local" | "ssh"; sshTarget: string | null }): Host {
    if (input.kind === "local") throw new Error("There is already a local host");
    if (!input.sshTarget) throw new Error("An ssh host needs an ssh target, such as user@server or an alias from ~/.ssh/config");
    const host: Host = {
      id: randomUUID(),
      name: input.name,
      kind: "ssh",
      sshTarget: input.sshTarget,
      platform: null,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare("INSERT INTO hosts (id, name, kind, ssh_target, platform, created_at) VALUES (?, ?, ?, ?, NULL, ?)")
      .run(host.id, host.name, host.kind, host.sshTarget, host.createdAt);
    return host;
  }
  setHostPlatform(id: string, platform: Platform) {
    this.db.prepare("UPDATE hosts SET platform = ? WHERE id = ?").run(platform, id);
  }
  removeHost(id: string) {
    if (id === LOCAL_HOST_ID) throw new Error("The local host cannot be removed");
    const used = this.db.prepare("SELECT COUNT(*) AS n FROM repos WHERE host_id = ?").get(id) as { n: number };
    if (used.n > 0) throw new Error(`This host still has ${used.n} repo(s) in projects; remove them first`);
    this.db.prepare("DELETE FROM hosts WHERE id = ?").run(id);
  }

  // projects
  listProjects(): Project[] {
    return (this.db.prepare("SELECT * FROM projects ORDER BY created_at").all() as Row[]).map(toProject);
  }
  createProject(name: string): Project {
    const p: Project = { id: randomUUID(), name, nameTrackerId: null, groupId: null, collapsed: false, createdAt: new Date().toISOString() };
    this.db.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)").run(p.id, p.name, p.createdAt);
    return p;
  }
  renameProject(id: string, name: string): Project {
    const res = this.db.prepare("UPDATE projects SET name = ? WHERE id = ?").run(name, id);
    if (res.changes === 0) throw new Error("No such project");
    return toProject(this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Row);
  }
  /** Tracker projects follow the name of the tracker they were named after (null: a custom project). */
  setProjectNameTracker(id: string, trackerId: string | null, name?: string) {
    if (name !== undefined) this.db.prepare("UPDATE projects SET name = ?, name_tracker_id = ? WHERE id = ?").run(name, trackerId, id);
    else this.db.prepare("UPDATE projects SET name_tracker_id = ? WHERE id = ?").run(trackerId, id);
  }
  setProjectGroup(id: string, groupId: string | null) {
    if (groupId && !this.db.prepare("SELECT 1 FROM project_groups WHERE id = ?").get(groupId)) throw new Error("No such group");
    if (Number(this.db.prepare("UPDATE projects SET group_id = ? WHERE id = ?").run(groupId, id).changes) === 0) throw new Error("No such project");
  }
  setProjectCollapsed(id: string, collapsed: boolean) {
    this.db.prepare("UPDATE projects SET collapsed = ? WHERE id = ?").run(collapsed ? 1 : 0, id);
  }

  // sidebar groups of projects
  listProjectGroups(): ProjectGroup[] {
    return (this.db.prepare("SELECT * FROM project_groups ORDER BY name COLLATE NOCASE, created_at").all() as Row[]).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      collapsed: Number(r.collapsed) === 1,
      createdAt: String(r.created_at),
    }));
  }
  createProjectGroup(name: string): ProjectGroup {
    const g: ProjectGroup = { id: randomUUID(), name, collapsed: false, createdAt: new Date().toISOString() };
    this.db.prepare("INSERT INTO project_groups (id, name, collapsed, created_at) VALUES (?, ?, 0, ?)").run(g.id, g.name, g.createdAt);
    return g;
  }
  renameProjectGroup(id: string, name: string) {
    if (Number(this.db.prepare("UPDATE project_groups SET name = ? WHERE id = ?").run(name, id).changes) === 0) throw new Error("No such group");
  }
  setProjectGroupCollapsed(id: string, collapsed: boolean) {
    this.db.prepare("UPDATE project_groups SET collapsed = ? WHERE id = ?").run(collapsed ? 1 : 0, id);
  }
  /** Its projects stay, without a group. */
  removeProjectGroup(id: string) {
    this.db.prepare("UPDATE projects SET group_id = NULL WHERE group_id = ?").run(id);
    this.db.prepare("DELETE FROM project_groups WHERE id = ?").run(id);
  }

  getProject(id: string): Project | undefined {
    const r = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Row | undefined;
    return r ? toProject(r) : undefined;
  }
  /** The underlying database, for stores of other features (trackers) that keep their own tables here. */
  get database(): DatabaseSync {
    return this.db;
  }
  removeProject(id: string) {
    this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  }

  // repos
  listRepos(): Repo[] {
    return (this.db.prepare("SELECT * FROM repos ORDER BY name").all() as Row[]).map(toRepo);
  }
  getRepo(id: string): Repo | undefined {
    const r = this.db.prepare("SELECT * FROM repos WHERE id = ?").get(id) as Row | undefined;
    return r ? toRepo(r) : undefined;
  }
  addRepo(input: { projectId: string; hostId: string; path: string; name: string; kind: Repo["kind"]; remoteUrl?: string | null; identity?: string | null; worktreeOf?: string | null }): Repo {
    const repo: Repo = {
      id: randomUUID(),
      ...input,
      remoteUrl: input.remoteUrl ?? null,
      identity: input.identity ?? null,
      archived: false,
      worktreeOf: input.worktreeOf ?? null,
      createdAt: new Date().toISOString(),
    };
    try {
      this.db
        .prepare("INSERT INTO repos (id, project_id, host_id, kind, name, path, remote_url, identity, worktree_of, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(repo.id, repo.projectId, repo.hostId, repo.kind, repo.name, repo.path, repo.remoteUrl, repo.identity, repo.worktreeOf, repo.createdAt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("UNIQUE")) throw new Error("That folder is already in this project");
      if (msg.includes("FOREIGN KEY")) throw new Error("Unknown project or host");
      throw err;
    }
    return repo;
  }

  /** An instance no longer in use (a removed worktree): kept for its sessions, no longer listed or polled. */
  archiveRepo(id: string, newPath: string) {
    this.db.prepare("UPDATE repos SET archived = 1, path = ? WHERE id = ?").run(newPath, id);
  }

  /** Records an instance's remote and identity when they change (the identity decides which repository it belongs to). */
  setRepoOrigin(id: string, remoteUrl: string | null, identity: string | null): boolean {
    const r = this.db
      .prepare("UPDATE repos SET remote_url = ?, identity = ? WHERE id = ? AND (remote_url IS NOT ? OR identity IS NOT ?)")
      .run(remoteUrl, identity, id, remoteUrl, identity);
    return Number(r.changes) > 0;
  }

  removeRepo(id: string) {
    this.db.prepare("DELETE FROM repos WHERE id = ?").run(id);
  }

  // sessions
  listSessions(): Session[] {
    return (this.db.prepare("SELECT * FROM sessions ORDER BY created_at DESC").all() as Row[]).map(toSession);
  }
  getSession(id: string): Session | undefined {
    const r = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Row | undefined;
    return r ? toSession(r) : undefined;
  }
  /** A session in a location, or (both null, with its folder as `agentCwd`) a chat. */
  createSession(
    input: { projectId: string; repoId: string; agent: Session["agent"]; title: string } | { projectId: null; repoId: null; agentCwd: string; agent: Session["agent"]; title: string; id?: string },
  ): Session {
    const now = new Date().toISOString();
    const id = ("id" in input && input.id) || randomUUID();
    this.db
      .prepare(
        "INSERT INTO sessions (id, project_id, repo_id, agent, title, status, agent_cwd, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'stopped', ?, ?, ?)",
      )
      .run(id, input.projectId, input.repoId, input.agent, input.title, "agentCwd" in input ? input.agentCwd : null, now, now);
    return this.getSession(id)!;
  }
  updateSession(id: string, patch: SessionPatch): Session | undefined {
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    for (const [k, v] of Object.entries(patch) as [keyof SessionPatch, unknown][]) {
      if (v === undefined) continue;
      sets.push(`${SESSION_COLUMNS[k]} = ?`);
      values.push(typeof v === "boolean" ? (v ? 1 : 0) : v !== null && typeof v === "object" ? JSON.stringify(v) : (v as string | null));
    }
    if (sets.length) {
      sets.push("updated_at = ?");
      values.push(new Date().toISOString(), id);
      this.db.prepare(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    }
    return this.getSession(id);
  }
  removeSession(id: string) {
    this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  }

  // session transcript
  listEvents(sessionId: string): StoredEvent[] {
    const rows = this.db.prepare("SELECT seq, ts, data FROM session_events WHERE session_id = ? ORDER BY seq").all(sessionId) as Row[];
    return rows.map((r) => ({ seq: Number(r.seq), ts: String(r.ts), event: JSON.parse(String(r.data)) as SessionEvent }));
  }
  lastEvent(sessionId: string): StoredEvent | undefined {
    const r = this.db
      .prepare("SELECT seq, ts, data FROM session_events WHERE session_id = ? ORDER BY seq DESC LIMIT 1")
      .get(sessionId) as Row | undefined;
    return r ? { seq: Number(r.seq), ts: String(r.ts), event: JSON.parse(String(r.data)) as SessionEvent } : undefined;
  }
  appendEvent(sessionId: string, event: SessionEvent, at?: string): StoredEvent {
    const ts = at ?? new Date().toISOString();
    const { n } = this.db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM session_events WHERE session_id = ?").get(sessionId) as {
      n: number;
    };
    this.db.prepare("INSERT INTO session_events (session_id, seq, ts, data) VALUES (?, ?, ?, ?)").run(sessionId, n, ts, JSON.stringify(event));
    return { seq: Number(n), ts, event };
  }
  replaceEvent(sessionId: string, stored: StoredEvent) {
    this.db
      .prepare("UPDATE session_events SET ts = ?, data = ? WHERE session_id = ? AND seq = ?")
      .run(stored.ts, JSON.stringify(stored.event), sessionId, stored.seq);
  }

  /** Hub settings, with defaults for anything not saved yet (or saved by an older version). */
  getHubSettings(): HubSettings {
    const raw = this.getSetting("hub.settings");
    try {
      return settingsWithDefaults(raw ? JSON.parse(raw) : {});
    } catch {
      return DEFAULT_SETTINGS;
    }
  }
  saveHubSettings(settings: HubSettings) {
    this.setSetting("hub.settings", JSON.stringify(settings));
  }

  // settings
  getSetting(key: string): string | null {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as Row | undefined;
    return r ? String(r.value) : null;
  }
  setSetting(key: string, value: string) {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  // paired devices (only a hash of each device token is stored)
  listDevices(): Device[] {
    return (this.db.prepare("SELECT * FROM devices ORDER BY created_at").all() as Row[]).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      createdAt: String(r.created_at),
      lastSeenAt: s(r.last_seen_at),
    }));
  }
  addDevice(name: string, tokenHash: string): Device {
    const d: Device = { id: randomUUID(), name, createdAt: new Date().toISOString(), lastSeenAt: null };
    this.db.prepare("INSERT INTO devices (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)").run(d.id, d.name, tokenHash, d.createdAt);
    return d;
  }
  deviceByTokenHash(tokenHash: string): Device | undefined {
    const r = this.db.prepare("SELECT * FROM devices WHERE token_hash = ?").get(tokenHash) as Row | undefined;
    return r ? { id: String(r.id), name: String(r.name), createdAt: String(r.created_at), lastSeenAt: s(r.last_seen_at) } : undefined;
  }
  touchDevice(id: string) {
    this.db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  }
  removeDevice(id: string) {
    this.db.prepare("DELETE FROM devices WHERE id = ?").run(id);
  }

  // push subscriptions (removed with their device)
  listPushSubscriptions(): PushSubscriptionInfo[] {
    return (this.db.prepare("SELECT * FROM push_subscriptions").all() as Row[]).map((r) => ({
      endpoint: String(r.endpoint),
      keys: { p256dh: String(r.p256dh), auth: String(r.auth) },
    }));
  }
  getPushSubscription(endpoint: string): PushSubscriptionInfo | undefined {
    return this.listPushSubscriptions().find((s) => s.endpoint === endpoint);
  }
  savePushSubscription(sub: PushSubscriptionInfo, deviceId: string | null) {
    this.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, device_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET device_id = excluded.device_id, p256dh = excluded.p256dh, auth = excluded.auth`,
      )
      .run(sub.endpoint, deviceId, sub.keys.p256dh, sub.keys.auth, new Date().toISOString());
  }
  removePushSubscription(endpoint: string) {
    this.db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint);
  }
}
