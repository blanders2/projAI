import type { RepoStatus } from "@projai/contracts";
import type { HostManager } from "./hostManager.ts";
import type { Store } from "./store.ts";

export interface PollIntervals {
  /** How often to re-run `git status` (local only, cheap). */
  statusMs: number;
  /** How often to `git fetch` so ahead/behind reflects the remote. */
  fetchMs: number;
}

export const DEFAULT_INTERVALS: PollIntervals = { statusMs: 30_000, fetchMs: 5 * 60_000 };

/** Caches the latest status per repo and keeps it fresh. */
export class RepoStatusTracker {
  private statuses = new Map<string, RepoStatus>();
  private lastFetch = new Map<string, number>();
  private inflight = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private store: Store,
    private hosts: HostManager,
    private onChange: () => void,
    private intervals: PollIntervals = DEFAULT_INTERVALS,
  ) {}

  list(): RepoStatus[] {
    const ids = new Set(this.store.listRepos().map((r) => r.id));
    return [...this.statuses.values()].filter((s) => ids.has(s.repoId));
  }

  start() {
    this.timer = setInterval(() => this.tick(), this.intervals.statusMs);
    this.timer.unref?.();
  }

  /** New check / fetch intervals (from Settings); restarts the timer if it runs. fetchMs 0 = never fetch on a timer. */
  setIntervals(intervals: PollIntervals) {
    this.intervals = intervals;
    if (this.timer) {
      clearInterval(this.timer);
      this.start();
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  forget(repoId: string) {
    this.statuses.delete(repoId);
    this.lastFetch.delete(repoId);
  }

  /** Refresh every repo on a host, e.g. right after it connects. */
  refreshHost(hostId: string, fetch: boolean) {
    for (const r of this.store.listRepos()) if (r.hostId === hostId && r.kind === "git" && !r.archived) void this.refresh(r.id, fetch);
  }

  async refresh(repoId: string, fetch: boolean): Promise<void> {
    if (this.inflight.has(repoId)) return;
    const repo = this.store.getRepo(repoId);
    // Folders have no git status.
    if (!repo || repo.kind !== "git") return;
    this.inflight.add(repoId);
    try {
      const peer = await this.hosts.peer(repo.hostId);
      const git = await peer.call("git.status", { path: repo.path, fetch });
      if (fetch) this.lastFetch.set(repoId, Date.now());
      // Older hostd versions don't report the remote; only record it when they do.
      if (git.remoteUrl !== undefined) this.store.setRepoRemote(repoId, git.remoteUrl);
      this.put({ repoId, git, checkedAt: new Date().toISOString(), error: null });
    } catch (err) {
      const prev = this.statuses.get(repoId);
      this.put({
        repoId,
        git: prev?.git ?? null,
        checkedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.inflight.delete(repoId);
    }
  }

  private tick() {
    const connected = new Set(this.hosts.states().filter((s) => s.state === "connected").map((s) => s.hostId));
    const now = Date.now();
    for (const r of this.store.listRepos()) {
      if (!connected.has(r.hostId) || r.kind !== "git" || r.archived) continue;
      const due = this.intervals.fetchMs > 0 && now - (this.lastFetch.get(r.id) ?? 0) >= this.intervals.fetchMs;
      void this.refresh(r.id, due);
    }
  }

  private put(status: RepoStatus) {
    this.statuses.set(status.repoId, status);
    this.onChange();
  }
}
