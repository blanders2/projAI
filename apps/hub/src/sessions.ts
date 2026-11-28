import { randomUUID } from "node:crypto";
import os from "node:os";
import {
  AGENTS,
  claudeNewLink,
  claudeResumeLink,
  hookEffect,
  knowsSessionIds,
  locationContext,
  locationLabels,
  locationOf,
  skillSlug,
  skillsContext,
  type AgentKind,
  type ClaudeHistorySession,
  type Host,
  type HookEvent,
  type LocationToolName,
  type Repo,
  type Session,
  type SessionEvent,
  type SessionLocation,
  type StoredEvent,
} from "@projai/contracts";
import type { HostManager } from "./hostManager.ts";
import type { SessionPatch, Store } from "./store.ts";

export type AttentionKind = "approval" | "question" | "done" | "failed";

/** How long an opened Claude session may take to report itself (you may have to confirm the folder in the app). */
const CLAIM_MS = 30 * 60_000;
/** An opened session that hasn't reported itself by then goes back to "stopped" (it can still claim later). */
const STARTING_MS = 3 * 60_000;
/** Hook events older than this (replayed after projAI was closed) update sessions but don't notify. */
const FRESH_MS = 2 * 60_000;
const PUSH_DEBOUNCE_MS = 30;

export interface Launcher {
  /** Opens a link (claude://) on this computer. */
  openUrl(url: string): Promise<string>;
  /** Runs `argv` (as found on `host`) in a terminal on this computer, in `cwd` on that computer. */
  openInTerminal(argv: string[], cwd: string, host: Host, title: string): Promise<string>;
  /** Claude's desktop app's own id (`local_…`) for a Claude Code session, if the app has it (claudeApp.ts). */
  appSessionFor?(cliSessionId: string): string | null;
}

/**
 * Sessions run in the agents' own apps: Claude's desktop app or CLI, Grok's, Gemini's and OpenCode's CLIs. projAI
 * organizes them (project, locations, work items, worktrees), opens them, and follows Claude's through the hooks of
 * its plugin: which session a hook call is about (by Claude's session id, a session projAI just opened in that
 * folder, or a new one in a projAI location), its status, your messages and turn ends (for time and logs), and
 * notifications.
 */
export class SessionManager {
  /** Claude sessions projAI opened in the desktop app, waiting for Claude to report their session id. */
  private claims: { sessionId: string; hostId: string; path: string; at: number }[] = [];
  private outbox = new Map<string, Map<number, StoredEvent>>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(
    private store: Store,
    private hosts: HostManager,
    private changed: () => void,
    private pushEvents: (sessionId: string, events: StoredEvent[]) => void,
    private log: (msg: string) => void,
    /** Something worth a notification; the hub decides from Settings whether to send it. */
    private onAttention: (session: Session, what: string, kind: AttentionKind) => void = () => {},
    private launcher: Launcher | null = null,
    /** What a session's agent should know about its work items (null: none). */
    private workItemContext: (sessionId: string) => string | null = () => null,
    /** The skills in Settings → Skills (for agents that don't load projAI's Claude plugin). */
    private skillList: () => Promise<{ name: string; description: string }[]> = async () => [],
  ) {}

  // ---- commands from the UI -------------------------------------------------

  /** A new session in a location; `open` starts it in its agent. */
  create(repoId: string, agent: AgentKind, locations: string[] = []): Session {
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new Error("No such repo");
    const session = this.store.createSession({
      projectId: repo.projectId,
      repoId,
      agent,
      title: `New ${AGENTS[agent].label} session`,
      locations: this.checkLocations(repo, locations),
    });
    this.changed();
    return session;
  }

  /**
   * Opens the session in its agent. Claude on this computer opens in its desktop app (unless you ask for the
   * terminal), and the session is claimed when Claude reports it; everything else runs the agent's CLI in a terminal.
   * A Claude conversation that ran before is continued: in the app by the app's own id; in the terminal when the app
   * doesn't have it (started in a terminal, or removed from the app); and started afresh when it no longer exists.
   */
  async open(sessionId: string, where?: "app" | "terminal", prompt?: string): Promise<{ command: string; note: string | null }> {
    if (!this.launcher) throw new Error("Sessions can only be opened on the computer running projAI");
    let session = this.require(sessionId);
    const repo = this.store.getRepo(session.repoId);
    if (!repo || repo.archived) throw new Error("This session's location was removed");
    const host = this.store.getHost(repo.hostId);
    if (!host) throw new Error("This session's computer was removed");
    let cwd = session.agentCwd ?? repo.path;
    let inApp = session.agent === "claude" && host.kind === "local" && (where ?? this.store.getHubSettings().claudeOpenIn) === "app";
    let note: string | null = null;
    let appId: string | null = null;
    if (session.agent === "claude" && session.agentSessionId) {
      appId = inApp ? (this.launcher.appSessionFor?.(session.agentSessionId) ?? null) : null;
      if (!appId && !(await this.conversationExists(repo.hostId, cwd, session.agentSessionId))) {
        note = "The earlier conversation no longer exists in Claude (it was deleted there), so a new one starts.";
        this.update(sessionId, { agentSessionId: null, agentCwd: null });
        session = this.require(sessionId);
        cwd = repo.path;
      } else if (inApp && !appId) {
        inApp = false;
        note = "Claude's app doesn't have this conversation (it was started in a terminal, or removed from the app), so it continues in your terminal.";
      }
    }
    let command: string;
    if (inApp) {
      command = await this.launcher.openUrl(appId ? claudeResumeLink(appId) : claudeNewLink(cwd, prompt));
      if (!session.agentSessionId) {
        this.claims = this.claims.filter((c) => c.sessionId !== sessionId);
        this.claims.push({ sessionId, hostId: repo.hostId, path: cwd, at: Date.now() });
      }
    } else {
      // A session id chosen here, so the same conversation can be continued later.
      const resume = session.agentSessionId !== null;
      if (!resume && knowsSessionIds(session.agent)) {
        this.update(sessionId, { agentSessionId: randomUUID() });
        session = this.require(sessionId);
      }
      const l = this.sessionLocations(session);
      const addDirs = l?.others.filter((o) => !o.remote).map((o) => o.path) ?? [];
      const peer = await this.hosts.peer(repo.hostId);
      const { argv } = await peer.call("native.prepare", {
        agent: session.agent,
        cwd,
        sessionId: session.agentSessionId,
        resume,
        addDirs,
        rules: session.agent === "grok" ? await this.rulesFor(session) : null,
        prompt: prompt?.trim() || null,
      });
      const title = `${session.title} · ${repo.name}${host.kind === "local" ? "" : ` on ${host.name}`}`;
      command = await this.launcher.openInTerminal(argv, cwd, host, title);
    }
    // Claude reports what it does; the other agents are just open as far as projAI knows.
    const status = session.agent === "claude" ? (this.isOpen(session) ? session.status : "starting") : "idle";
    this.update(sessionId, { status, error: null, completedAt: null });
    if (status === "starting") {
      setTimeout(() => {
        if (!this.closed && this.store.getSession(sessionId)?.status === "starting") this.update(sessionId, { status: "stopped" });
      }, STARTING_MS).unref?.();
    }
    this.log(`[session ${sessionId.slice(0, 8)}] opened: ${command}${note ? ` (${note})` : ""}`);
    return { command, note };
  }

  /** Whether Claude's saved conversation is still on its computer (in the folder it ran in). */
  private async conversationExists(hostId: string, cwd: string, agentSessionId: string): Promise<boolean> {
    try {
      const peer = await this.hosts.peer(hostId);
      const { sessions } = await peer.call("claude.sessions", { cwd });
      if (sessions.some((s) => s.sessionId === agentSessionId)) return true;
      // Only the newest are listed: an older one is looked up by itself.
      await peer.call("claude.history", { cwd, sessionId: agentSessionId }, { timeoutMs: 60_000 });
      return true;
    } catch {
      return false;
    }
  }

  private isOpen(s: Session) {
    return s.status === "idle" || s.status === "running" || s.status === "awaiting-approval";
  }

  /** Grok: the session's other locations and the shared skills, as rules. */
  private async rulesFor(session: Session): Promise<string | null> {
    const parts: string[] = [];
    const l = this.sessionLocations(session);
    if (l?.others.length) parts.push(this.locationsText(session) ?? "");
    const skills = await this.skillList().catch(() => []);
    if (skills.length) {
      parts.push(skillsContext(skills.map((s) => ({ ...s, path: `~/.projai/claude-plugin/skills/${skillSlug(s.name)}/SKILL.md` }))));
    }
    const items = this.workItemContext(session.id);
    if (items) parts.push(items);
    return parts.filter(Boolean).join("\n\n") || null;
  }

  /** Claude Code conversations saved on the repo's machine, newest first, marking ones already in projAI. */
  async claudeHistory(repoId: string): Promise<ClaudeHistorySession[]> {
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new Error("No such repo");
    const { sessions } = await (await this.hosts.peer(repo.hostId)).call("claude.sessions", { cwd: repo.path });
    const known = new Map(
      this.store
        .listSessions()
        .filter((s) => s.agent === "claude" && s.agentSessionId)
        .map((s) => [s.agentSessionId!, s.id]),
    );
    return sessions.map((s) => ({
      claudeSessionId: s.sessionId,
      title: s.title,
      firstPrompt: s.firstPrompt,
      gitBranch: s.gitBranch,
      updatedAt: s.updatedAt,
      sessionId: known.get(s.sessionId) ?? null,
    }));
  }

  /** Adds a Claude Code conversation (e.g. from the terminal) as a session; opening it continues that conversation. */
  async importClaude(repoId: string, claudeSessionId: string): Promise<Session> {
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new Error("No such repo");
    const existing = this.store.listSessions().find((s) => s.agent === "claude" && s.agentSessionId === claudeSessionId);
    if (existing) return existing;
    const { sessions } = await (await this.hosts.peer(repo.hostId)).call("claude.sessions", { cwd: repo.path });
    const info = sessions.find((s) => s.sessionId === claudeSessionId);
    const session = this.store.createSession({ projectId: repo.projectId, repoId, agent: "claude", title: info?.title ? titleFrom(info.title) : "Claude Code session" });
    this.update(session.id, { agentSessionId: claudeSessionId, ...(info?.title ? { renamed: true } : {}) });
    this.log(`[session ${session.id.slice(0, 8)}] added Claude Code session ${claudeSessionId.slice(0, 8)}`);
    return this.require(session.id);
  }

  /** The session's conversation from the agent's own history on its computer (Claude). */
  async history(sessionId: string): Promise<StoredEvent[] | null> {
    const s = this.require(sessionId);
    const repo = this.store.getRepo(s.repoId);
    if (s.agent !== "claude" || !s.agentSessionId || !repo) return null;
    const { events } = await (await this.hosts.peer(repo.hostId)).call(
      "claude.history",
      { cwd: s.agentCwd ?? repo.path, sessionId: s.agentSessionId },
      { timeoutMs: 120_000 },
    );
    const ts = s.updatedAt;
    return events.map((event, i) => ({ seq: i + 1, ts, event }));
  }

  // ---- several locations (roadmap 14) -----------------------------------------------

  /** Valid other locations for a session in `main`: same project, not the main one, no repeats, in order. */
  private checkLocations(main: Repo, ids: readonly string[]): string[] {
    const out: string[] = [];
    for (const id of ids) {
      if (id === main.id || out.includes(id)) continue;
      const r = this.store.getRepo(id);
      if (!r || r.projectId !== main.projectId) throw new Error("That location isn't in this session's project");
      out.push(id);
    }
    return out;
  }

  /** Changes a session's other locations; the agent sees them when the session next opens. */
  setLocations(sessionId: string, repoIds: string[]): Session {
    const session = this.require(sessionId);
    const main = this.store.getRepo(session.repoId);
    if (!main) throw new Error("This session's main location was removed");
    const next = this.checkLocations(main, repoIds);
    if (JSON.stringify(next) !== JSON.stringify(session.locations)) this.update(sessionId, { locations: next });
    return this.require(sessionId);
  }

  /** The session's locations with labels, computers, and whether they are on another computer than the main one. */
  private sessionLocations(session: Session) {
    const main = this.store.getRepo(session.repoId);
    if (!main) return null;
    const extras = session.locations.map((id) => this.store.getRepo(id)).filter((r): r is Repo => r !== undefined);
    const labels = locationLabels([main, ...extras].map((r) => ({ repoId: r.id, name: r.name, computer: this.store.getHost(r.hostId)?.name ?? r.hostId })));
    const computer = (hostId: string) => {
      const h = this.store.getHost(hostId);
      return h?.kind === "local" ? os.hostname() : (h?.name ?? hostId);
    };
    const others: (SessionLocation & { hostId: string })[] = extras.map((r) => ({
      repoId: r.id,
      label: labels.get(r.id)!,
      computer: computer(r.hostId),
      path: r.path,
      kind: r.kind,
      remote: r.hostId !== main.hostId,
      hostId: r.hostId,
    }));
    return { main, mainLabel: labels.get(main.id)!, mainComputer: computer(main.hostId), others };
  }

  private locationsText(session: Session): string | null {
    const l = this.sessionLocations(session);
    if (!l?.others.length) return null;
    const strip = ({ hostId: _h, ...rest }: SessionLocation & { hostId: string }): SessionLocation => rest;
    return locationContext({ label: l.mainLabel, computer: l.mainComputer, path: l.main.path }, l.others.map(strip));
  }

  /** A location tool call from the session working in `cwd` on `hostId`: run it on the computer holding that location. */
  async locationTool(hostId: string, cwd: string, tool: LocationToolName, input: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const session = this.sessionAt(hostId, cwd);
    if (!session) return { text: "No projAI session works in this folder, so it has no other locations", isError: true };
    const l = this.sessionLocations(session);
    const label = typeof input.location === "string" ? input.location : "";
    const loc = l?.others.find((o) => o.label === label);
    if (!loc) {
      const names = l?.others.map((o) => o.label) ?? [];
      return { text: `"${label}" isn't one of this session's other locations${names.length ? ` (${names.join(", ")})` : " (it has none)"}`, isError: true };
    }
    try {
      const peer = await this.hosts.peer(loc.hostId);
      return await peer.call("location.tool", { root: loc.path, tool, input }, { timeoutMs: 660_000 });
    } catch (err) {
      return { text: `Couldn't reach ${loc.computer}: ${errorText(err)}`, isError: true };
    }
  }

  // ---- the plugin asks --------------------------------------------------------------------------------

  /** The projAI session working in `cwd` on a computer: the most recently active one there. */
  sessionAt(hostId: string, cwd: string): Session | null {
    const platform = this.store.getHost(hostId)?.platform ?? null;
    const candidates = this.store.listSessions().filter((s) => {
      const repo = this.store.getRepo(s.repoId);
      return repo?.hostId === hostId && locationOf([{ hostId, path: s.agentCwd ?? repo.path }], hostId, cwd, platform) !== null;
    });
    const rank = (s: Session) => (s.status === "running" || s.status === "awaiting-approval" ? 3 : s.status === "idle" ? 2 : s.status === "starting" ? 1 : 0);
    return candidates.sort((a, b) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
  }

  /** Whether `cwd` on a computer is in one of projAI's locations. */
  inProject(hostId: string, cwd: string): boolean {
    return this.locationAt(hostId, cwd) !== null;
  }

  private locationAt(hostId: string, cwd: string): Repo | null {
    const platform = this.store.getHost(hostId)?.platform ?? null;
    return locationOf(this.store.listRepos().filter((r) => !r.archived), hostId, cwd, platform);
  }

  /** A Claude session starts: which projAI session it is (claiming or adopting it), and what to tell Claude. */
  context(hostId: string, agentSessionId: string, cwd: string): string | null {
    if (this.closed || !agentSessionId) return null;
    const session = this.resolve(hostId, agentSessionId, cwd);
    if (!session) return null;
    const project = this.store.getProject(session.projectId);
    const parts = [`This is the projAI session "${session.title}" in the project "${project?.name ?? "?"}".`];
    const where = this.locationsText(session);
    if (where) {
      parts.push(where);
      if (this.sessionLocations(session)?.others.some((o) => o.remote)) {
        parts.push("Work in the locations on other computers with the projai MCP tools (list_files, read_file, search_files, write_file, edit_file, run_command), giving the location's label.");
      }
    }
    const items = this.workItemContext(session.id);
    if (items) parts.push(items);
    return parts.length > 1 ? parts.join("\n\n") : null;
  }

  // ---- hook events ---------------------------------------------------------------------------------

  /** What Claude's hooks reported on a computer, oldest first. */
  onHookEvents(hostId: string, events: HookEvent[]) {
    if (this.closed) return;
    for (const e of events) {
      try {
        this.onHookEvent(hostId, e);
      } catch (err) {
        this.log(`[hooks] ${e.hook} for ${e.sessionId.slice(0, 8)}: ${errorText(err)}`);
      }
    }
  }

  private onHookEvent(hostId: string, e: HookEvent) {
    // A session that ended before projAI heard of it isn't worth adding.
    const session = this.resolve(hostId, e.sessionId, e.cwd, e.hook !== "SessionEnd");
    if (!session) return;
    const id = session.id;
    const effect = hookEffect(e);
    if (effect.record === "user" && e.prompt?.trim()) {
      const first = !this.store.listEvents(id).some((x) => x.event.kind === "user");
      this.record(id, { kind: "user", text: e.prompt }, e.ts);
      if (first && !session.renamed) this.update(id, { title: titleFrom(e.prompt) });
      // Writing to a completed session picks it back up.
      if (session.completedAt) this.update(id, { completedAt: null });
    }
    if (effect.record === "turn_end") this.record(id, { kind: "turn_end", stopReason: "end_turn" }, e.ts);
    if (effect.status && effect.status !== this.require(id).status) this.update(id, { status: effect.status, error: null });
    const fresh = Date.now() - Date.parse(e.ts) < FRESH_MS;
    if (effect.notify && fresh) {
      const what = effect.notify === "done" ? "Finished its turn" : e.message || (effect.notify === "approval" ? "Claude needs your permission" : "Claude has a question");
      this.onAttention(this.require(id), what, effect.notify);
    }
  }

  /**
   * The projAI session a Claude session is: known by its id, else one projAI opened in that folder (claimed now),
   * else (with `adopt`) a new session of the project whose location holds the folder.
   */
  private resolve(hostId: string, agentSessionId: string, cwd: string, adopt = true): Session | null {
    const known = this.store.listSessions().find((s) => s.agent === "claude" && s.agentSessionId === agentSessionId);
    if (known) return known;
    const platform = this.store.getHost(hostId)?.platform ?? null;
    const now = Date.now();
    this.claims = this.claims.filter((c) => now - c.at < CLAIM_MS && this.store.getSession(c.sessionId));
    const claim = this.claims.find((c) => c.hostId === hostId && locationOf([c], hostId, cwd, platform));
    // The folder Claude reported, kept when it isn't the location itself (a worktree the app made in it).
    const ownCwd = (repo: Repo | undefined) => (repo && cwd !== repo.path ? cwd : null);
    if (claim) {
      this.claims = this.claims.filter((c) => c !== claim);
      const s = this.require(claim.sessionId);
      this.update(s.id, { agentSessionId, agentCwd: ownCwd(this.store.getRepo(s.repoId)) ?? s.agentCwd });
      this.log(`[session ${s.id.slice(0, 8)}] is Claude Code session ${agentSessionId.slice(0, 8)}`);
      return this.require(s.id);
    }
    if (!adopt) return null;
    const repo = this.locationAt(hostId, cwd);
    if (!repo) return null;
    const created = this.store.createSession({ projectId: repo.projectId, repoId: repo.id, agent: "claude", title: "Claude Code session" });
    this.update(created.id, { agentSessionId, agentCwd: ownCwd(repo) });
    this.log(`[session ${created.id.slice(0, 8)}] added Claude Code session ${agentSessionId.slice(0, 8)} started in ${cwd}`);
    return this.require(created.id);
  }

  // ---- the rest ---------------------------------------------------------------------------------------

  async remove(sessionId: string) {
    this.claims = this.claims.filter((c) => c.sessionId !== sessionId);
    this.store.removeSession(sessionId);
    this.changed();
  }

  rename(sessionId: string, title: string) {
    this.require(sessionId);
    this.update(sessionId, { title: title.trim(), renamed: true });
  }

  setPinned(sessionId: string, pinned: boolean) {
    const s = this.require(sessionId);
    if (pinned && s.completedAt) throw new Error("Reopen this session before pinning it");
    if (pinned === (s.pinnedAt !== null)) return;
    this.update(sessionId, { pinnedAt: pinned ? new Date().toISOString() : null });
  }

  /** Complete: done with it. It leaves the pinned list. */
  async setCompleted(sessionId: string, completed: boolean) {
    const s = this.require(sessionId);
    if (!completed) {
      if (s.completedAt) this.update(sessionId, { completedAt: null });
      return;
    }
    if (s.completedAt) return;
    if (s.status === "running" || s.status === "awaiting-approval") {
      throw new Error("The agent is still working. Wait for it to finish before marking the session complete.");
    }
    this.update(sessionId, { completedAt: new Date().toISOString(), pinnedAt: null });
  }

  transcript(sessionId: string): StoredEvent[] {
    this.require(sessionId);
    return this.store.listEvents(sessionId);
  }

  /** Stop handling events; called before the store closes. */
  shutdown() {
    this.closed = true;
    if (this.flushTimer) clearTimeout(this.flushTimer);
  }

  private record(sessionId: string, event: SessionEvent, at?: string) {
    const stored = this.store.appendEvent(sessionId, event, at);
    let box = this.outbox.get(sessionId);
    if (!box) this.outbox.set(sessionId, (box = new Map()));
    box.set(stored.seq, stored);
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = null;
      for (const [id, events] of this.outbox) this.pushEvents(id, [...events.values()]);
      this.outbox.clear();
    }, PUSH_DEBOUNCE_MS);
  }

  private update(sessionId: string, patch: SessionPatch) {
    this.store.updateSession(sessionId, patch);
    this.changed();
  }

  private require(sessionId: string): Session {
    const s = this.store.getSession(sessionId);
    if (!s) throw new Error("No such session");
    return s;
  }
}

function titleFrom(text: string): string {
  const line = text.trim().split(/\r?\n/)[0] ?? "";
  return line.length > 60 ? `${line.slice(0, 57)}…` : line || "Untitled session";
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
