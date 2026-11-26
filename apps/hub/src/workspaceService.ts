import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  cloneFolderName,
  slugify,
  transcriptMarkdown,
  validBranchName,
  type Session,
  type WorkItem,
  type Workspace,
} from "@projai/contracts";
import type { HostManager } from "./hostManager.ts";
import type { SessionManager } from "./sessions.ts";
import type { Store } from "./store.ts";

/**
 * Work-item workspaces: a directory per work item on a computer, with the project's repositories cloned into it on
 * the item's branch (hostd does the work there), and archiving it with the session logs when the item is done.
 */

type Row = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? null : String(v));

const SCHEMA = `
CREATE TABLE IF NOT EXISTS workspaces (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  host_id       TEXT NOT NULL,
  path          TEXT NOT NULL,
  item_key      TEXT NOT NULL,
  item_ref      TEXT NOT NULL,
  item_title    TEXT NOT NULL,
  item_url      TEXT,
  branch        TEXT NOT NULL,
  repo_ids      TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'active',
  archived_path TEXT,
  archived_at   TEXT,
  created_at    TEXT NOT NULL
);`;

const WORKING = new Set<Session["status"]>(["running", "awaiting-approval", "starting"]);

export interface WorkspaceDeps {
  sessions: SessionManager;
  /** Associate a new instance with the work item. */
  associate: (item: WorkItem, repoId: string) => void;
  /** Sessions associated with a work item (by its key). */
  itemSessions: (itemKey: string) => string[];
  /** New instances: check their status and scan them. */
  reposAdded: (repoIds: string[]) => void;
  /** Instances archived: stop tracking their status. */
  reposArchived: (repoIds: string[]) => void;
}

export class WorkspaceService {
  private db: DatabaseSync;

  constructor(
    private store: Store,
    private hosts: HostManager,
    private changed: () => void,
    private log: (m: string) => void,
    private deps: WorkspaceDeps,
  ) {
    this.db = store.database;
    this.db.exec(SCHEMA);
  }

  list(): Workspace[] {
    const known = new Set(this.store.listRepos().map((r) => r.id));
    return (this.db.prepare("SELECT * FROM workspaces ORDER BY created_at DESC").all() as Row[]).map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      hostId: String(r.host_id),
      path: String(r.path),
      itemKey: String(r.item_key),
      itemRef: String(r.item_ref),
      itemTitle: String(r.item_title),
      itemUrl: s(r.item_url),
      branch: String(r.branch),
      repoIds: (JSON.parse(String(r.repo_ids)) as string[]).filter((id) => known.has(id)),
      status: r.status === "archived" ? "archived" : "active",
      archivedPath: s(r.archived_path),
      archivedAt: s(r.archived_at),
      createdAt: String(r.created_at),
    }));
  }

  private get(id: string): Workspace {
    const w = this.list().find((x) => x.id === id);
    if (!w) throw new Error("That workspace is no longer there");
    return w;
  }

  async create(p: { projectId: string; item: WorkItem; hostId: string; path: string; branch: string; remotes: string[] }) {
    const project = this.store.getProject(p.projectId);
    if (!project) throw new Error("No such project");
    const host = this.store.getHost(p.hostId);
    if (!host) throw new Error("No such computer");
    const branch = p.branch.trim();
    if (!validBranchName(branch)) throw new Error(`"${branch}" isn't a valid branch name`);
    const remotes = [...new Set(p.remotes.map((r) => r.trim()).filter(Boolean))];
    if (!remotes.length) throw new Error("Pick at least one repository to check out");
    const names = remotes.map(cloneFolderName);
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) throw new Error(`Two of those repositories would both be cloned into "${dup}"; pick one`);
    if (this.list().some((w) => w.status === "active" && w.itemKey === p.item.key && w.hostId === p.hostId)) {
      throw new Error(`${p.item.ref === "local" ? "This work item" : p.item.ref} already has a workspace on this computer`);
    }

    const peer = await this.hosts.peer(p.hostId);
    const r = await peer.call("workspace.create", { dir: p.path.trim(), branch, remotes }, { timeoutMs: remotes.length * 16 * 60_000 });
    const failed = r.clones.filter((c) => !c.path).map((c) => ({ remote: c.remote, error: c.error ?? "failed" }));
    const done = r.clones.filter((c): c is typeof c & { path: string } => c.path !== null);
    if (!done.length) throw new Error(`Nothing could be cloned into ${r.dir}: ${failed.map((f) => `${f.remote}: ${f.error}`).join("; ")}`);

    const repoIds = done.map(
      (c) => this.store.addRepo({ projectId: p.projectId, hostId: p.hostId, path: c.path, name: cloneFolderName(c.remote), remoteUrl: c.remote, kind: "git" }).id,
    );
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO workspaces (id, project_id, host_id, path, item_key, item_ref, item_title, item_url, branch, repo_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, p.projectId, p.hostId, r.dir, p.item.key, p.item.ref, p.item.title, p.item.url, branch, JSON.stringify(repoIds), new Date().toISOString());
    for (const repoId of repoIds) this.deps.associate(p.item, repoId);
    this.changed();
    this.deps.reposAdded(repoIds);
    this.log(`[workspace] ${r.dir} on ${host.name}: ${done.length} cloned on ${branch}${failed.length ? `, ${failed.length} failed` : ""}`);
    return { workspace: this.get(id), failed };
  }

  /**
   * The work item is done: complete the workspace's sessions, move the folder into the archive with every related
   * session's log, and stop listing its instances.
   */
  async archive(id: string): Promise<Workspace> {
    const ws = this.get(id);
    if (ws.status === "archived") return ws;
    const project = this.store.getProject(ws.projectId);
    const inWs = (sess: Session) => ws.repoIds.includes(sess.repoId) || sess.locations.some((l) => ws.repoIds.includes(l));
    const itemSessionIds = new Set(this.deps.itemSessions(ws.itemKey));
    const related = this.store.listSessions().filter((x) => x.projectId === ws.projectId && (inWs(x) || itemSessionIds.has(x.id)));
    const busy = related.find((x) => inWs(x) && WORKING.has(x.status));
    if (busy) throw new Error(`"${busy.title}" is still working. Wait for it to finish (or stop it), then archive.`);
    // Its agents work in this folder: end them before it moves.
    for (const x of related) if (inWs(x) && !x.completedAt) await this.deps.sessions.setCompleted(x.id, true);

    const files: { rel: string; content: string }[] = [];
    const repoName = (repoId: string) => this.store.getRepo(repoId)?.name ?? "removed location";
    const ordered = [...related].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    ordered.forEach((x, i) => {
      const events = this.deps.sessions.transcript(x.id);
      const base = `projai-sessions/${String(i + 1).padStart(2, "0")}-${slugify(x.title, 50) || "session"}`;
      const where = [x.repoId, ...x.locations].map(repoName).join(" + ");
      files.push({ rel: `${base}.md`, content: transcriptMarkdown(x, events, where) });
      files.push({ rel: `${base}.jsonl`, content: events.map((e) => JSON.stringify(e)).join("\n") + (events.length ? "\n" : "") });
    });
    const archivedAt = new Date().toISOString();
    files.push({
      rel: "WORK-ITEM.md",
      content: [
        `# ${ws.itemRef === "local" ? "" : `${ws.itemRef} `}${ws.itemTitle}`,
        "",
        ...(ws.itemUrl ? [`- Link: ${ws.itemUrl}`] : []),
        `- Project: ${project?.name ?? ws.projectId}`,
        `- Branch: ${ws.branch}`,
        `- Workspace: ${ws.path} (created ${ws.createdAt})`,
        `- Archived: ${archivedAt}`,
        "",
        "## Sessions",
        "",
        ...(ordered.length ? ordered.map((x, i) => `${i + 1}. ${x.title} (${x.agent}, ${x.createdAt})`) : ["None."]),
        "",
      ].join("\n"),
    });

    const root = this.store.getHubSettings().workspaceRoot.replace(/[\\/]+$/, "");
    const sep = ws.path.includes("\\") && !ws.path.includes("/") ? "\\" : "/";
    const archiveDir = [root, "archive", slugify(project?.name ?? "project", 40) || "project"].join(sep);
    const peer = await this.hosts.peer(ws.hostId);
    const { path: archivedPath } = await peer.call("workspace.archive", { dir: ws.path, archiveDir, files }, { timeoutMs: 10 * 60_000 });

    for (const repoId of ws.repoIds) {
      const repo = this.store.getRepo(repoId);
      if (repo?.path.startsWith(ws.path)) this.store.archiveRepo(repoId, archivedPath + repo.path.slice(ws.path.length));
    }
    this.db.prepare("UPDATE workspaces SET status = 'archived', archived_path = ?, archived_at = ? WHERE id = ?").run(archivedPath, archivedAt, id);
    this.deps.reposArchived(ws.repoIds);
    this.changed();
    this.log(`[workspace] archived ${ws.path} to ${archivedPath} with ${ordered.length} session log(s)`);
    return this.get(id);
  }
}
