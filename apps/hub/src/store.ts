import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Host, Platform, Project, Repo, Session } from "@projai/contracts";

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
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repo_id     TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  agent       TEXT NOT NULL,
  title       TEXT NOT NULL,
  status      TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
`;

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
const toProject = (r: Row): Project => ({ id: String(r.id), name: String(r.name), createdAt: String(r.created_at) });
const toRepo = (r: Row): Repo => ({
  id: String(r.id),
  projectId: String(r.project_id),
  hostId: String(r.host_id),
  name: String(r.name),
  path: String(r.path),
  createdAt: String(r.created_at),
});
const toSession = (r: Row): Session => ({
  id: String(r.id),
  projectId: String(r.project_id),
  repoId: String(r.repo_id),
  agent: r.agent as Session["agent"],
  title: String(r.title),
  status: r.status as Session["status"],
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
});

export class Store {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    this.db
      .prepare("INSERT OR IGNORE INTO hosts (id, name, kind, ssh_target, platform, created_at) VALUES (?, ?, 'local', NULL, ?, ?)")
      .run(LOCAL_HOST_ID, "This computer", process.platform, new Date().toISOString());
  }

  close() {
    this.db.close();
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
    const p: Project = { id: randomUUID(), name, createdAt: new Date().toISOString() };
    this.db.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)").run(p.id, p.name, p.createdAt);
    return p;
  }
  renameProject(id: string, name: string): Project {
    const res = this.db.prepare("UPDATE projects SET name = ? WHERE id = ?").run(name, id);
    if (res.changes === 0) throw new Error("No such project");
    return toProject(this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Row);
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
  addRepo(input: { projectId: string; hostId: string; path: string; name: string }): Repo {
    const repo: Repo = { id: randomUUID(), ...input, createdAt: new Date().toISOString() };
    try {
      this.db
        .prepare("INSERT INTO repos (id, project_id, host_id, name, path, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(repo.id, repo.projectId, repo.hostId, repo.name, repo.path, repo.createdAt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("UNIQUE")) throw new Error("That repo is already in this project");
      if (msg.includes("FOREIGN KEY")) throw new Error("Unknown project or host");
      throw err;
    }
    return repo;
  }
  removeRepo(id: string) {
    this.db.prepare("DELETE FROM repos WHERE id = ?").run(id);
  }

  // sessions (read-only until agents are wired up)
  listSessions(): Session[] {
    return (this.db.prepare("SELECT * FROM sessions ORDER BY updated_at DESC").all() as Row[]).map(toSession);
  }
}
