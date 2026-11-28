import {
  githubHostname,
  hoursToLog,
  parseItemReference,
  reduceTranscript,
  sessionTime,
  type StoredEvent,
  type LocalItemKind,
  type ProjectTracker,
  type TrackerAuth,
  type TrackerKind,
  type TrackerSource,
  type TrackerStatus,
  type TrackerWorkflow,
  type WorkItem,
  type WorkItemLink,
  type WorkItemToolName,
} from "@projai/contracts";
import type { Store } from "./store.ts";
import { githubApiBase, itemIdOf, planioBase, trackerClient, type TokenSource, type TrackerClient } from "./trackerClients.ts";
import { ghToken } from "./ghCli.ts";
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
  /** A session's conversation from the agent's own history (set by the hub). */
  historyOf: (sessionId: string) => Promise<StoredEvent[] | null> = async () => null;

  constructor(
    private store: Store,
    private changed: () => void,
    private log: (m: string) => void,
    /** Current branch of a repository instance (from the status poller), recorded when it is associated. */
    private branchOf: (repoId: string) => string | null,
    /** Tests point clients at fake servers. */
    private makeClient: (kind: TrackerKind, baseUrl: string, secret: TokenSource) => TrackerClient = trackerClient,
    /** A session's associations changed (its agent may need the work-item tools). */
    private onSessionLinks: (sessionId: string) => void = () => {},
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
    // GitHub CLI accounts: the token comes from `gh` on this computer when needed, never from the database.
    return this.makeClient(a.kind, a.baseUrl, a.auth === "gh-cli" ? () => ghToken(githubHostname(a.baseUrl)) : a.secret);
  }

  // ---- accounts and attaching ----------------------------------------------------

  async addAccount(kind: TrackerKind, baseUrlInput: string | null, tokenInput: string | undefined, auth: TrackerAuth = "token") {
    const baseUrl = kind === "github" ? githubApiBase(baseUrlInput) : planioBase(baseUrlInput);
    if (auth === "gh-cli" && kind !== "github") throw new Error("Only GitHub accounts can use the GitHub CLI's login");
    const token = tokenInput?.trim() ?? "";
    if (auth === "token" && !token) throw new Error(kind === "github" ? "Enter a personal access token" : "Enter your API access key");
    const hostname = githubHostname(baseUrl);
    const who = await this.makeClient(kind, baseUrl, auth === "gh-cli" ? () => ghToken(hostname) : token).verify();
    if (auth === "gh-cli" && this.data.listAccounts().some((a) => a.auth === "gh-cli" && a.baseUrl === baseUrl)) {
      throw new Error(`The GitHub CLI's login for ${hostname} is already connected`);
    }
    // A CLI account stores no secret: `gh` is asked each time.
    const account = this.data.addAccount({ kind, name: who.name, baseUrl, login: who.login, auth, secret: auth === "gh-cli" ? "" : token });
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

  /**
   * One issue as its tracker has it now (the project's own: as stored), for the issue page. When the tracker can't be
   * reached, `item` is null and `error` says why; the page then shows the copy its associations keep.
   */
  async get(key: string): Promise<{ item: WorkItem | null; error: string | null }> {
    const local = this.data.getLocalItem(key);
    if (local) return { item: local, error: null };
    const t = this.data.getTracker(key.slice(0, key.indexOf(":")));
    if (!t) return { item: null, error: "This issue's tracker is no longer linked to the project" };
    try {
      const item = await this.fresh(t, { key } as WorkItem);
      if (item && this.data.refreshLinks(item)) this.changed();
      return item ? { item, error: null } : { item: null, error: "The tracker no longer has this issue" };
    } catch (err) {
      return { item: null, error: err instanceof Error ? err.message : String(err) };
    }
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
    if (!this.data.getLocalItem(key)) throw new Error("Only the project's own issues can be deleted here");
    this.data.removeLocalItem(key);
    this.changed();
  }

  // ---- associations ----------------------------------------------------------------------

  associate(item: WorkItem, target: { sessionId: string | null; repoId: string | null }, note: string | null): WorkItemLink {
    if (!target.sessionId === !target.repoId) throw new Error("Associate either a session or a repository instance");
    // The item must be the project's: one of its own, or from one of its trackers.
    if (item.trackerId) {
      const t = this.data.getTracker(item.trackerId);
      if (!t || t.projectId !== item.projectId || !item.key.startsWith(`${t.id}:`)) throw new Error("That issue isn't from this project's trackers");
    } else {
      const local = this.data.getLocalItem(item.key);
      if (!local || local.projectId !== item.projectId) throw new Error("No such issue in this project");
      item = local;
    }
    const session = target.sessionId ? this.store.getSession(target.sessionId) : undefined;
    const repo = target.repoId ? this.store.getRepo(target.repoId) : undefined;
    if (session && !session.projectId) throw new Error("A chat isn't in a project, so it can't have an issue");
    if (target.sessionId && session?.projectId !== item.projectId) throw new Error("That session isn't in this issue's project");
    if (target.repoId && repo?.projectId !== item.projectId) throw new Error("That repository instance or folder isn't in this issue's project");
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
    if (target.sessionId) this.onSessionLinks(target.sessionId);
    return link;
  }

  dissociate(linkId: string) {
    const link = this.data.getLink(linkId);
    if (!link) return;
    this.data.removeLink(linkId);
    if (link.sessionId) this.onSessionLinks(link.sessionId);
    // A session keeps a main work item while it has any.
    if (link.main && link.sessionId) {
      const next = this.data.listLinks().find((l) => l.sessionId === link.sessionId);
      if (next) this.data.setMain(link.sessionId, next.id);
    }
    this.changed();
  }

  setMain(linkId: string) {
    const link = this.data.getLink(linkId);
    if (!link?.sessionId) throw new Error("Only a session's issues have a main one");
    this.data.setMain(link.sessionId, linkId);
    this.changed();
  }

  // ---- writing back: workflow, time, reports, agent tools (roadmap 12) -----------------------

  private static LOCAL_STATUSES: TrackerStatus[] = [
    { id: "open", name: "Open", closed: false },
    { id: "closed", name: "Closed", closed: true },
  ];

  private trackerOf(item: WorkItem) {
    const t = item.trackerId ? this.data.getTracker(item.trackerId) : undefined;
    if (item.trackerId && !t) throw new Error("That issue's tracker is no longer linked");
    return t;
  }

  /** A tracker's statuses and activities, with its saved workflow or a guess from the status names. */
  async statuses(trackerId: string) {
    const t = this.data.getTracker(trackerId);
    if (!t) throw new Error("No such tracker");
    const client = this.clientFor(t.accountId);
    const [statuses, activities] = await Promise.all([client.statuses(t), client.activities(t)]);
    const open = statuses.filter((s) => !s.closed);
    const guess: TrackerWorkflow = {
      inProgressStatusId: open.find((s) => /in.?progress|doing|started/i.test(s.name))?.id ?? null,
      doneStatusId: (statuses.find((s) => /resolved|done|fixed/i.test(s.name)) ?? statuses.find((s) => s.closed))?.id ?? null,
      timeActivityId: activities.find((a) => a.isDefault)?.id ?? null,
      roundMinutes: 15,
    };
    return { statuses, activities: activities.map(({ id, name }) => ({ id, name })), workflow: t.workflow ?? guess, saved: t.workflow !== null };
  }

  setWorkflow(trackerId: string, workflow: TrackerWorkflow) {
    if (!this.data.getTracker(trackerId)) throw new Error("No such tracker");
    this.data.setWorkflow(trackerId, workflow);
    this.changed();
    return this.data.getTracker(trackerId)!;
  }

  /** Sessions whose main work item this is, with their time; and what was logged. */
  itemTime(projectId: string, itemKey: string) {
    const logged = this.data.loggedHours(itemKey);
    const sessionIds = [...new Set(this.data.listLinks().filter((l) => l.itemKey === itemKey && l.main && l.sessionId && l.projectId === projectId).map((l) => l.sessionId!))];
    const byDay = new Map<string, { agentMs: number; youMs: number }>();
    const sessions = sessionIds.map((sessionId) => {
      const t = sessionTime(this.store.listEvents(sessionId));
      for (const [date, d] of Object.entries(t.byDay)) {
        const acc = byDay.get(date) ?? { agentMs: 0, youMs: 0 };
        byDay.set(date, { agentMs: acc.agentMs + d.agentMs, youMs: acc.youMs + d.youMs });
      }
      return { sessionId, agentMs: t.agentMs, youMs: t.youMs, loggedHours: logged.get(sessionId) ?? 0 };
    });
    return {
      sessions,
      byDay: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => ({ date, ...d })),
      loggedHours: [...logged.values()].reduce((a, b) => a + b, 0),
    };
  }

  /** What a report from a session would contain, for you to review and change. */
  async reportDraft(item: WorkItem, sessionId: string | null, completing: boolean) {
    const t = this.trackerOf(item);
    const info = t ? await this.statuses(t.id) : null;
    const workflow = info?.workflow ?? { inProgressStatusId: null, doneStatusId: "closed", timeActivityId: null, roundMinutes: 15 };
    const statuses = info?.statuses ?? TrackerService.LOCAL_STATUSES;
    let summary = "";
    let unloggedMs = 0;
    if (sessionId) {
      const events = this.store.listEvents(sessionId);
      // The agent's last reply, from its own history (projAI records only your messages and the ends of turns).
      const history = (await this.historyOf(sessionId).catch(() => null)) ?? events;
      const last = [...reduceTranscript(history).items].reverse().find((i) => i.type === "agent");
      summary = last?.type === "agent" ? last.text.trim().slice(0, 4000) : "";
      const time = sessionTime(events);
      const logged = this.data.loggedHours(item.key).get(sessionId) ?? 0;
      unloggedMs = Math.max(0, time.agentMs + time.youMs - logged * 3_600_000);
    }
    const current = statuses.find((s) => s.name === item.status);
    const suggestedStatusId = completing
      ? workflow.doneStatusId
      : workflow.inProgressStatusId && current?.id !== workflow.inProgressStatusId && !current?.closed
        ? workflow.inProgressStatusId
        : null;
    return {
      summary,
      unloggedMs,
      suggestedHours: hoursToLog(unloggedMs, workflow.roundMinutes),
      statuses,
      suggestedStatusId: suggestedStatusId && statuses.some((s) => s.id === suggestedStatusId) ? suggestedStatusId : null,
      activities: info?.activities ?? [],
      activityId: workflow.timeActivityId,
      canLogTime: t ? this.clientFor(t.accountId).canLogTime : true,
    };
  }

  /** Comment, status and time on a work item: each part is tried and reported on its own. */
  async report(p: {
    item: WorkItem;
    sessionId: string | null;
    comment: string | null;
    statusId: string | null;
    hours: number | null;
    activityId?: string | null;
    spentOn?: string | null;
  }) {
    const done: string[] = [];
    const errors: string[] = [];
    const item = p.item;
    const t = this.trackerOf(item);
    if (!t && !this.data.getLocalItem(item.key)) throw new Error("No such issue");
    if (t && t.projectId !== item.projectId) throw new Error("That issue isn't from this project's trackers");
    const client = t ? this.clientFor(t.accountId) : null;
    const spentOn = p.spentOn || new Date().toISOString().slice(0, 10);
    const attempt = async (what: string, fn: () => Promise<void> | void) => {
      try {
        await fn();
        done.push(what);
      } catch (err) {
        errors.push(`${what}: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    if (p.comment?.trim()) {
      await attempt("Comment posted", async () => {
        if (client && t) await client.comment(t, item, p.comment!.trim());
        else {
          // The project's own items keep comments in their description, dated.
          const local = this.data.getLocalItem(item.key)!;
          const note = `${new Date().toISOString().slice(0, 16).replace("T", " ")}: ${p.comment!.trim()}`;
          this.data.updateLocalItem(item.key, { description: local.description ? `${local.description}\n\n${note}` : note });
        }
      });
    }
    if (p.statusId) {
      await attempt("Status changed", async () => {
        if (client && t) await client.setStatus(t, item, p.statusId!);
        else this.data.updateLocalItem(item.key, { open: p.statusId !== "closed" });
      });
    }
    if (p.hours && p.hours > 0) {
      await attempt(`${p.hours} h logged`, async () => {
        if (client && t) {
          if (!client.canLogTime) throw new Error("GitHub has no time tracking: put the time in the comment instead");
          await client.logTime(t, item, { hours: p.hours!, spentOn, comment: p.comment?.trim().split("\n")[0] ?? "", activityId: p.activityId ?? null });
        }
        this.data.addTimeLog(item.projectId, item.key, p.sessionId, p.hours!, spentOn);
      });
    }
    // Show the new state: refetch the item (and the copies on its associations).
    if (t && client) {
      this.cache.delete(t.id);
      const fresh = await this.fresh(t, item).catch(() => null);
      if (fresh) this.data.refreshLinks(fresh);
    } else {
      const local = this.data.getLocalItem(item.key);
      if (local) this.data.refreshLinks(local);
    }
    this.changed();
    return { done, errors };
  }

  /** The item as the tracker has it now. */
  private async fresh(t: ProjectTracker, item: WorkItem): Promise<WorkItem | null> {
    const client = this.clientFor(t.accountId);
    if (t.kind === "github-board") return (await this.fetch(t, true)).items.find((i) => i.key === item.key) ?? null;
    return client.item(t, Number(itemIdOf(item)));
  }

  /** The session's main work item, current. */
  private async mainItem(sessionId: string): Promise<WorkItem | null> {
    const link = this.data.listLinks().find((l) => l.sessionId === sessionId && l.main);
    if (!link) return null;
    const local = this.data.getLocalItem(link.itemKey);
    if (local) return local;
    const t = this.data.getTracker(link.itemKey.slice(0, link.itemKey.indexOf(":")));
    if (!t) return null;
    const stub = { key: link.itemKey, ref: link.itemRef } as WorkItem;
    return this.fresh(t, stub);
  }

  /**
   * Claude's issue tools (the plugin's MCP server, through hostd). They act on the session's main issue (work item)
   * only. Writes have already been approved in Claude's permission prompt.
   */
  async tool(sessionId: string, tool: WorkItemToolName, input: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const fail = (text: string) => ({ text, isError: true });
    const item = await this.mainItem(sessionId).catch((e: unknown) => {
      throw new Error(`Could not load the issue: ${e instanceof Error ? e.message : String(e)}`);
    });
    if (!item) return fail("This session has no issue. Ask the user to associate one in projAI (session menu → Associate with issue).");
    const t = this.trackerOf(item);
    const where = t ? `${t.identifier} ${item.ref}` : "the project's own issues";
    switch (tool) {
      case "read_issue": {
        const statuses = t ? (await this.statuses(t.id)).statuses : TrackerService.LOCAL_STATUSES;
        const time = this.itemTime(item.projectId, item.key);
        const spent = time.sessions.reduce((a, s) => a + s.agentMs + s.youMs, 0);
        return {
          isError: false,
          text: [
            `${item.title} (${where})`,
            `Kind: ${item.kind ?? "unspecified"} · Status: ${item.status}${item.assignee ? ` · Assignee: ${item.assignee}` : ""}`,
            item.labels.length ? `Labels: ${item.labels.join(", ")}` : "",
            item.url ? `Link: ${item.url}` : "",
            `Statuses it can move to: ${statuses.map((s) => s.name).join(", ")}`,
            `Time in sessions on it so far: ${(spent / 3_600_000).toFixed(2)} h; logged: ${time.loggedHours} h${t && !this.clientFor(t.accountId).canLogTime ? " (this tracker has no time tracking)" : ""}`,
            "",
            item.description?.trim() || "(no description)",
          ]
            .filter((l, i) => l !== "" || i > 5)
            .join("\n"),
        };
      }
      case "comment_on_issue": {
        const body = typeof input.body === "string" ? input.body.trim() : "";
        if (!body) return fail("Give the comment text in `body`.");
        const r = await this.report({ item, sessionId, comment: body, statusId: null, hours: null });
        return r.errors.length ? fail(r.errors.join("; ")) : { text: `Comment posted on ${where}.`, isError: false };
      }
      case "set_issue_status": {
        const wanted = String(input.status ?? "").trim().toLowerCase();
        const statuses = t ? (await this.statuses(t.id)).statuses : TrackerService.LOCAL_STATUSES;
        const s = statuses.find((x) => x.name.toLowerCase() === wanted || x.id === wanted);
        if (!s) return fail(`No status "${String(input.status)}". Choose one of: ${statuses.map((x) => x.name).join(", ")}`);
        const r = await this.report({ item, sessionId, comment: null, statusId: s.id, hours: null });
        return r.errors.length ? fail(r.errors.join("; ")) : { text: `${where} is now "${s.name}".`, isError: false };
      }
      case "log_time_on_issue": {
        const hours = Number(input.hours);
        if (!(hours > 0 && hours <= 24)) return fail("Give `hours` between 0 and 24.");
        const r = await this.report({
          item,
          sessionId,
          comment: typeof input.comment === "string" ? input.comment : null,
          statusId: null,
          hours,
          activityId: t?.workflow?.timeActivityId ?? null,
        });
        // A comment given with the time was posted too (report does both).
        return r.errors.length ? fail(r.errors.join("; ")) : { text: `${hours} h logged on ${where}.`, isError: false };
      }
    }
  }

  /** Whether a session has a work item (its agent then gets the work-item tools). */
  sessionHasItems(sessionId: string) {
    return this.data.listLinks().some((l) => l.sessionId === sessionId);
  }

  /** "This is a bug": a project work item from a session, associated with it. */
  captureFromSession(sessionId: string, title: string, description: string | null, kind: LocalItemKind) {
    const session = this.store.getSession(sessionId);
    if (!session) throw new Error("No such session");
    if (!session.projectId) throw new Error("A chat isn't in a project, so it has no issues");
    const item = this.data.createLocalItem(session.projectId, title, description, kind);
    const link = this.associate(item, { sessionId, repoId: null }, null);
    this.changed();
    return { item, link };
  }
}
