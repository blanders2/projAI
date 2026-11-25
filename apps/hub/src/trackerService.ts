import { parseItemReference, type LocalItemKind, type ProjectTracker, type TrackerKind, type TrackerSource, type WorkItem, type WorkItemLink } from "@projai/contracts";
import type { Store } from "./store.ts";
import { githubApiBase, planioBase, trackerClient, type TrackerClient } from "./trackerClients.ts";
import { TrackerStore } from "./trackerStore.ts";

const CACHE_MS = 60_000;
const NAME_SYNC_MS = 15 * 60_000;

/**
 * Trackers attached to projects, read-only: connects accounts, lists what they can attach, keeps tracker projects
 * named after their tracker, lists work items (cached briefly), and keeps the associations of sessions and
 * repository instances with work items.
 */
export class TrackerService {
  readonly data: TrackerStore;
  private cache = new Map<string, { at: number; includeClosed: boolean; items: WorkItem[] }>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private store: Store,
    private changed: () => void,
    private log: (m: string) => void,
    /** Current branch of a repository instance (from the status poller), recorded when it is associated. */
    private branchOf: (repoId: string) => string | null,
    /** Tests point clients at fake servers. */
    private makeClient: (kind: TrackerKind, baseUrl: string, secret: string) => TrackerClient = trackerClient,
  ) {
    this.data = new TrackerStore(store.database);
  }

  start() {
    void this.syncNames();
    this.timer = setInterval(() => void this.syncNames(), NAME_SYNC_MS);
    this.timer.unref?.();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  private clientFor(accountId: string): TrackerClient {
    const a = this.data.getAccount(accountId);
    if (!a) throw new Error("That tracker account is no longer connected");
    return this.makeClient(a.kind, a.baseUrl, a.secret);
  }

  // ---- accounts and attaching ----------------------------------------------------

  async addAccount(kind: TrackerKind, baseUrlInput: string | null, token: string) {
    const baseUrl = kind === "github" ? githubApiBase(baseUrlInput) : planioBase(baseUrlInput);
    const who = await this.makeClient(kind, baseUrl, token.trim()).verify();
    const account = this.data.addAccount({ kind, name: who.name, baseUrl, login: who.login, secret: token.trim() });
    this.changed();
    return account;
  }

  removeAccount(accountId: string) {
    // Projects named after one of its trackers become custom projects (keeping their names).
    for (const t of this.data.listTrackers()) if (t.accountId === accountId) this.detachName(t);
    this.data.removeAccount(accountId);
    this.changed();
  }

  async catalog(accountId: string, query?: string): Promise<TrackerSource[]> {
    const all = await this.clientFor(accountId).catalog();
    const q = query?.trim().toLowerCase();
    return q ? all.filter((s) => `${s.name} ${s.identifier} ${s.parentName ?? ""}`.toLowerCase().includes(q)) : all;
  }

  createProjectFromTracker(accountId: string, source: TrackerSource) {
    if (!this.data.getAccount(accountId)) throw new Error("That tracker account is no longer connected");
    const project = this.store.createProject(source.name);
    const tracker = this.data.addTracker(project.id, accountId, source);
    this.store.setProjectNameTracker(project.id, tracker.id);
    this.changed();
    return this.store.getProject(project.id)!;
  }

  link(projectId: string, accountId: string, source: TrackerSource, adoptName: boolean) {
    const project = this.store.getProject(projectId);
    if (!project) throw new Error("No such project");
    if (!this.data.getAccount(accountId)) throw new Error("That tracker account is no longer connected");
    const tracker = this.data.addTracker(projectId, accountId, source);
    if (adoptName) this.store.setProjectNameTracker(projectId, tracker.id, source.name);
    this.changed();
    return tracker;
  }

  unlink(trackerId: string) {
    const t = this.data.getTracker(trackerId);
    if (!t) return;
    this.detachName(t);
    this.data.removeTracker(trackerId);
    this.cache.delete(trackerId);
    this.changed();
  }

  private detachName(t: ProjectTracker) {
    if (this.store.getProject(t.projectId)?.nameTrackerId === t.id) this.store.setProjectNameTracker(t.projectId, null);
  }

  /** A tracker was seen with (possibly) a new name: update it, and the project named after it. */
  private noteSource(t: ProjectTracker, src: TrackerSource) {
    if (src.name !== t.name || src.parentName !== t.parentName || src.identifier !== t.identifier || src.url !== t.url || src.ref !== t.ref) {
      this.data.updateTracker(t.id, src);
      this.changed();
    }
    const project = this.store.getProject(t.projectId);
    if (project?.nameTrackerId === t.id && project.name !== src.name) {
      this.store.renameProject(project.id, src.name);
      this.log(`[trackers] project renamed to "${src.name}" to follow ${t.identifier}`);
      this.changed();
    }
  }

  /** Follow renames on the trackers that name projects. */
  async syncNames() {
    for (const project of this.store.listProjects()) {
      const t = project.nameTrackerId ? this.data.getTracker(project.nameTrackerId) : undefined;
      if (!t) continue;
      try {
        const { source } = await this.fetch(t, false);
        this.noteSource(t, source);
      } catch (err) {
        this.log(`[trackers] could not check ${t.identifier}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // ---- work items ------------------------------------------------------------------

  private async fetch(t: ProjectTracker, includeClosed: boolean) {
    const r = await this.clientFor(t.accountId).items(t, includeClosed);
    this.cache.set(t.id, { at: Date.now(), includeClosed, items: r.items });
    for (const item of r.items) if (this.data.refreshLinks(item)) this.changed();
    return r;
  }

  async list(projectId: string, includeClosed = false, refresh = false) {
    if (!this.store.getProject(projectId)) throw new Error("No such project");
    const trackers = this.data.listTrackers().filter((t) => t.projectId === projectId);
    const errors: { trackerId: string; message: string }[] = [];
    const lists = await Promise.all(
      trackers.map(async (t) => {
        const c = this.cache.get(t.id);
        if (!refresh && c && Date.now() - c.at < CACHE_MS && (c.includeClosed || !includeClosed)) {
          return includeClosed ? c.items : c.items.filter((i) => i.open);
        }
        try {
          const r = await this.fetch(t, includeClosed);
          this.noteSource(t, r.source);
          return r.items;
        } catch (err) {
          errors.push({ trackerId: t.id, message: err instanceof Error ? err.message : String(err) });
          return c?.items ?? [];
        }
      }),
    );
    const local = this.data.listLocalItems().filter((i) => i.projectId === projectId && (includeClosed || i.open));
    return { items: [...local, ...lists.flat()], errors };
  }

  async resolve(projectId: string, text: string): Promise<WorkItem> {
    const trackers = this.data.listTrackers().filter((t) => t.projectId === projectId);
    if (trackers.length === 0) throw new Error("This project has no trackers");
    const ref = parseItemReference(text, trackers);
    if (!ref) throw new Error("Not an issue of this project's trackers. Paste its address, or #number.");
    const t = trackers.find((x) => x.id === ref.trackerId)!;
    const item = await this.clientFor(t.accountId).item(t, ref.number);
    if (!item) throw new Error(`#${ref.number} isn't an issue of ${t.identifier}`);
    this.data.refreshLinks(item);
    return item;
  }

  createLocal(projectId: string, title: string, description: string | null, kind: LocalItemKind) {
    if (!this.store.getProject(projectId)) throw new Error("No such project");
    const item = this.data.createLocalItem(projectId, title, description, kind);
    this.changed();
    return item;
  }

  updateLocal(key: string, patch: Parameters<TrackerStore["updateLocalItem"]>[1]) {
    const item = this.data.updateLocalItem(key, patch);
    this.data.refreshLinks(item);
    this.changed();
    return item;
  }

  removeLocal(key: string) {
    if (!this.data.getLocalItem(key)) throw new Error("Only the project's own work items can be deleted here");
    this.data.removeLocalItem(key);
    this.changed();
  }

  // ---- associations ----------------------------------------------------------------------

  associate(item: WorkItem, target: { sessionId: string | null; repoId: string | null }, note: string | null): WorkItemLink {
    if (!target.sessionId === !target.repoId) throw new Error("Associate either a session or a repository instance");
    // The item must be the project's: one of its own, or from one of its trackers.
    if (item.trackerId) {
      const t = this.data.getTracker(item.trackerId);
      if (!t || t.projectId !== item.projectId || !item.key.startsWith(`${t.id}:`)) throw new Error("That work item isn't from this project's trackers");
    } else {
      const local = this.data.getLocalItem(item.key);
      if (!local || local.projectId !== item.projectId) throw new Error("No such work item in this project");
      item = local;
    }
    const session = target.sessionId ? this.store.getSession(target.sessionId) : undefined;
    const repo = target.repoId ? this.store.getRepo(target.repoId) : undefined;
    if (target.sessionId && session?.projectId !== item.projectId) throw new Error("That session isn't in this work item's project");
    if (target.repoId && repo?.projectId !== item.projectId) throw new Error("That repository instance or folder isn't in this work item's project");
    const existing = this.data
      .listLinks()
      .find((l) => l.itemKey === item.key && (target.sessionId ? l.sessionId === target.sessionId : l.repoId === target.repoId));
    if (existing) return existing;
    const isFirst = !!target.sessionId && !this.data.listLinks().some((l) => l.sessionId === target.sessionId);
    const link = this.data.addLink({
      projectId: item.projectId,
      itemKey: item.key,
      itemRef: item.ref,
      itemTitle: item.title,
      itemStatus: item.status,
      itemOpen: item.open,
      itemUrl: item.url,
      sessionId: target.sessionId,
      repoId: target.repoId,
      main: isFirst,
      note: note?.trim() || null,
      branchAtLink: target.repoId ? this.branchOf(target.repoId) : null,
    });
    this.changed();
    return link;
  }

  dissociate(linkId: string) {
    const link = this.data.getLink(linkId);
    if (!link) return;
    this.data.removeLink(linkId);
    // A session keeps a main work item while it has any.
    if (link.main && link.sessionId) {
      const next = this.data.listLinks().find((l) => l.sessionId === link.sessionId);
      if (next) this.data.setMain(link.sessionId, next.id);
    }
    this.changed();
  }

  setMain(linkId: string) {
    const link = this.data.getLink(linkId);
    if (!link?.sessionId) throw new Error("Only a session's work items have a main one");
    this.data.setMain(link.sessionId, linkId);
    this.changed();
  }

  /** "This is a bug": a project work item from a session, associated with it. */
  captureFromSession(sessionId: string, title: string, description: string | null, kind: LocalItemKind) {
    const session = this.store.getSession(sessionId);
    if (!session) throw new Error("No such session");
    const item = this.data.createLocalItem(session.projectId, title, description, kind);
    const link = this.associate(item, { sessionId, repoId: null }, null);
    this.changed();
    return { item, link };
  }
}
