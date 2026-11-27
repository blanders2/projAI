import { randomUUID } from "node:crypto";
import os from "node:os";
import {
  AGENTS,
  HostdNotifications,
  SessionControls,
  SessionUsage,
  canCoalesce,
  coalesce,
  joinLocationPath,
  locationContext,
  locationLabels,
  parseMentions,
  planRewind,
  splitLocationMention,
  type AgentKind,
  type AgentLocations,
  type LocationToolName,
  type ReadMention,
  type SkillBundle,
  type Repo,
  type SessionLocation,
  type ArtifactCommand,
  type Attachment,
  type ClaudeHistorySession,
  type QuestionAnswers,
  type Session,
  type SessionEvent,
  type StoredEvent,
} from "@projai/contracts";
import type { AttachmentStore } from "./attachments.ts";
import type { HostManager } from "./hostManager.ts";
import type { SessionPatch, Store } from "./store.ts";

export type AttentionKind = "approval" | "question" | "done" | "failed";

const START_TIMEOUT_MS = 3 * 60_000; // npx-based adapters can download on first run
const PUSH_DEBOUNCE_MS = 30;

/**
 * Owns agent sessions: starts agents on the repo's host through hostd,
 * records everything they say as transcript events, and pushes changes to
 * the UI. A session's agent is "live" while its hostd process runs it.
 */
export class SessionManager {
  /** sessionId -> hostId, for sessions whose agent process is running. */
  private live = new Map<string, string>();
  /** sessionId -> hostId while agent.start is in flight; agents may already send updates (e.g. their commands). */
  private starting = new Map<string, string>();
  /** Sessions being stopped on purpose, so their exit is not reported as a crash. */
  private stopping = new Set<string>();
  /** Sessions with one of your messages on its way (agent.prompt in flight). */
  private prompting = new Set<string>();
  private lastEvent = new Map<string, StoredEvent>();
  private outbox = new Map<string, Map<number, StoredEvent>>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set when the hub is shutting down: late agent events must not touch the closed store. */
  private closed = false;

  constructor(
    private store: Store,
    private hosts: HostManager,
    private changed: () => void,
    private pushEvents: (sessionId: string, events: StoredEvent[]) => void,
    private log: (msg: string) => void,
    /**
     * Something worth a notification: an agent asks for approval or a question, finishes a turn, or fails.
     * The hub decides from Settings whether to send it.
     */
    private onApprovalNeeded: (session: Session, what: string, kind: AttentionKind) => void = () => {},
    private attachments: AttachmentStore | null = null,
    /** The session is associated with a work item: its agent gets the work-item tools. */
    private hasWorkItems: (sessionId: string) => boolean = () => false,
    /** What @-mentioned artifacts turn into for agents (from the artifact rules). */
    private mentionExports: () => { patterns: string[]; command: ArtifactCommand }[] = () => [],
    /** Skills from Settings → Skills for agents that start, and what couldn't be included. */
    private skills: () => Promise<{ bundle: SkillBundle | null; problems: string[] }> = async () => ({ bundle: null, problems: [] }),
  ) {
    // No agent survives a hub restart: questions and permission prompts left open can no longer be answered.
    for (const session of store.listSessions()) this.resolveOpenPermissions(session.id);
  }

  // ---- commands from the UI -------------------------------------------------

  async create(repoId: string, agent: AgentKind, locations: string[] = []): Promise<Session> {
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new Error("No such repo");
    const extra = this.checkLocations(repo, agent, locations);
    const session = this.store.createSession({
      projectId: repo.projectId,
      repoId,
      agent,
      title: `New ${AGENTS[agent].label} session`,
      locations: extra,
    });
    this.changed();
    await this.startAgent(session, null);
    return this.store.getSession(session.id)!;
  }

  /**
   * Sends now. While the agent is busy, a Claude session takes the message into the running turn (steering); other
   * agents, or `queue`, keep it in the queue until the current turn ends.
   */
  async prompt(sessionId: string, text: string, attachments: Attachment[] = [], queue = false): Promise<{ queued: boolean; steered?: boolean }> {
    const session = this.require(sessionId);
    if (attachments.length && !session.acceptsImages) throw new Error(`${AGENTS[session.agent].label} doesn't accept images`);
    if (!queue && this.canSteer(session)) {
      await this.steer(sessionId, text, attachments);
      return { queued: false, steered: true };
    }
    if (session.status === "running" || session.status === "awaiting-approval" || session.status === "starting") {
      const item = { id: randomUUID(), text, ...(attachments.length ? { attachments } : {}) };
      this.update(sessionId, { queue: [...session.queue, item] });
      return { queued: true };
    }
    await this.sendNow(sessionId, text, attachments);
    return { queued: false };
  }

  /** Claude Code conversations saved on the repo's machine, newest first, marking ones already in projAI. */
  async claudeHistory(repoId: string): Promise<ClaudeHistorySession[]> {
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new Error("No such repo");
    const { sessions } = await (await this.hosts.peer(repo.hostId)).call("claude.sessions", { cwd: repo.path });
    const known = new Map(
      this.store
        .listSessions()
        .filter((s) => s.agent === "claude" && s.repoId === repoId && s.acpSessionId)
        .map((s) => [s.acpSessionId!, s.id]),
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

  /**
   * Brings a Claude Code conversation (e.g. from the terminal) into projAI with its history. The session starts
   * stopped; the next message resumes that same Claude session. Already imported: returns the existing session.
   */
  async importClaude(repoId: string, claudeSessionId: string): Promise<Session> {
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new Error("No such repo");
    const existing = this.store.listSessions().find((s) => s.agent === "claude" && s.repoId === repoId && s.acpSessionId === claudeSessionId);
    if (existing) return existing;
    const peer = await this.hosts.peer(repo.hostId);
    const [{ sessions }, { events }] = await Promise.all([
      peer.call("claude.sessions", { cwd: repo.path }),
      peer.call("claude.history", { cwd: repo.path, sessionId: claudeSessionId }, { timeoutMs: 120_000 }),
    ]);
    const info = sessions.find((s) => s.sessionId === claudeSessionId);
    const title = info?.title ? (info.title.length > 60 ? `${info.title.slice(0, 57)}…` : info.title) : "Claude Code session";
    const session = this.store.createSession({ projectId: repo.projectId, repoId, agent: "claude", title });
    this.store.updateSession(session.id, { status: "stopped", acpSessionId: claudeSessionId, canResume: true, acceptsImages: true });
    for (const event of events) this.record(session.id, event);
    this.record(session.id, { kind: "notice", message: "Opened from Claude Code. Send a message to continue this conversation here." });
    this.changed();
    this.log(`[session ${session.id.slice(0, 8)}] imported Claude Code session ${claudeSessionId.slice(0, 8)} (${events.length} events)`);
    return this.require(session.id);
  }

  // ---- several locations (roadmap 14) -----------------------------------------------

  /** Valid other locations for a session in `main`: same project, not the main one, no repeats, in order. */
  private checkLocations(main: Repo, agent: AgentKind, ids: readonly string[]): string[] {
    const out: string[] = [];
    for (const id of ids) {
      if (id === main.id || out.includes(id)) continue;
      const r = this.store.getRepo(id);
      if (!r || r.projectId !== main.projectId) throw new Error("That location isn't in this session's project");
      if (r.hostId !== main.hostId && agent !== "claude") {
        throw new Error(`Locations on other computers need Claude Code for now; ${AGENTS[agent].label} can only add locations on its own computer`);
      }
      out.push(id);
    }
    return out;
  }

  /**
   * Changes a session's other locations. Not during a turn; a running agent is stopped (it resumes with them at
   * the next message), so agents that can't resume can only change them while stopped.
   */
  async setLocations(sessionId: string, repoIds: string[]): Promise<Session> {
    const session = this.require(sessionId);
    const main = this.store.getRepo(session.repoId);
    if (!main) throw new Error("This session's main location was removed");
    const next = this.checkLocations(main, session.agent, repoIds);
    if (JSON.stringify(next) === JSON.stringify(session.locations)) return session;
    if (session.status === "running" || session.status === "awaiting-approval" || session.status === "starting") {
      throw new Error("The agent is working. Change the locations between turns, or stop it first.");
    }
    if (this.live.has(sessionId)) {
      if (!session.canResume) {
        throw new Error(`${AGENTS[session.agent].label} can't resume a conversation, so stop this session before changing its locations (or start a new one).`);
      }
      await this.stop(sessionId);
    }
    const name = (id: string) => {
      const r = this.store.getRepo(id);
      const h = r ? this.store.getHost(r.hostId) : undefined;
      return r ? `${r.name} (${h?.kind === "local" ? "this computer" : (h?.name ?? "?")})` : id;
    };
    const added = next.filter((id) => !session.locations.includes(id)).map(name);
    const removed = session.locations.filter((id) => !next.includes(id)).map(name);
    this.update(sessionId, { locations: next });
    const parts = [added.length ? `added ${added.join(", ")}` : "", removed.length ? `removed ${removed.join(", ")}` : ""].filter(Boolean);
    this.record(sessionId, { kind: "notice", message: `Locations: ${parts.join("; ")}. The agent picks them up at your next message.` });
    return this.require(sessionId);
  }

  /** What the agent's computer is told about the session's other locations (labels, directories, remote ones). */
  private sessionLocations(session: Session) {
    const main = this.store.getRepo(session.repoId);
    if (!main) return null;
    const extras = session.locations.map((id) => this.store.getRepo(id)).filter((r): r is Repo => r !== undefined);
    // Labels use the stored names, as the UI does; the agent is told real computer names (the hub's own by hostname).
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

  private agentLocations(session: Session): AgentLocations | null {
    const l = this.sessionLocations(session);
    if (!l || !l.others.length) return null;
    const strip = ({ hostId: _h, ...rest }: SessionLocation & { hostId: string }): SessionLocation => rest;
    return {
      directories: l.others.filter((o) => !o.remote).map((o) => o.path),
      remote: l.others.filter((o) => o.remote).map(strip),
      context: locationContext({ label: l.mainLabel, computer: l.mainComputer, path: l.main.path }, l.others.map(strip)),
    };
  }

  /** A location tool call from the session's agent: run it on the computer that holds that location. */
  async locationTool(sessionId: string, tool: LocationToolName, input: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const session = this.store.getSession(sessionId);
    if (!session) return { text: "This session no longer exists in projAI", isError: true };
    const l = this.sessionLocations(session);
    const label = typeof input.location === "string" ? input.location : "";
    const loc = l?.others.find((o) => o.remote && o.label === label);
    if (!loc) {
      const names = l?.others.filter((o) => o.remote).map((o) => o.label) ?? [];
      return { text: `"${label}" isn't one of this session's locations on other computers${names.length ? ` (${names.join(", ")})` : ""}`, isError: true };
    }
    try {
      const peer = await this.hosts.peer(loc.hostId);
      return await peer.call("location.tool", { root: loc.path, tool, input }, { timeoutMs: 660_000 });
    } catch (err) {
      return { text: `Couldn't reach ${loc.computer}: ${errorText(err)}`, isError: true };
    }
  }

  /**
   * @-mentions in a message: plain paths are read in the main location; `label:path` ones in that location (on
   * this computer by absolute path, on another computer read there and sent along).
   */
  private async splitMentions(session: Session, mentions: string[]): Promise<{ files: string[]; read: ReadMention[] }> {
    const l = this.sessionLocations(session);
    const files: string[] = [];
    const byLoc = new Map<string, { loc: SessionLocation & { hostId: string }; paths: string[] }>();
    for (const m of mentions) {
      const hit = l ? splitLocationMention(m, l.others.map((o) => o.label)) : null;
      const loc = hit ? l!.others.find((o) => o.label === hit.label)! : null;
      if (!hit || !loc) files.push(m);
      else if (!loc.remote) files.push(joinLocationPath(loc.path, hit.path));
      else {
        const entry = byLoc.get(loc.repoId) ?? { loc, paths: [] };
        entry.paths.push(hit.path);
        byLoc.set(loc.repoId, entry);
      }
    }
    const read: ReadMention[] = [];
    for (const { loc, paths } of byLoc.values()) {
      try {
        const peer = await this.hosts.peer(loc.hostId);
        const r = await peer.call("location.mentions", { root: loc.path, paths, exports: this.mentionExports() }, { timeoutMs: 120_000 });
        for (const m of r.mentions) read.push({ ...m, path: `${loc.label}:${m.path}` });
      } catch (err) {
        for (const p of paths) read.push({ path: `${loc.label}:${p}`, abs: p, kind: "skipped", reason: `${loc.computer} couldn't be reached (${errorText(err)})` });
      }
    }
    return { files, read };
  }

  /** Drops a queued message, or (with `send`) sends it now when the agent is free. */
  async dequeue(sessionId: string, id: string, send: boolean) {
    const session = this.require(sessionId);
    const item = session.queue.find((q) => q.id === id);
    if (!item) throw new Error("That message is no longer queued");
    const steer = send && this.canSteer(session);
    if (send && !steer && (session.status === "running" || session.status === "awaiting-approval" || session.status === "starting")) {
      throw new Error("The agent is still working; this message will go out when it finishes");
    }
    const rest = session.queue.filter((q) => q.id !== id);
    if (steer) {
      // Into the running turn; the rest of the queue keeps waiting for it to end.
      this.update(sessionId, { queue: rest });
      await this.steer(sessionId, item.text, item.attachments ?? []);
      return;
    }
    // Sending one by hand resumes the queue: the rest follow after this turn.
    this.update(sessionId, { queue: rest, queuePaused: send ? false : rest.length > 0 && session.queuePaused });
    if (send) await this.sendNow(sessionId, item.text, item.attachments ?? []);
  }

  /** After a turn: send the next queued message, unless the turn was stopped or failed (then pause the queue). */
  private continueQueue(sessionId: string, turnEndedNormally: boolean) {
    const s = this.store.getSession(sessionId);
    if (!s || s.queue.length === 0) return;
    if (!turnEndedNormally) {
      if (!s.queuePaused) this.update(sessionId, { queuePaused: true });
      return;
    }
    if (s.queuePaused || s.status !== "idle") return;
    const [next, ...rest] = s.queue;
    this.update(sessionId, { queue: rest });
    void this.sendNow(sessionId, next!.text, next!.attachments ?? []).catch((err: unknown) => {
      this.record(sessionId, { kind: "error", message: errorText(err) });
      this.update(sessionId, { queuePaused: true });
    });
  }

  /** Claude sessions take messages while they work (a turn of yours or of their own); ACP agents can't. */
  private canSteer(session: Session) {
    return session.agent === "claude" && this.live.has(session.id) && (session.status === "running" || session.status === "awaiting-approval");
  }

  /**
   * Steering: the message goes to Claude now and joins the running turn at its next step. The turn's own end (or,
   * if it ended before Claude read the message, the turn Claude then starts for it) settles the session's status.
   */
  private async steer(sessionId: string, text: string, attachments: Attachment[]) {
    const session = this.require(sessionId);
    const images = attachments.length ? (this.attachments?.read(attachments) ?? []) : [];
    const hostId = this.live.get(sessionId);
    if (!hostId) throw new Error("The agent for this session is no longer running");
    const messageId = randomUUID();
    const { files, read } = await this.splitMentions(session, parseMentions(text));
    await (await this.hosts.peer(hostId)).call("agent.steer", {
      key: sessionId,
      text,
      messageId,
      ...(images.length ? { images } : {}),
      ...(files.length ? { files, exports: this.mentionExports() } : {}),
      ...(read.length ? { mentions: read } : {}),
    });
    this.record(sessionId, { kind: "user", text, messageId, ...(attachments.length ? { attachments } : {}), steered: true });
    this.update(sessionId, { suggestion: null });
  }

  private async sendNow(sessionId: string, text: string, attachments: Attachment[] = []): Promise<void> {
    let session = this.require(sessionId);
    // Read the images first: a missing one fails before anything is recorded or sent.
    const images = attachments.length ? (this.attachments?.read(attachments) ?? []) : [];
    if (session.status === "running" || session.status === "awaiting-approval" || session.status === "starting") {
      throw new Error("The agent is still working. Wait for it to finish, or press Stop.");
    }
    if (!this.live.has(sessionId)) {
      if (!session.acpSessionId || !session.canResume) {
        throw new Error(`This ${AGENTS[session.agent].label} session cannot be resumed. Start a new session.`);
      }
      await this.startAgent(session, session.acpSessionId);
      session = this.require(sessionId);
      if (session.status !== "idle") throw new Error(session.error ?? "Could not resume the session");
    }

    if (!session.renamed && this.store.listEvents(sessionId).every((e) => e.event.kind !== "user")) {
      this.update(sessionId, { title: titleFrom(text) });
    }
    // Writing to a completed session picks it back up.
    if (session.completedAt) this.update(sessionId, { completedAt: null });
    // The message id lets Claude sessions rewind to just before this message later.
    const messageId = randomUUID();
    this.record(sessionId, { kind: "user", text, messageId, ...(attachments.length ? { attachments } : {}) });
    // @-mentioned files are read where they are when the message goes out (other locations included).
    const { files, read } = await this.splitMentions(session, parseMentions(text));
    this.update(sessionId, { status: "running", error: null, suggestion: null });

    const hostId = this.live.get(sessionId)!;
    this.prompting.add(sessionId);
    void this.hosts
      .peer(hostId)
      .then((peer) =>
        peer.call(
          "agent.prompt",
          {
            key: sessionId,
            text,
            messageId,
            ...(images.length ? { images } : {}),
            ...(files.length ? { files, exports: this.mentionExports() } : {}),
            ...(read.length ? { mentions: read } : {}),
          },
          { timeoutMs: 0 },
        ),
      )
      .then(({ stopReason, checkpoint, stats }) => {
        this.prompting.delete(sessionId);
        if (this.closed) return;
        this.record(sessionId, { kind: "turn_end", stopReason, checkpoint: checkpoint ?? null, stats: stats ?? null });
        if (stats?.cost) this.addCost(sessionId, stats.cost.amount, stats.cost.currency);
        if (this.live.has(sessionId)) this.update(sessionId, { status: "idle" });
        const done = this.store.getSession(sessionId);
        // A turn you stopped yourself isn't news.
        if (done && stopReason !== "cancelled") this.onApprovalNeeded(done, "Finished its turn", "done");
        this.continueQueue(sessionId, stopReason !== "cancelled" && this.live.has(sessionId));
      })
      .catch((err: unknown) => {
        this.prompting.delete(sessionId);
        // If the agent died, onExited already recorded why.
        if (this.closed || !this.live.has(sessionId)) return;
        this.record(sessionId, { kind: "error", message: errorText(err) });
        this.update(sessionId, { status: "idle" });
        const failed = this.store.getSession(sessionId);
        if (failed) this.onApprovalNeeded(failed, errorText(err), "failed");
        this.continueQueue(sessionId, false);
      });
  }

  async cancel(sessionId: string) {
    const hostId = this.live.get(sessionId);
    if (!hostId) return;
    await (await this.hosts.peer(hostId)).call("agent.cancel", { key: sessionId });
    this.resolveOpenPermissions(sessionId);
  }

  async respondPermission(sessionId: string, requestId: string, optionId: string | null) {
    const hostId = this.live.get(sessionId);
    if (!hostId) throw new Error("The agent for this session is no longer running");
    await (await this.hosts.peer(hostId)).call("agent.permission", { key: sessionId, requestId, optionId });
    this.record(sessionId, { kind: "permission_resolved", requestId, optionId });
    if (this.require(sessionId).status === "awaiting-approval") this.update(sessionId, { status: "running" });
  }

  async answerQuestion(sessionId: string, requestId: string, answers: QuestionAnswers | null) {
    const hostId = this.live.get(sessionId);
    if (!hostId) throw new Error("The agent for this session is no longer running");
    await (await this.hosts.peer(hostId)).call("agent.answer", { key: sessionId, requestId, answers });
    this.record(sessionId, { kind: "question_resolved", requestId, answers });
    if (this.require(sessionId).status === "awaiting-approval") this.update(sessionId, { status: "running" });
  }

  /**
   * Claude sessions: go back to just before the user message at `seq`. Works out where the kept conversation ends
   * (the checkpoint of the last visible turn before that message, honoring earlier rewinds), runs the rewind on the
   * repo's machine, and records it in the transcript.
   */
  async rewind(
    sessionId: string,
    seq: number,
    conversation: boolean,
    code: boolean,
  ): Promise<{ text: string | null; attachments: Attachment[]; filesChanged: string[] }> {
    let session = this.require(sessionId);
    if (session.agent !== "claude") throw new Error("Rewind is only available for Claude Code sessions");
    if (!conversation && !code) throw new Error("Choose the conversation, the code, or both");
    if (session.status !== "idle" && session.status !== "stopped") throw new Error("Wait for Claude to finish (or stop it) before rewinding");
    const repo = this.store.getRepo(session.repoId);
    if (!repo) throw new Error("This session's repo was removed");

    const plan = planRewind(this.store.listEvents(sessionId), seq, conversation);
    const { messageId, text } = plan;
    // A code-only rewind keeps the conversation, so it doesn't need a fork point.
    const resumeAt = plan.resumeAt;

    if (!this.live.has(sessionId)) {
      if (!session.acpSessionId) throw new Error("This session cannot be resumed");
      await this.startAgent(session, session.acpSessionId);
      session = this.require(sessionId);
      if (session.status !== "idle") throw new Error(session.error ?? "Could not resume the session to rewind it");
    }
    const hostId = this.live.get(sessionId)!;
    this.update(sessionId, { status: "starting" });
    try {
      const r = await (await this.hosts.peer(hostId)).call(
        "agent.rewind",
        { key: sessionId, cwd: repo.path, messageId, resumeAt, conversation, code },
        { timeoutMs: START_TIMEOUT_MS },
      );
      this.record(sessionId, { kind: "rewind", toSeq: seq, conversation, code: code && !r.codeError, filesChanged: r.filesChanged });
      if (r.codeError) this.record(sessionId, { kind: "error", message: `Code was not restored: ${r.codeError}` });
      this.update(sessionId, { status: "idle", acpSessionId: r.acpSessionId });
      return { text: conversation ? text : null, attachments: conversation ? plan.attachments : [], filesChanged: r.filesChanged };
    } catch (err) {
      // A failed conversation rewind may have stopped the old process; the session stays resumable.
      this.update(sessionId, { status: this.live.has(sessionId) ? "idle" : "stopped" });
      throw err;
    }
  }

  async stop(sessionId: string) {
    const hostId = this.live.get(sessionId);
    this.resolveOpenPermissions(sessionId);
    if (hostId) {
      this.stopping.add(sessionId);
      this.live.delete(sessionId);
      await (await this.hosts.peer(hostId)).call("agent.stop", { key: sessionId }).catch(() => {});
    }
    this.update(sessionId, { status: "stopped" });
  }

  async remove(sessionId: string) {
    await this.stop(sessionId).catch(() => {});
    const session = this.store.getSession(sessionId);
    if (session) this.attachments?.removeFor(this.store.listEvents(sessionId), session.queue);
    this.store.removeSession(sessionId);
    this.lastEvent.delete(sessionId);
    this.changed();
  }

  /** Switches the model (or mode) now if the agent runs; either way it is remembered for the next resume. */
  async setControl(sessionId: string, which: "model" | "mode" | "effort", value: string) {
    const session = this.require(sessionId);
    const hostId = this.live.get(sessionId);
    if (hostId) {
      const peer = await this.hosts.peer(hostId);
      if (which === "model") await peer.call("agent.setModel", { key: sessionId, model: value });
      else if (which === "mode") await peer.call("agent.setMode", { key: sessionId, mode: value });
      else await peer.call("agent.setEffort", { key: sessionId, effort: value });
    }
    const current = this.require(sessionId).controls ?? session.controls;
    if (current) this.update(sessionId, { controls: { ...current, [which]: value } });
  }

  /** Claude sessions: the MCP servers Claude Code has loaded, optionally after reconnecting or toggling one. */
  async mcp(sessionId: string, action?: { server: string; action: "reconnect" | "enable" | "disable" }) {
    const session = this.require(sessionId);
    if (session.agent !== "claude") throw new Error("MCP server status is only available for Claude Code sessions");
    const hostId = this.live.get(sessionId);
    if (!hostId) throw new Error("Claude Code isn't running for this session. Send a message to start it, then check again.");
    const peer = await this.hosts.peer(hostId);
    const r = action
      ? await peer.call("agent.mcpAction", { key: sessionId, ...action }, { timeoutMs: 60_000 })
      : await peer.call("agent.mcpStatus", { key: sessionId });
    return r.servers;
  }

  /** A session's work items changed: switch its running agent's work-item tools on or off (Claude). */
  async syncWorkItemTools(sessionId: string) {
    const hostId = this.live.get(sessionId);
    const session = this.store.getSession(sessionId);
    if (!hostId || session?.agent !== "claude") return;
    try {
      await (await this.hosts.peer(hostId)).call("agent.setWorkItemTools", { key: sessionId, enabled: this.hasWorkItems(sessionId) });
    } catch (err) {
      this.log(`[session ${sessionId.slice(0, 8)}] could not update work-item tools: ${errorText(err)}`);
    }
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

  /** Complete: done with it. Its idle agent is ended (it stays resumable) and it leaves the pinned list. */
  async setCompleted(sessionId: string, completed: boolean) {
    const s = this.require(sessionId);
    if (!completed) {
      if (s.completedAt) this.update(sessionId, { completedAt: null });
      return;
    }
    if (s.completedAt) return;
    if (s.status === "running" || s.status === "awaiting-approval" || s.status === "starting") {
      throw new Error("The agent is still working. Wait for it to finish, or stop it, before marking the session complete.");
    }
    if (this.live.has(sessionId)) await this.stop(sessionId);
    this.update(sessionId, { completedAt: new Date().toISOString(), pinnedAt: null });
  }

  transcript(sessionId: string): StoredEvent[] {
    this.require(sessionId);
    return this.store.listEvents(sessionId);
  }

  // ---- notifications from hostd ----------------------------------------------

  /** Stop handling agent events; called before the store closes. */
  shutdown() {
    this.closed = true;
    if (this.flushTimer) clearTimeout(this.flushTimer);
  }

  onHostNotification(hostId: string, method: string, params: unknown) {
    if (this.closed) return;
    if (method === "agent.update") {
      const p = HostdNotifications["agent.update"].safeParse(params);
      if (!p.success || p.data.replay) return;
      if ((this.live.get(p.data.key) ?? this.starting.get(p.data.key)) !== hostId) return;
      const { key, update } = p.data;
      if (
        update.sessionUpdate === "session_info_update" &&
        typeof update.title === "string" &&
        update.title.trim() &&
        !this.store.getSession(key)?.renamed
      ) {
        this.update(key, { title: update.title.trim() });
      }
      // Context / cost / rate limits go on the session, not in the transcript.
      if (update.sessionUpdate === "usage_update") {
        const cost = update.cost as { amount?: unknown; currency?: unknown } | null | undefined;
        this.patchUsage(key, {
          contextUsed: typeof update.used === "number" ? update.used : undefined,
          contextSize: typeof update.size === "number" ? update.size : undefined,
          // ACP agents report a running total for the session.
          ...(cost && typeof cost.amount === "number" ? { cost: { amount: cost.amount, currency: String(cost.currency ?? "USD") } } : {}),
        });
        return;
      }
      if (update.sessionUpdate === "rate_limit_update") {
        const r = SessionUsage.shape.rateLimit.unwrap().safeParse(update.rateLimit);
        if (r.success) this.patchUsage(key, { rateLimit: r.data });
        return;
      }
      // The agent switched model or mode itself (e.g. Claude entering plan mode): keep the pickers in sync.
      if (update.sessionUpdate === "controls_update") {
        const c = SessionControls.safeParse(update.controls);
        if (c.success) this.update(key, { controls: c.data });
        return;
      }
      // Claude's guess at your next message: offered in the message box, not part of the conversation.
      if (update.sessionUpdate === "prompt_suggestion") {
        const text = typeof update.suggestion === "string" ? update.suggestion.trim() : "";
        // Only while waiting for you: a suggestion arriving after you already sent something is stale.
        if (text && this.store.getHubSettings().promptSuggestions && this.store.getSession(key)?.status === "idle") {
          this.update(key, { suggestion: text });
        }
        return;
      }
      this.record(key, { kind: "update", update });
    } else if (method === "agent.permissionRequest") {
      const p = HostdNotifications["agent.permissionRequest"].safeParse(params);
      if (!p.success || !this.store.getSession(p.data.key)) return;
      const { key, requestId, toolCall, options } = p.data;
      this.record(key, { kind: "permission", requestId, toolCall, options });
      this.update(key, { status: "awaiting-approval" });
      const what = typeof toolCall?.title === "string" && toolCall.title ? toolCall.title : "run a tool";
      const session = this.store.getSession(key);
      if (session) this.onApprovalNeeded(session, what, "approval");
    } else if (method === "agent.questionRequest") {
      const p = HostdNotifications["agent.questionRequest"].safeParse(params);
      if (!p.success || !this.store.getSession(p.data.key)) return;
      const { key, requestId, questions } = p.data;
      this.record(key, { kind: "question", requestId, questions });
      this.update(key, { status: "awaiting-approval" });
      const session = this.store.getSession(key);
      if (session) this.onApprovalNeeded(session, questions[0]?.question ?? "Claude has a question", "question");
    } else if (method === "agent.selfTurn") {
      const p = HostdNotifications["agent.selfTurn"].safeParse(params);
      if (p.success) this.onSelfTurn(p.data);
    } else if (method === "agent.exited") {
      const p = HostdNotifications["agent.exited"].safeParse(params);
      if (p.success) this.onExited(p.data.key, p.data.reason);
    }
  }

  /**
   * Claude started or finished a turn by itself (a background command finished, a Monitor event fired). The session
   * is busy meanwhile, so messages you send wait in the queue; when the turn ends it is free again and the queue
   * moves on. While one of your messages is on its way, its own result decides the status instead.
   */
  private onSelfTurn(turn: ReturnType<(typeof HostdNotifications)["agent.selfTurn"]["parse"]>) {
    const { key } = turn;
    const session = this.store.getSession(key);
    if (!session || !this.live.has(key)) return;
    if (turn.state === "started") {
      if (!this.prompting.has(key) && session.status === "idle") this.update(key, { status: "running", suggestion: null });
      return;
    }
    if (turn.error) this.record(key, { kind: "error", message: turn.error });
    else this.record(key, { kind: "turn_end", stopReason: turn.stopReason, checkpoint: turn.checkpoint, stats: turn.stats });
    if (turn.stats?.cost) this.addCost(key, turn.stats.cost.amount, turn.stats.cost.currency);
    if (this.prompting.has(key)) return;
    if (session.status === "running" || session.status === "awaiting-approval") this.update(key, { status: "idle" });
    this.continueQueue(key, !turn.error && turn.stopReason !== "cancelled");
  }

  /** The hostd connection to a host dropped: every agent it ran is gone. */
  onHostDisconnected(hostId: string, reason: string) {
    if (this.closed) return;
    for (const [sessionId, h] of [...this.live]) {
      if (h === hostId) this.onExited(sessionId, `Lost connection to the host (${reason})`);
    }
  }

  // ---- internals ---------------------------------------------------------------

  private onExited(sessionId: string, reason: string) {
    const wasLive = this.live.delete(sessionId);
    const deliberate = this.stopping.delete(sessionId);
    if (!this.store.getSession(sessionId)) return;
    this.resolveOpenPermissions(sessionId);
    if (wasLive && !deliberate) this.record(sessionId, { kind: "error", message: reason });
    this.update(sessionId, { status: "stopped" });
    const s = this.store.getSession(sessionId);
    if (s && wasLive && !deliberate) this.onApprovalNeeded(s, reason, "failed");
    this.continueQueue(sessionId, false);
  }

  private async startAgent(session: Session, loadSessionId: string | null) {
    const repo = this.store.getRepo(session.repoId);
    if (!repo) throw new Error("This session's repo was removed");
    this.update(session.id, { status: "starting", error: null });
    // A new agent: an earlier stop no longer applies.
    this.stopping.delete(session.id);
    this.starting.set(session.id, repo.hostId);
    try {
      const skills = await this.skills().catch((err: unknown) => ({ bundle: null, problems: [`Skills couldn't be gathered: ${errorText(err)}`] }));
      for (const p of skills.problems) this.record(session.id, { kind: "notice", message: p });
      const peer = await this.hosts.peer(repo.hostId);
      const res = await peer.call(
        "agent.start",
        {
          key: session.id,
          agent: session.agent,
          cwd: repo.path,
          loadSessionId,
          // Reapply the model and mode chosen earlier in this session.
          model: session.controls?.model ?? null,
          mode: session.controls?.mode ?? null,
          effort: session.controls?.effort ?? null,
          workItemTools: this.hasWorkItems(session.id),
          locations: this.agentLocations(session),
          skills: skills.bundle,
          promptSuggestions: this.store.getHubSettings().promptSuggestions,
        },
        { timeoutMs: START_TIMEOUT_MS },
      );
      this.live.set(session.id, repo.hostId);
      this.update(session.id, {
        status: "idle",
        acpSessionId: res.acpSessionId,
        agentInfo: res.agentInfo,
        canResume: res.canResume,
        acceptsImages: res.acceptsImages ?? false,
        controls: res.controls ?? null,
      });
      if (loadSessionId) this.record(session.id, { kind: "notice", message: "Resumed the session" });
      this.log(`[session ${session.id.slice(0, 8)}] ${loadSessionId ? "resumed" : "started"} ${res.agentInfo ?? session.agent}`);
    } catch (err) {
      const message = errorText(err);
      this.record(session.id, { kind: "error", message });
      this.update(session.id, { status: loadSessionId ? "stopped" : "error", error: message });
    } finally {
      this.starting.delete(session.id);
    }
  }

  private patchUsage(sessionId: string, patch: Partial<SessionUsage>) {
    const s = this.store.getSession(sessionId);
    if (!s) return;
    const base: SessionUsage = s.usage ?? { contextUsed: null, contextSize: null, cost: null, rateLimit: null };
    const next = { ...base };
    for (const [k, v] of Object.entries(patch) as [keyof SessionUsage, never][]) if (v !== undefined) next[k] = v;
    this.update(sessionId, { usage: next });
  }

  /** Adds one turn's cost to the session total (kept across agent restarts). */
  private addCost(sessionId: string, amount: number, currency: string) {
    const prev = this.store.getSession(sessionId)?.usage?.cost;
    const total = prev && prev.currency === currency ? prev.amount + amount : amount;
    this.patchUsage(sessionId, { cost: { amount: total, currency } });
  }

  private resolveOpenPermissions(sessionId: string) {
    const open = new Set<string>();
    const asked = new Set<string>();
    for (const { event } of this.store.listEvents(sessionId)) {
      if (event.kind === "permission") open.add(event.requestId);
      if (event.kind === "permission_resolved") open.delete(event.requestId);
      if (event.kind === "question") asked.add(event.requestId);
      if (event.kind === "question_resolved") asked.delete(event.requestId);
    }
    for (const requestId of open) this.record(sessionId, { kind: "permission_resolved", requestId, optionId: null });
    for (const requestId of asked) this.record(sessionId, { kind: "question_resolved", requestId, answers: null });
  }

  /** Appends an event, merging streamed text into the previous event when possible. */
  private record(sessionId: string, event: SessionEvent) {
    const prev = this.lastEvent.get(sessionId) ?? this.store.lastEvent(sessionId);
    let stored: StoredEvent;
    if (prev && canCoalesce(prev.event, event)) {
      stored = { seq: prev.seq, ts: new Date().toISOString(), event: coalesce(prev.event, event) };
      this.store.replaceEvent(sessionId, stored);
    } else {
      stored = this.store.appendEvent(sessionId, event);
    }
    this.lastEvent.set(sessionId, stored);
    this.queuePush(sessionId, stored);
  }

  private queuePush(sessionId: string, stored: StoredEvent) {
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
