import { isVersioned, validBranchName, worktreePath, type Repo, type Session, type WorkItem } from "@projai/contracts";
import type { HostManager } from "./hostManager.ts";
import type { LogService } from "./logService.ts";
import type { SessionManager } from "./sessions.ts";
import type { Store } from "./store.ts";

/**
 * Worktrees (roadmap 17): separate checkouts of an instance on its computer (git: `git worktree add`, through
 * hostd's version-control layer), for a session or a work item. Each is an instance of the same repository
 * (`worktreeOf` its source). Removing one saves the logs of its sessions linked to work items first, then removes
 * the checkout; the branch stays, and the instance is kept (archived) for its sessions.
 */

const WORKING = new Set<Session["status"]>(["running", "awaiting-approval", "starting"]);

export interface WorktreeDeps {
  sessions: SessionManager;
  logs: LogService;
  associate: (item: WorkItem, repoId: string) => void;
  /** Instances associated with a work item. */
  itemRepos: (itemKey: string) => string[];
  /** Sessions associated with a work item. */
  itemSessions: (itemKey: string) => string[];
  reposAdded: (repoIds: string[]) => void;
  reposRemoved: (repoIds: string[]) => void;
}

export class WorktreeService {
  constructor(
    private store: Store,
    private hosts: HostManager,
    private changed: () => void,
    private log: (m: string) => void,
    private deps: WorktreeDeps,
  ) {}

  async create(sourceRepoIds: string[], branchInput: string, item: WorkItem | null, serverBranch = false) {
    const branch = branchInput.trim();
    if (!validBranchName(branch)) throw new Error(`"${branch}" isn't a valid branch name`);
    const root = this.store.getHubSettings().worktreeRoot;
    const repos: Repo[] = [];
    const failed: { repoId: string; error: string; needsServerBranch: string | null }[] = [];
    for (const id of [...new Set(sourceRepoIds)]) {
      try {
        const src = this.store.getRepo(id);
        if (!src) throw new Error("That instance is no longer in the project");
        if (!isVersioned(src)) throw new Error(`${src.name} is a folder, not a repository checkout`);
        const project = this.store.getProject(src.projectId);
        // A worktree of a worktree is made from the original instance.
        const parent = src.worktreeOf ? this.store.getRepo(src.worktreeOf) : undefined;
        const base = parent && isVersioned(parent) ? parent : src;
        const dir = worktreePath(base.path, base.name, branch, root, project?.name ?? "project");
        const r = await (await this.hosts.peer(base.hostId)).call("vcs.checkoutAdd", { vcs: base.kind, path: base.path, dir, branch, serverBranch }, { timeoutMs: 30 * 60_000 });
        const repo = this.store.addRepo({
          projectId: base.projectId,
          hostId: base.hostId,
          path: r.dir,
          name: `${base.name} (${branch})`,
          remoteUrl: base.remoteUrl,
          identity: base.identity,
          kind: base.kind,
          worktreeOf: base.id,
        });
        if (item) this.deps.associate(item, repo.id);
        repos.push(repo);
        this.log(`[worktrees] ${r.dir} on ${branch}${r.newBranch ? " (new branch)" : ""}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // SVN: the branch would be a new commit on the server; the caller asks you, then tries again with serverBranch.
        const needs = /NEEDS_SERVER_BRANCH (\S+): /.exec(message);
        failed.push({ repoId: id, error: needs ? `The branch doesn't exist on the SVN server yet (${needs[1]})` : message, needsServerBranch: needs ? needs[1]! : null });
      }
    }
    if (!repos.length && !failed.some((f) => f.needsServerBranch)) throw new Error(failed.map((f) => f.error).join("; ") || "No worktree was made");
    if (!repos.length) return { repos, failed };
    this.changed();
    this.deps.reposAdded(repos.map((r) => r.id));
    return { repos, failed };
  }

  private sessionsIn(repoId: string) {
    return this.store.listSessions().filter((s) => s.repoId === repoId || s.locations.includes(repoId));
  }

  /** Removes a worktree, unless it holds work that isn't committed or pushed (then only with `force`). */
  async remove(repoId: string, force: boolean) {
    const repo = this.store.getRepo(repoId);
    if (!repo || repo.archived) throw new Error("That worktree is no longer in the project");
    if (!repo.worktreeOf || !isVersioned(repo)) throw new Error(`${repo.name} isn't a worktree made by projAI`);
    const parent = this.store.getRepo(repo.worktreeOf);
    const busy = this.sessionsIn(repoId).find((s) => WORKING.has(s.status));
    if (busy) throw new Error(`"${busy.title}" is working in it. Wait for it to finish (or stop it), then remove the worktree.`);
    const peer = await this.hosts.peer(repo.hostId);
    const state = await peer.call("vcs.checkoutState", { vcs: repo.kind, dir: repo.path });
    if (!force && (state.dirty || state.unpushed)) return { removed: false, ...state };
    // Its sessions end, and those linked to work items keep their logs (on this computer).
    for (const s of this.sessionsIn(repoId)) {
      if (!s.completedAt) await this.deps.sessions.setCompleted(s.id, true);
      await this.deps.logs.trySave(s.id);
    }
    await peer.call("vcs.checkoutRemove", { vcs: repo.kind, path: parent?.path ?? repo.path, dir: repo.path, force: force || state.dirty > 0 }, { timeoutMs: 120_000 });
    this.store.archiveRepo(repoId, repo.path);
    this.deps.reposRemoved([repoId]);
    this.changed();
    this.log(`[worktrees] removed ${repo.path}`);
    return { removed: true, ...state };
  }

  /** A work item is done: save its sessions' logs, and remove its worktrees (with unsaved work only with `force`). */
  async finishItem(itemKey: string, force: boolean) {
    const sessionIds = new Set(this.deps.itemSessions(itemKey));
    let logs = 0;
    for (const id of sessionIds) {
      const before = this.deps.logs.list().find((l) => l.sessionId === id)?.savedAt;
      await this.deps.logs.trySave(id);
      if (this.deps.logs.list().find((l) => l.sessionId === id)?.savedAt !== before) logs++;
    }
    const removed: string[] = [];
    const blocked: { repoId: string; name: string; dirty: number; unpushed: number }[] = [];
    for (const repoId of this.deps.itemRepos(itemKey)) {
      const repo = this.store.getRepo(repoId);
      if (!repo?.worktreeOf || repo.archived) continue;
      const r = await this.remove(repoId, force);
      if (r.removed) removed.push(repoId);
      else blocked.push({ repoId, name: repo.name, dirty: r.dirty, unpushed: r.unpushed });
    }
    return { removed, blocked, logs };
  }
}
