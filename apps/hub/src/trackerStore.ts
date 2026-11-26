import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { LocalItemKind, ProjectTracker, TrackerAccount, TrackerSource, TrackerWorkflow, WorkItem, WorkItemLink } from "@projai/contracts";

type Row = Record<string, unknown>;
const s = (v: unknown) => (v == null ? null : String(v));

const toAccount = (r: Row): TrackerAccount => ({
  id: String(r.id),
  kind: r.kind as TrackerAccount["kind"],
  name: String(r.name),
  baseUrl: String(r.base_url),
  login: s(r.login),
  auth: r.auth === "gh-cli" ? "gh-cli" : "token",
  createdAt: String(r.created_at),
});
const toTracker = (r: Row): ProjectTracker => ({
  id: String(r.id),
  projectId: String(r.project_id),
  accountId: String(r.account_id),
  kind: r.kind as ProjectTracker["kind"],
  ref: String(r.ref),
  name: String(r.name),
  parentName: s(r.parent_name),
  identifier: String(r.identifier),
  url: String(r.url),
  workflow: r.workflow ? (JSON.parse(String(r.workflow)) as TrackerWorkflow) : null,
  createdAt: String(r.created_at),
});
const LOCAL_KIND_LABEL: Record<string, string> = { bug: "Bug", feature: "Feature", task: "Task" };
export const localKey = (id: string) => `local:${id}`;
const toLocalItem = (r: Row): WorkItem => ({
  key: localKey(String(r.id)),
  projectId: String(r.project_id),
  trackerId: null,
  ref: "local",
  title: String(r.title),
  kind: LOCAL_KIND_LABEL[String(r.kind)] ?? String(r.kind),
  status: Number(r.open) === 1 ? "Open" : "Closed",
  open: Number(r.open) === 1,
  labels: [],
  assignee: null,
  url: null,
  repository: null,
  description: s(r.description),
  updatedAt: String(r.updated_at),
});
const toLink = (r: Row): WorkItemLink => ({
  id: String(r.id),
  projectId: String(r.project_id),
  itemKey: String(r.item_key),
  itemRef: String(r.item_ref),
  itemTitle: String(r.item_title),
  itemStatus: String(r.item_status),
  itemOpen: Number(r.item_open) === 1,
  itemUrl: s(r.item_url),
  sessionId: s(r.session_id),
  repoId: s(r.repo_id),
  main: Number(r.main) === 1,
  note: s(r.note),
  branchAtLink: s(r.branch_at_link),
  createdAt: String(r.created_at),
});

/** Persistence for trackers, the projects' own work items, and work item associations (tables in hub.db). */
export class TrackerStore {
  constructor(private db: DatabaseSync) {}

  // accounts (the secret is only ever read by the hub's tracker clients)
  listAccounts(): TrackerAccount[] {
    return (this.db.prepare("SELECT * FROM tracker_accounts ORDER BY created_at").all() as Row[]).map(toAccount);
  }
  getAccount(id: string): (TrackerAccount & { secret: string }) | undefined {
    const r = this.db.prepare("SELECT * FROM tracker_accounts WHERE id = ?").get(id) as Row | undefined;
    return r ? { ...toAccount(r), secret: String(r.secret) } : undefined;
  }
  addAccount(a: Omit<TrackerAccount, "id" | "createdAt"> & { secret: string }): TrackerAccount {
    const account: TrackerAccount = { id: randomUUID(), kind: a.kind, name: a.name, baseUrl: a.baseUrl, login: a.login, auth: a.auth, createdAt: new Date().toISOString() };
    this.db
      .prepare("INSERT INTO tracker_accounts (id, kind, name, base_url, login, secret, auth, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(account.id, account.kind, account.name, account.baseUrl, account.login, a.secret, account.auth, account.createdAt);
    return account;
  }
  removeAccount(id: string) {
    this.db.prepare("DELETE FROM tracker_accounts WHERE id = ?").run(id);
  }

  // trackers attached to projects
  listTrackers(): ProjectTracker[] {
    return (this.db.prepare("SELECT * FROM project_trackers ORDER BY created_at").all() as Row[]).map(toTracker);
  }
  getTracker(id: string): ProjectTracker | undefined {
    const r = this.db.prepare("SELECT * FROM project_trackers WHERE id = ?").get(id) as Row | undefined;
    return r ? toTracker(r) : undefined;
  }
  addTracker(projectId: string, accountId: string, src: TrackerSource): ProjectTracker {
    const t: ProjectTracker = { ...src, id: randomUUID(), projectId, accountId, workflow: null, createdAt: new Date().toISOString() };
    try {
      this.db
        .prepare(
          "INSERT INTO project_trackers (id, project_id, account_id, kind, ref, name, parent_name, identifier, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(t.id, projectId, accountId, t.kind, t.ref, t.name, t.parentName, t.identifier, t.url, t.createdAt);
    } catch (err) {
      if (String(err).includes("UNIQUE")) throw new Error("That tracker is already attached to this project");
      throw err;
    }
    return t;
  }
  /** The tracker's current name and identifiers, as last seen on the tracker. */
  updateTracker(id: string, patch: Pick<ProjectTracker, "name" | "parentName" | "identifier" | "url" | "ref">) {
    this.db
      .prepare("UPDATE project_trackers SET name = ?, parent_name = ?, identifier = ?, url = ?, ref = ? WHERE id = ?")
      .run(patch.name, patch.parentName, patch.identifier, patch.url, patch.ref, id);
  }
  setWorkflow(id: string, workflow: TrackerWorkflow) {
    this.db.prepare("UPDATE project_trackers SET workflow = ? WHERE id = ?").run(JSON.stringify(workflow), id);
  }
  removeTracker(id: string) {
    this.db.prepare("DELETE FROM project_trackers WHERE id = ?").run(id);
  }

  // the projects' own work items
  listLocalItems(): WorkItem[] {
    return (this.db.prepare("SELECT * FROM work_items ORDER BY created_at DESC").all() as Row[]).map(toLocalItem);
  }
  getLocalItem(key: string): WorkItem | undefined {
    if (!key.startsWith("local:")) return undefined;
    const r = this.db.prepare("SELECT * FROM work_items WHERE id = ?").get(key.slice(6)) as Row | undefined;
    return r ? toLocalItem(r) : undefined;
  }
  createLocalItem(projectId: string, title: string, description: string | null, kind: LocalItemKind): WorkItem {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO work_items (id, project_id, title, description, kind, open, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)")
      .run(id, projectId, title, description, kind, now, now);
    return this.getLocalItem(localKey(id))!;
  }
  updateLocalItem(key: string, patch: { title?: string; description?: string | null; kind?: LocalItemKind; open?: boolean }): WorkItem {
    const item = this.getLocalItem(key);
    if (!item) throw new Error("No such work item (only the project's own work items can be changed here)");
    const sets: string[] = [];
    const vals: (string | number | null)[] = [];
    if (patch.title !== undefined) (sets.push("title = ?"), vals.push(patch.title));
    if (patch.description !== undefined) (sets.push("description = ?"), vals.push(patch.description));
    if (patch.kind !== undefined) (sets.push("kind = ?"), vals.push(patch.kind));
    if (patch.open !== undefined) (sets.push("open = ?"), vals.push(patch.open ? 1 : 0));
    sets.push("updated_at = ?");
    vals.push(new Date().toISOString(), key.slice(6));
    this.db.prepare(`UPDATE work_items SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
    return this.getLocalItem(key)!;
  }
  removeLocalItem(key: string) {
    this.db.prepare("DELETE FROM work_items WHERE id = ?").run(key.slice(6));
    this.db.prepare("DELETE FROM work_item_links WHERE item_key = ?").run(key);
  }

  // time logged on work items (on the tracker, or just recorded for the project's own items)
  addTimeLog(projectId: string, itemKey: string, sessionId: string | null, hours: number, spentOn: string) {
    this.db
      .prepare("INSERT INTO time_logs (id, project_id, item_key, session_id, hours, spent_on, logged_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(randomUUID(), projectId, itemKey, sessionId, hours, spentOn, new Date().toISOString());
  }
  /** Hours logged for an item, per session (key "" for time not tied to a session). */
  loggedHours(itemKey: string): Map<string, number> {
    const rows = this.db.prepare("SELECT session_id, SUM(hours) AS h FROM time_logs WHERE item_key = ? GROUP BY session_id").all(itemKey) as Row[];
    return new Map(rows.map((r) => [s(r.session_id) ?? "", Number(r.h)]));
  }

  // associations
  listLinks(): WorkItemLink[] {
    return (this.db.prepare("SELECT * FROM work_item_links ORDER BY created_at").all() as Row[]).map(toLink);
  }
  getLink(id: string): WorkItemLink | undefined {
    const r = this.db.prepare("SELECT * FROM work_item_links WHERE id = ?").get(id) as Row | undefined;
    return r ? toLink(r) : undefined;
  }
  addLink(l: Omit<WorkItemLink, "id" | "createdAt">): WorkItemLink {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO work_item_links (id, project_id, item_key, item_ref, item_title, item_status, item_open, item_url, session_id, repo_id, main, note, branch_at_link, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, l.projectId, l.itemKey, l.itemRef, l.itemTitle, l.itemStatus, l.itemOpen ? 1 : 0, l.itemUrl, l.sessionId, l.repoId, l.main ? 1 : 0, l.note, l.branchAtLink, new Date().toISOString());
    return this.getLink(id)!;
  }
  removeLink(id: string) {
    this.db.prepare("DELETE FROM work_item_links WHERE id = ?").run(id);
  }
  setMain(sessionId: string, linkId: string) {
    this.db.prepare("UPDATE work_item_links SET main = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE session_id = ?").run(linkId, sessionId);
  }
  /** Keeps the copies of an item's ref/title/status on its associations current. Returns true if any changed. */
  refreshLinks(item: WorkItem): boolean {
    const r = this.db
      .prepare(
        `UPDATE work_item_links SET item_ref = ?, item_title = ?, item_status = ?, item_open = ?, item_url = ?
         WHERE item_key = ? AND (item_ref IS NOT ? OR item_title IS NOT ? OR item_status IS NOT ? OR item_open IS NOT ? OR item_url IS NOT ?)`,
      )
      .run(item.ref, item.title, item.status, item.open ? 1 : 0, item.url, item.key, item.ref, item.title, item.status, item.open ? 1 : 0, item.url);
    return Number(r.changes) > 0;
  }
}
