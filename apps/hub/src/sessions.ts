import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  AGENTS,
  isChat,
  claudeAppReaches,
  claudeNewLink,
  claudeResumeLink,
  claudeSshNewLink,
  hookEffect,
  knowsSessionIds,
  locationOf,
  skillSlug,
  skillsContext,
  type AgentKind,
  type ClaudeHistorySession,
  type Host,
  type HookEvent,
  type Repo,
  type Session,
  type SessionEvent,
  type StoredEvent,
} from "@projai/contracts";
import type { HostManager } from "./hostManager.ts";
import { LOCAL_HOST_ID as LOCAL_HOST, type SessionPatch, type Store } from "./store.ts";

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
 * organizes them (project, location, issues, worktrees), opens them, and follows Claude's through the hooks of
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
    /** Where chats get their folders, on the hub's computer (`<dataDir>/chats`). */
    private chatsDir: string | null = null,
  ) {}

  // ---- commands from the UI -------------------------------------------------

  /** A new session in a location; `open` starts it in its agent. */
  create(repoId: string, agent: AgentKind): Session {
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new Error("No such repo");
    const session = this.store.createSession({ projectId: repo.projectId, repoId, agent, title: `New ${AGENTS[agent].label} session` });
    this.changed();
    return session;
  }

  /**
   * A new chat: no project, no location. It works on this computer in a new folder of its own, so one chat's files
   * don't end up in the next; `open` starts it in its agent.
   */
  createChat(agent: AgentKind): Session {
    if (!this.chatsDir) throw new Error("Chats aren't available here");
    const id = randomUUID();
    const dir = path.join(this.chatsDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const session = this.store.createSession({ id, projectId: null, repoId: null, agentCwd: dir, agent, title: `New ${AGENTS[agent].label} chat` });
    this.log(`[session ${id.slice(0, 8)}] new chat in ${dir}`);
    this.changed();
    return session;
  }

  /**
   * Where a session works: its location's computer and folder, or for a chat this computer and its own folder.
   * `home` is the folder a session starts in again when its earlier conversation is gone. Throws when it's gone.
   */
  private place(session: Session): { hostId: string; host: Host; home: string; name: string } {
    if (isChat(session)) {
      const host = this.store.getHost(LOCAL_HOST);
      if (!host || !session.agentCwd) throw new Error("This chat's folder is unknown");
      // Recreated if it was cleaned away: the agent needs a folder to start in.
      fs.mkdirSync(session.agentCwd, { recursive: true });
      return { hostId: LOCAL_HOST, host, home: session.agentCwd, name: "chat" };
    }
    const repo = session.repoId ? this.store.getRepo(session.repoId) : undefined;
    if (!repo || repo.archived) throw new Error("This session's location was removed");
    const host = this.store.getHost(repo.hostId);
    if (!host) throw new Error("This session's computer was removed");
    return { hostId: repo.hostId, host, home: repo.path, name: repo.name };
  }

  /**
   * Opens the session in its agent. Claude opens in its desktop app (unless you ask for the terminal): on this
   * computer, or on another one over the app's own SSH connection (not Windows); the session is claimed when Claude
   * reports it (through that computer's hostd). Everything else runs the agent's CLI in a terminal.
   * A Claude conversation that ran before is continued: in the app by the app's own id; in the terminal when the app
   * doesn't have it (started in a terminal, or removed from the app); and started afresh when it no longer exists.
   */
  async open(sessionId: string, where?: "app" | "terminal", prompt?: string): Promise<{ command: string; note: string | null }> {
    if (!this.launcher) throw new Error("Sessions can only be opened on the computer running projAI");
    let session = this.require(sessionId);
    const place = this.place(session);
    const { host } = place;
    let cwd = session.agentCwd ?? place.home;
    let inApp = session.agent === "claude" && claudeAppReaches(host) && (where ?? this.store.getHubSettings().claudeOpenIn) === "app";
    let note: string | null = null;
    let appId: string | null = null;
    if (session.agent === "claude" && session.agentSessionId) {
      appId = inApp ? (this.launcher.appSessionFor?.(session.agentSessionId) ?? null) : null;
      if (!appId && !(await this.conversationExists(place.hostId, cwd, session.agentSessionId))) {
        note = "The earlier conversation no longer exists in Claude (it was deleted there), so a new one starts.";
        // A chat keeps its folder.
        this.update(sessionId, { agentSessionId: null, agentCwd: isChat(session) ? place.home : null });
        session = this.require(sessionId);
        cwd = place.home;
      } else if (inApp && !appId) {
        inApp = false;
        note = "Claude's app doesn't have this conversation (it was started in a terminal, or removed from the app), so it continues in your terminal.";
      }
    }
    // Other computers: a new session opens in the app over its own SSH connection, if the link can carry the folder.
    let link: string | null = null;
    if (inApp) {
      link = appId ? claudeResumeLink(appId) : host.kind === "local" ? claudeNewLink(cwd, prompt) : claudeSshNewLink(host.sshTarget ?? "", cwd, prompt);
      if (!link) {
        inApp = false;
        note = `${note ? `${note} ` : ""}Claude's app can't open this folder over SSH (its path has quotes, backslashes or too many spaces), so it opens in your terminal.`;
      }
    }
    let command: string;
    if (inApp && link) {
      command = await this.launcher.openUrl(link);
      if (!session.agentSessionId) {
        this.claims = this.claims.filter((c) => c.sessionId !== sessionId);
        this.claims.push({ sessionId, hostId: place.hostId, path: cwd, at: Date.now() });
      }
    } else {
      // A session id chosen here, so the same conversation can be continued later.
      const resume = session.agentSessionId !== null;
      if (!resume && knowsSessionIds(session.agent)) {
        this.update(sessionId, { agentSessionId: randomUUID() });
        session = this.require(sessionId);
      }
      const peer = await this.hosts.peer(place.hostId);
      const { argv } = await peer.call("native.prepare", {
        agent: session.agent,
        cwd,
        sessionId: session.agentSessionId,
        resume,
        rules: session.agent === "grok" ? await this.rulesFor(session) : null,
        prompt: prompt?.trim() || null,
      });
      const title = `${session.title} · ${place.name}${host.kind === "local" ? "" : ` on ${host.name}`}`;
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

  /** Grok: the shared skills and the session's issue, as rules. */
  private async rulesFor(session: Session): Promise<string | null> {
    const parts: string[] = [];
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
    if (s.agent !== "claude" || !s.agentSessionId) return null;
    let place: ReturnType<SessionManager["place"]>;
    try {
      place = this.place(s);
    } catch {
      return null;
    }
    const { events } = await (await this.hosts.peer(place.hostId)).call(
      "claude.history",
      { cwd: s.agentCwd ?? place.home, sessionId: s.agentSessionId },
      { timeoutMs: 120_000 },
    );
    const ts = s.updatedAt;
    return events.map((event, i) => ({ seq: i + 1, ts, event }));
  }

  // ---- the plugin asks --------------------------------------------------------------------------------

  /** The projAI session working in `cwd` on a computer: the most recently active one there. */
  sessionAt(hostId: string, cwd: string): Session | null {
    // A chat's folder is the chat's alone, even inside a project's folder (a "Home" location of ~).
    const chat = this.chatAt(hostId, cwd);
    if (chat) return chat;
    const platform = this.store.getHost(hostId)?.platform ?? null;
    const candidates = this.store.listSessions().filter((s) => {
      const repo = s.repoId ? this.store.getRepo(s.repoId) : undefined;
      return repo?.hostId === hostId && locationOf([{ hostId, path: s.agentCwd ?? repo.path }], hostId, cwd, platform) !== null;
    });
    const rank = (s: Session) => (s.status === "running" || s.status === "awaiting-approval" ? 3 : s.status === "idle" ? 2 : s.status === "starting" ? 1 : 0);
    return candidates.sort((a, b) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
  }

  /** Whether `cwd` on a computer is in one of projAI's locations (a chat's folder never is: chats have no project). */
  inProject(hostId: string, cwd: string): boolean {
    return !this.inChats(hostId, cwd) && this.locationAt(hostId, cwd) !== null;
  }

  /** Whether `cwd` is in the folder that holds the chats' folders (on this computer). */
  private inChats(hostId: string, cwd: string): boolean {
    if (hostId !== LOCAL_HOST || !this.chatsDir) return false;
    return locationOf([{ hostId, path: this.chatsDir }], hostId, cwd, this.store.getHost(hostId)?.platform ?? null) !== null;
  }

  /** The chat whose folder holds `cwd` (chats are on this computer). */
  private chatAt(hostId: string, cwd: string): Session | null {
    if (hostId !== LOCAL_HOST) return null;
    const platform = this.store.getHost(hostId)?.platform ?? null;
    const chats = this.store.listSessions().flatMap((s) => (isChat(s) && s.agentCwd ? [{ hostId, path: s.agentCwd, session: s }] : []));
    return locationOf(chats, hostId, cwd, platform)?.session ?? null;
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
    // Only worth saying when there is an issue: the project alone tells Claude nothing it can use.
    const items = this.workItemContext(session.id);
    if (!items) return null;
    const project = session.projectId ? this.store.getProject(session.projectId) : undefined;
    return `This is the projAI session "${session.title}" in the project "${project?.name ?? "?"}".\n\n${items}`;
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
   * else (with `adopt`) the chat whose folder it is (a new conversation there, e.g. after /clear, is the same chat),
   * else a new session of the project whose location holds the folder.
   */
  private resolve(hostId: string, agentSessionId: string, cwd: string, adopt = true): Session | null {
    const known = this.store.listSessions().find((s) => s.agent === "claude" && s.agentSessionId === agentSessionId);
    if (known) return known;
    const platform = this.store.getHost(hostId)?.platform ?? null;
    const now = Date.now();
    this.claims = this.claims.filter((c) => now - c.at < CLAIM_MS && this.store.getSession(c.sessionId));
    // The deepest folder wins: a chat's (in projAI's data folder) over a session opened in ~ at the same time.
    const claim = locationOf(this.claims, hostId, cwd, platform);
    // The folder Claude reported, kept when it isn't the location itself (a worktree the app made in it).
    const ownCwd = (repo: Repo | undefined) => (repo && cwd !== repo.path ? cwd : null);
    if (claim) {
      this.claims = this.claims.filter((c) => c !== claim);
      const s = this.require(claim.sessionId);
      // A chat keeps its own folder.
      const agentCwd = isChat(s) ? s.agentCwd : (ownCwd(s.repoId ? this.store.getRepo(s.repoId) : undefined) ?? s.agentCwd);
      this.update(s.id, { agentSessionId, agentCwd });
      this.log(`[session ${s.id.slice(0, 8)}] is Claude Code session ${agentSessionId.slice(0, 8)}`);
      return this.require(s.id);
    }
    if (!adopt) return null;
    const chat = this.chatAt(hostId, cwd);
    if (chat?.agent === "claude") {
      this.update(chat.id, { agentSessionId });
      this.log(`[session ${chat.id.slice(0, 8)}] chat continues as Claude Code session ${agentSessionId.slice(0, 8)}`);
      return this.require(chat.id);
    }
    // Nothing else is adopted in the chats' folder (a chat removed from projAI, or another agent's chat).
    if (this.inChats(hostId, cwd)) return null;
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
    const s = this.store.getSession(sessionId);
    this.store.removeSession(sessionId);
    // A chat's folder is projAI's own (under its data folder): it goes with the chat.
    if (s && isChat(s) && s.agentCwd && this.chatsDir && path.dirname(s.agentCwd) === this.chatsDir) {
      fs.rmSync(s.agentCwd, { recursive: true, force: true });
    }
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
