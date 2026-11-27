import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  query,
  type EffortLevel,
  type McpServerConfig,
  type PermissionMode,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  LOCATION_SERVER,
  type AgentLocations,
  type AgentQuestion,
  type ControlChoice,
  type LocationToolName,
  type McpServer,
  type PermissionOption,
  type WorkItemToolName,
  type PromptImage,
  type QuestionAnswers,
  type SessionControls,
  type TurnStats,
} from "@projai/contracts";
import type { AgentEvents } from "./agents.ts";
import { mentionAsText, type MentionContent } from "./attachments.ts";
import { READ_ONLY_TOOL, WORK_ITEM_SERVER, workItemServer } from "./workItemTools.ts";
import { READ_ONLY_LOCATION_IDS, locationServer } from "./locationTools.ts";
import { resolveAgentCommand } from "./agents.ts";
import {
  commandsUpdate,
  describeTool,
  subagentUpdates,
  taskUpdate,
  todosToPlan,
  toolCallUpdate,
  toolResultUpdate,
  turnOutcome,
  type Update,
} from "./claudeMap.ts";

/**
 * Claude Code without ACP: runs the user's installed `claude` through
 * Anthropic's Claude Agent SDK (as T3 Code and Orca do), one long-lived
 * process per projAI session. Its messages are translated into the same
 * transcript updates other agents produce, so the hub and UI don't care.
 */

type Obj = Record<string, unknown>;

/** The SDK's `query`, injectable so tests can script Claude's side. */
export type QueryFn = typeof query;

/** The user's Claude Code: CLAUDE_CODE_EXECUTABLE, PROJAI_AGENT_CLAUDE, or `claude` on PATH. */
export function resolveClaudeExecutable(): string | null {
  const explicit = process.env.CLAUDE_CODE_EXECUTABLE;
  if (explicit && existsSync(explicit)) return explicit;
  const r = resolveAgentCommand("claude");
  if (!r.available) return null;
  const exe = r.command[0]!;
  // npm on Windows installs a claude.cmd shim the SDK can't spawn; use what it points at. (Untested on Windows.)
  if (/\.(cmd|bat)$/i.test(exe)) {
    const pkg = path.join(path.dirname(exe), "node_modules", "@anthropic-ai", "claude-code");
    for (const c of [path.join(pkg, "bin", "claude.exe"), path.join(pkg, "cli.js")]) if (existsSync(c)) return c;
  }
  return exe;
}

/** "2.1.332 (Claude Code)" -> "Claude Code 2.1.332" */
function claudeVersion(exe: string): string | null {
  try {
    const out = execFileSync(exe, ["--version"], { encoding: "utf8", timeout: 15_000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const v = /(\d+\.\d+\.\d+)/.exec(out)?.[1];
    return v ? `Claude Code ${v}` : out.trim() || null;
  } catch {
    return null;
  }
}

/** Async iterable the SDK reads user messages from (streaming input mode). */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private waiting: ((r: IteratorResult<SDKUserMessage>) => void) | null = null;
  private done = false;
  push(m: SDKUserMessage) {
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w({ value: m, done: false });
    } else this.items.push(m);
  }
  end() {
    this.done = true;
    this.waiting?.({ value: undefined, done: true });
    this.waiting = null;
  }
  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const m = this.items.shift();
        if (m) return Promise.resolve({ value: m, done: false });
        if (this.done) return Promise.resolve({ value: undefined, done: true });
        return new Promise((r) => (this.waiting = r));
      },
    };
  }
}

const PERMISSION_OPTIONS = (canRemember: boolean): PermissionOption[] => [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  ...(canRemember ? [{ optionId: "always", name: "Always allow", kind: "allow_always" }] : []),
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

/** Claude Code's permission modes, as its terminal names them (Shift+Tab cycles the first three). */
export const CLAUDE_MODES: ControlChoice[] = [
  { id: "default", name: "Ask before edits", description: "Asks before editing files or running commands" },
  { id: "acceptEdits", name: "Accept edits", description: "Edits files without asking; still asks before commands" },
  { id: "plan", name: "Plan", description: "Read-only: explores, then proposes a plan for you to approve" },
  { id: "bypassPermissions", name: "Bypass permissions", description: "Runs everything without asking. Use with care" },
];

/**
 * `permissions.defaultMode` from your Claude settings, as `claude` started in `cwd` would use it: local project
 * settings over shared project settings over your user settings. Null when none names a mode projAI offers.
 */
export function claudeDefaultMode(cwd: string, configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude")): string | null {
  const files = [
    path.join(cwd, ".claude", "settings.local.json"),
    path.join(cwd, ".claude", "settings.json"),
    path.join(configDir, "settings.local.json"),
    path.join(configDir, "settings.json"),
  ];
  for (const file of files) {
    let mode: unknown;
    try {
      mode = (JSON.parse(readFileSync(file, "utf8")) as { permissions?: { defaultMode?: unknown } }).permissions?.defaultMode;
    } catch {
      continue; // missing or unreadable: the next one decides
    }
    if (typeof mode === "string" && CLAUDE_MODES.some((m) => m.id === mode)) return mode;
  }
  return null;
}

const EFFORT_NAMES: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
const EFFORT_LEVELS = Object.keys(EFFORT_NAMES);

/** Effort choices for a model: "Default" (the model's own) plus the levels it supports; none if it has no effort. */
export function effortChoices(levels: readonly string[] | undefined): ControlChoice[] {
  if (!levels?.length) return [];
  return [
    { id: "default", name: "Default effort", description: "The model's default thinking effort" },
    ...levels.map((l) => ({ id: l, name: `${EFFORT_NAMES[l] ?? l} effort`, description: l === "max" ? "Deepest thinking; this session only" : null })),
  ];
}

export type ClaudePrefs = {
  model: string | null;
  mode: string | null;
  effort?: string | null;
  workItemTools?: boolean;
  locations?: AgentLocations | null;
  /** Skills from Settings → Skills, installed here as a plugin folder. */
  skillsPlugin?: string | null;
  /** Suggest the next message after each turn (Claude Code still skips them where it would, e.g. in plan mode). */
  promptSuggestions?: boolean;
};

/** Work-item tools: how calls reach the hub, and the plugin holding the work-item skill. */
export interface WorkItemSupport {
  forward: (key: string, tool: WorkItemToolName, input: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>;
  /** Location tools (the session's locations on other computers) go to the hub the same way. */
  forwardLocation?: (key: string, tool: LocationToolName, input: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>;
  /** Directory of the projAI Claude Code plugin (the skill), or null to leave it out. */
  plugin: () => string | null;
}

const PLAN_OPTIONS: PermissionOption[] = [
  { optionId: "plan-accept", name: "Yes, auto-accept edits", kind: "allow_always" },
  { optionId: "plan-ask", name: "Yes, ask before edits", kind: "allow_once" },
  { optionId: "reject", name: "No, keep planning", kind: "reject_once" },
];

/** How a Claude session process starts: a new conversation, a resumed one, or a fork ending at an earlier point. */
export type ClaudeStart =
  | { kind: "new"; sessionId: string }
  | { kind: "resume"; sessionId: string }
  | { kind: "fork"; from: string; at: string; sessionId: string };

type TurnResult = { stopReason: string; checkpoint: string | null; stats: TurnStats | null };

class ClaudeSession {
  private input = new InputQueue();
  private abort = new AbortController();
  private q: Query;
  private turn: { resolve: (r: TurnResult) => void; reject: (e: Error) => void } | null = null;
  /**
   * Claude is in a turn it started on its own (woken by a background command or a Monitor event), with no prompt
   * waiting on it. Reported through `selfTurn`, so the hub knows when the session is busy and when it is free again.
   */
  private selfTurn = false;
  /** Last conversation entry (message UUID) seen this turn: where a later rewind can fork back to. */
  private lastEntry: string | null = null;
  private questions = new Map<string, (answers: QuestionAnswers | null) => void>();
  /** Set when this process is replaced (rewind): end quietly, without reporting an exit. */
  private silent = false;
  /** Model and mode pickers; models are filled in once Claude Code is up. */
  controls: SessionControls;
  /** Effort levels per model value, from supportedModels(). */
  private modelEfforts = new Map<string, string[]>();
  /** `total_cost_usd` on results is a running total for this process; turn cost is the difference. */
  private costSoFar = 0;
  private cancelled = false;
  private permissions = new Map<string, (optionId: string | null) => void>();
  private nextPermission = 1;
  private streamed = new Set<string>(); // message ids whose text arrived as deltas
  private currentMessage: string | null = null;
  private toolKinds = new Map<string, string>();
  private stderrTail = "";
  private ended = false;

  readonly sessionId: string;

  constructor(
    readonly key: string,
    start: ClaudeStart,
    private cwd: string,
    exe: string,
    private events: AgentEvents,
    private log: (m: string) => void,
    private onEnd: (s: ClaudeSession) => void,
    queryImpl: QueryFn,
    prefs: ClaudePrefs = { model: null, mode: null },
    private workItems: WorkItemSupport | null = null,
  ) {
    this.sessionId = start.sessionId;
    this.workItemTools = prefs.workItemTools === true && workItems !== null;
    this.locations = prefs.locations ?? null;
    for (const l of this.locations?.remote ?? []) this.computers[l.label] = l.computer;
    const servers = this.mcpServers();
    const plugin = workItems?.plugin() ?? null;
    this.skillsPlugin = prefs.skillsPlugin ?? null;
    this.promptSuggestions = prefs.promptSuggestions === true;
    const plugins = [plugin, this.skillsPlugin].filter((p): p is string => !!p).map((p) => ({ type: "local" as const, path: p }));
    // A session's own mode when it has one (resumed), else the `defaultMode` from your Claude settings, like `claude`.
    const mode = prefs.mode && CLAUDE_MODES.some((m) => m.id === prefs.mode) ? prefs.mode : (claudeDefaultMode(cwd) ?? "default");
    const effort = prefs.effort && EFFORT_LEVELS.includes(prefs.effort) ? prefs.effort : "default";
    this.controls = { models: [], model: prefs.model ?? "default", modes: CLAUDE_MODES, mode, efforts: [], effort };
    const startOptions =
      start.kind === "new"
        ? { sessionId: start.sessionId }
        : start.kind === "resume"
          ? { resume: start.sessionId }
          : { resume: start.from, resumeSessionAt: start.at, forkSession: true, sessionId: start.sessionId };
    this.q = queryImpl({
      prompt: this.input,
      options: {
        cwd,
        pathToClaudeCodeExecutable: exe,
        // Behave like the `claude` you run: its system prompt, your settings, CLAUDE.md, skills, MCP servers.
        // (Plus what projAI tells it about the session's other locations.)
        systemPrompt: { type: "preset", preset: "claude_code", ...(this.locations?.context ? { append: this.locations.context } : {}) },
        // The session's other locations on this computer.
        ...(this.locations?.directories.length ? { additionalDirectories: this.locations.directories } : {}),
        settingSources: ["user", "project", "local"],
        permissionMode: mode as PermissionMode,
        // Lets "Bypass permissions" be chosen at all (at start or in the mode picker), like
        // `--allow-dangerously-skip-permissions`; the mode itself is still yours to pick, and settings that
        // disable bypass mode still win.
        allowDangerouslySkipPermissions: true,
        ...(prefs.model && prefs.model !== "default" ? { model: prefs.model } : {}),
        ...(effort !== "default" ? { effort: effort as EffortLevel } : {}),
        includePartialMessages: true,
        // Back up files before Claude edits them, so "rewind code" can restore them.
        enableFileCheckpointing: true,
        // Claude's guess at your next message, sent after each turn's result (Settings → General).
        ...(this.promptSuggestions ? { promptSuggestions: true } : {}),
        canUseTool: (name, input, opts) => this.canUseTool(name, input, opts),
        // The work-item skill, and (in sessions with a work item) the tools it uses.
        // (And the skills from Settings → Skills.)
        ...(plugins.length ? { plugins } : {}),
        ...(Object.keys(servers).length ? { mcpServers: servers } : {}),
        abortController: this.abort,
        env: { ...process.env },
        stderr: (d: string) => {
          this.stderrTail = (this.stderrTail + d).slice(-4000);
          for (const line of d.split(/\r?\n/)) if (line.trim()) log(`[claude ${key.slice(0, 8)}] ${line.trim()}`);
        },
        ...startOptions,
      },
    });
  }

  /** Waits until Claude Code is up (it answers the SDK's handshake), then starts reading its output. */
  async ready(): Promise<void> {
    const commands = await withTimeout(this.q.supportedCommands(), 90_000, "Claude Code did not start within 90 seconds");
    this.emit(commandsUpdate(commands));
    const models = await this.q.supportedModels().catch(() => []);
    for (const m of models) this.modelEfforts.set(m.value, m.supportsEffort === false ? [] : (m.supportedEffortLevels ?? []));
    this.controls = {
      ...this.controls,
      models: models.map((m) => ({ id: m.value, name: m.displayName || m.value, description: m.description || null })),
      efforts: this.effortsFor(this.controls.model),
    };
    this.reportContext();
    void this.pump();
  }

  /**
   * `messageId` becomes the user message's UUID, which `rewindFiles` later refers to. Images and @-mentioned
   * files go along as extra content blocks after the text, like Claude Code's own attachments.
   */
  prompt(text: string, messageId?: string, images: PromptImage[] = [], mentions: MentionContent[] = []): Promise<TurnResult> {
    if (this.ended) return Promise.reject(new Error("Claude Code is not running"));
    if (this.turn) return Promise.reject(new Error("Claude is still working on the previous message"));
    const message = this.userMessage(text, messageId, images, mentions);
    return new Promise((resolve, reject) => {
      this.turn = { resolve, reject };
      // Claude is busy with a turn of its own: its next result ends that turn, so this message waits for it.
      if (this.selfTurn) this.deferred = message;
      else this.send(message);
    });
  }

  /**
   * Steering: a message for the running turn, sent at once. Claude Code queues it and folds it into the turn at its
   * next step, as when you type while the terminal `claude` works. Nothing waits for an answer here: the running
   * turn's result covers it, or, if that turn ends before the message is read, Claude answers it in a turn of its
   * own (reported through `selfTurn`).
   */
  steer(text: string, messageId?: string, images: PromptImage[] = [], mentions: MentionContent[] = []) {
    if (this.ended) throw new Error("Claude Code is not running");
    this.input.push(this.userMessage(text, messageId, images, mentions));
  }

  private userMessage(text: string, messageId: string | undefined, images: PromptImage[], mentions: MentionContent[]): SDKUserMessage {
    return {
      type: "user",
      message: { role: "user", content: claudeContent(text, images, mentions) as SDKUserMessage["message"]["content"] },
      parent_tool_use_id: null,
      session_id: this.sessionId,
      ...(messageId ? { uuid: messageId as `${string}-${string}-${string}-${string}-${string}` } : {}),
    };
  }

  private deferred: SDKUserMessage | null = null;

  private send(message: SDKUserMessage) {
    this.cancelled = false;
    this.lastEntry = message.uuid ?? null;
    this.input.push(message);
  }

  rewindFiles(messageId: string, dryRun = false) {
    return this.q.rewindFiles(messageId, { dryRun });
  }

  async setModel(id: string) {
    await this.q.setModel(id === "default" ? undefined : id);
    // A different model can offer different effort levels.
    const efforts = this.effortsFor(id);
    const effort = efforts.some((e) => e.id === this.controls.effort) ? this.controls.effort : "default";
    this.setControls({ model: id, efforts, effort });
  }

  private effortsFor(model: string | null): ControlChoice[] {
    return effortChoices(this.modelEfforts.get(model ?? "default") ?? this.modelEfforts.get("default"));
  }

  async setEffort(id: string) {
    if (id !== "default" && !EFFORT_LEVELS.includes(id)) throw new Error(`Unknown effort level: ${id}`);
    // Session-only, like /effort without saving: null goes back to the model's default.
    await this.q.applyFlagSettings({ effortLevel: id === "default" ? null : (id as EffortLevel) });
    this.setControls({ effort: id });
  }

  async mcpStatus(): Promise<McpServer[]> {
    const list = await this.q.mcpServerStatus();
    return list.map((s) => ({
      name: s.name,
      status: s.status,
      error: s.error ?? null,
      scope: s.source ?? s.scope ?? null,
      version: s.serverInfo ? `${s.serverInfo.name} ${s.serverInfo.version}` : null,
      tools: (s.tools ?? []).map((t) => t.name),
    }));
  }

  async mcpAction(server: string, action: "reconnect" | "enable" | "disable"): Promise<McpServer[]> {
    if (action === "reconnect") await this.q.reconnectMcpServer(server);
    else await this.q.toggleMcpServer(server, action === "enable");
    return this.mcpStatus();
  }

  async setMode(id: string) {
    if (!CLAUDE_MODES.some((m) => m.id === id)) throw new Error(`Unknown mode: ${id}`);
    await this.q.setPermissionMode(id as PermissionMode);
    this.setControls({ mode: id });
  }

  /** Whether this session's agent has the work-item tools. */
  workItemTools = false;
  private server: ReturnType<typeof workItemServer> | null = null;
  private workItemServer() {
    this.server ??= workItemServer((tool, input) => this.workItems!.forward(this.key, tool, input));
    return this.server;
  }

  /** The session gained or lost its work items: add or remove the tools without restarting Claude. */
  async setWorkItemTools(enabled: boolean) {
    if (!this.workItems || enabled === this.workItemTools) return;
    this.workItemTools = enabled;
    await this.q.setMcpServers(this.mcpServers());
  }

  /** The skills plugin, as given at start (kept for a rewind's new process). */
  skillsPlugin: string | null = null;
  /** Prompt suggestions on, as given at start (kept for a rewind's new process). */
  promptSuggestions = false;
  /** The session's other locations, as given at start (kept for a rewind's new process). */
  locations: AgentLocations | null = null;
  /** label -> computer, for tool titles. */
  private computers: Record<string, string> = {};
  private locServer: ReturnType<typeof locationServer> | null = null;

  /** projAI's in-process MCP servers for this session: work-item tools, and location tools for other computers. */
  private mcpServers(): Record<string, McpServerConfig> {
    const out: Record<string, McpServerConfig> = {};
    if (this.workItemTools) out[WORK_ITEM_SERVER] = this.workItemServer();
    const remote = this.locations?.remote ?? [];
    const forward = this.workItems?.forwardLocation;
    if (remote.length && forward) {
      this.locServer ??= locationServer(remote, (tool, input) => forward(this.key, tool, input));
      out[LOCATION_SERVER] = this.locServer;
    }
    return out;
  }

  /** Context window use, in the same shape ACP agents report it. */
  private reportContext() {
    void this.q
      .getContextUsage()
      .then((c) => this.emit({ sessionUpdate: "usage_update", used: c.totalTokens, size: c.maxTokens }))
      .catch(() => {});
  }

  private turnStats(r: Obj): TurnStats {
    const total = typeof r.total_cost_usd === "number" ? r.total_cost_usd : null;
    const cost = total === null ? null : Math.max(0, total >= this.costSoFar ? total - this.costSoFar : total);
    if (total !== null) this.costSoFar = total;
    const u = (r.usage ?? {}) as Obj;
    const n = (k: string) => (typeof u[k] === "number" ? (u[k] as number) : 0);
    return {
      durationMs: typeof r.duration_ms === "number" ? r.duration_ms : null,
      inputTokens: n("input_tokens") + n("cache_read_input_tokens") + n("cache_creation_input_tokens"),
      outputTokens: n("output_tokens"),
      cost: cost === null ? null : { amount: cost, currency: "USD" },
    };
  }

  private setControls(patch: Partial<SessionControls>) {
    const next = { ...this.controls, ...patch };
    if (JSON.stringify(next) === JSON.stringify(this.controls)) return;
    this.controls = next;
    this.emit({ sessionUpdate: "controls_update", controls: next });
  }

  answerQuestion(requestId: string, answers: QuestionAnswers | null) {
    const done = this.questions.get(requestId);
    if (!done) throw new Error("That question is no longer waiting for an answer");
    done(answers);
  }

  async cancel() {
    this.cancelled = true;
    this.cancelPermissions();
    // Stop means stop: messages you steered in that Claude hasn't read yet are dropped too, instead of starting a
    // turn after the stop. (The SDK accepts `cancelQueued` though its types don't list it; older CLIs ignore it.)
    const q = this.q as unknown as { interrupt(o: { cancelQueued: boolean }): Promise<unknown> };
    await q.interrupt({ cancelQueued: true }).catch(() => {});
  }

  answerPermission(requestId: string, optionId: string | null) {
    const done = this.permissions.get(requestId);
    if (!done) throw new Error("That permission request is no longer pending");
    done(optionId);
  }

  stop(silent = false) {
    this.silent = silent;
    this.cancelPermissions();
    this.input.end();
    this.abort.abort();
  }

  private cancelPermissions() {
    for (const done of [...this.permissions.values()]) done(null);
    for (const done of [...this.questions.values()]) done(null);
  }

  private emit(update: Update) {
    this.events.update(this.key, update, false);
  }

  private canUseTool(
    name: string,
    input: Obj,
    opts: { signal: AbortSignal; suggestions?: PermissionUpdate[]; title?: string; toolUseID?: string },
  ): Promise<PermissionResult> {
    // Reading the work item changes nothing; writes to the tracker are asked for below, like any tool.
    if (name === READ_ONLY_TOOL || READ_ONLY_LOCATION_IDS.has(name)) return Promise.resolve({ behavior: "allow", updatedInput: input });
    const requestId = String(this.nextPermission++);
    if (name === "AskUserQuestion") return this.askQuestions(requestId, input, opts.signal);
    if (name === "ExitPlanMode") return this.approvePlan(requestId, input, opts);
    const view = describeTool(name, input, this.cwd, this.computers);
    const canRemember = (opts.suggestions?.length ?? 0) > 0;
    return new Promise((resolve) => {
      const finish = (optionId: string | null) => {
        this.permissions.delete(requestId);
        if (optionId === "allow") resolve({ behavior: "allow", updatedInput: input });
        else if (optionId === "always") resolve({ behavior: "allow", updatedInput: input, updatedPermissions: opts.suggestions ?? [] });
        else if (optionId === "reject") resolve({ behavior: "deny", message: "The user rejected this action." });
        else resolve({ behavior: "deny", message: "The user stopped this turn.", interrupt: true });
      };
      this.permissions.set(requestId, finish);
      opts.signal.addEventListener("abort", () => this.permissions.has(requestId) && finish(null), { once: true });
      this.events.permissionRequest(
        this.key,
        requestId,
        // projAI's own tools get our title (with what will be posted), not Claude Code's generic one.
        {
          toolCallId: opts.toolUseID ?? "",
          title: name.startsWith(`mcp__${WORK_ITEM_SERVER}__`) || name.startsWith(`mcp__${LOCATION_SERVER}__`) ? view.title : (opts.title ?? view.title),
          kind: view.kind,
          content: view.content,
        },
        PERMISSION_OPTIONS(canRemember),
      );
    });
  }

  /**
   * Leaving plan mode: Claude presents its plan and waits. Like Claude Code, approving picks how to continue
   * (auto-accept edits, or ask for each); rejecting keeps Claude planning.
   */
  private approvePlan(requestId: string, input: Obj, opts: { signal: AbortSignal; toolUseID?: string }): Promise<PermissionResult> {
    return new Promise((resolve) => {
      const finish = (optionId: string | null) => {
        this.permissions.delete(requestId);
        if (optionId === "plan-accept" || optionId === "plan-ask") {
          const mode = optionId === "plan-accept" ? "acceptEdits" : "default";
          void this.setMode(mode)
            .catch((e: unknown) => this.log(`could not switch mode after plan approval: ${String(e)}`))
            .finally(() => resolve({ behavior: "allow", updatedInput: input }));
        } else if (optionId === "reject") {
          resolve({ behavior: "deny", message: "The user wants to keep planning. Revise the plan based on their next message." });
        } else resolve({ behavior: "deny", message: "The user stopped this turn.", interrupt: true });
      };
      this.permissions.set(requestId, finish);
      opts.signal.addEventListener("abort", () => this.permissions.has(requestId) && finish(null), { once: true });
      this.events.permissionRequest(
        this.key,
        requestId,
        { toolCallId: opts.toolUseID ?? "", title: "Claude's plan is ready. Start coding?", kind: "switch_mode", plan: typeof input.plan === "string" ? input.plan : "" },
        PLAN_OPTIONS,
      );
    });
  }

  /**
   * Claude's AskUserQuestion tool reaches us as a permission check. Answering it means allowing the tool with
   * the answers filled in (keyed by question text), as the SDK documents for its "permission component".
   */
  private askQuestions(requestId: string, input: Obj, signal: AbortSignal): Promise<PermissionResult> {
    const questions: AgentQuestion[] = (Array.isArray(input.questions) ? (input.questions as Obj[]) : []).map((q) => ({
      question: String(q.question ?? ""),
      header: String(q.header ?? ""),
      multiSelect: q.multiSelect === true,
      options: (Array.isArray(q.options) ? (q.options as Obj[]) : []).map((o) => ({ label: String(o.label ?? ""), description: String(o.description ?? "") })),
    }));
    return new Promise((resolve) => {
      const finish = (answers: QuestionAnswers | null) => {
        this.questions.delete(requestId);
        if (answers) resolve({ behavior: "allow", updatedInput: { ...input, answers } });
        else resolve({ behavior: "deny", message: "The user dismissed the question without answering." });
      };
      this.questions.set(requestId, finish);
      signal.addEventListener("abort", () => this.questions.has(requestId) && finish(null), { once: true });
      this.events.questionRequest(this.key, requestId, questions);
    });
  }

  /** Reads Claude's output for the life of the process and turns it into transcript updates. */
  private async pump() {
    let reason = "Claude Code exited";
    try {
      for await (const m of this.q) this.handle(m);
    } catch (err) {
      reason = `Claude Code stopped: ${err instanceof Error ? err.message : String(err)}`;
    }
    this.ended = true;
    if (this.silent) {
      this.turn?.reject(new Error("replaced"));
      this.turn = null;
      this.onEnd(this);
      return;
    }
    if (!this.abort.signal.aborted) {
      const tail = this.stderrTail.trim().split(/\r?\n/).slice(-2).join(" ");
      this.events.exited(this.key, `${reason}${tail ? `: ${tail.slice(0, 500)}` : ""}`);
    } else this.events.exited(this.key, "stopped");
    this.turn?.reject(new Error(reason));
    this.turn = null;
    this.onEnd(this);
  }

  private handle(m: SDKMessage) {
    // Conversation output with no prompt waiting on it: Claude started a turn by itself.
    if (!this.turn && !this.selfTurn && (m.type === "stream_event" || m.type === "assistant" || m.type === "user")) {
      this.selfTurn = true;
      this.events.selfTurn?.(this.key, { state: "started" });
    }
    // A subagent's own steps go inside its Task/Agent tool card.
    if ("parent_tool_use_id" in m && m.parent_tool_use_id) {
      for (const u of subagentUpdates(m as unknown as Obj, this.cwd)) this.emit({ sessionUpdate: "subagent_update", toolCallId: m.parent_tool_use_id, update: u });
      return;
    }
    // Conversation entries (assistant and user messages) carry the UUIDs a rewind can fork at.
    if ((m.type === "assistant" || m.type === "user") && "uuid" in m && typeof m.uuid === "string") this.lastEntry = m.uuid;
    switch (m.type) {
      case "stream_event": {
        const e = m.event as unknown as Obj;
        if (e.type === "message_start") this.currentMessage = String((e.message as Obj | undefined)?.id ?? "");
        if (e.type === "content_block_delta") {
          const d = e.delta as Obj;
          if (this.currentMessage) this.streamed.add(this.currentMessage);
          if (d.type === "text_delta" && typeof d.text === "string") this.emit({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: d.text } });
          if (d.type === "thinking_delta" && typeof d.thinking === "string") this.emit({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: d.thinking } });
        }
        return;
      }
      case "assistant": {
        const msg = m.message as unknown as Obj;
        const wasStreamed = this.streamed.has(String(msg.id ?? ""));
        for (const b of (Array.isArray(msg.content) ? msg.content : []) as Obj[]) {
          if (b.type === "text" && !wasStreamed && typeof b.text === "string") {
            this.emit({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: b.text } });
          } else if (b.type === "thinking" && !wasStreamed && typeof b.thinking === "string") {
            this.emit({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: b.thinking } });
          } else if (b.type === "tool_use") {
            const id = String(b.id);
            const name = String(b.name);
            const input = (b.input ?? {}) as Obj;
            // The plan approval card shows ExitPlanMode; no separate tool card.
            if (name === "ExitPlanMode") {
              this.toolKinds.set(id, "plan");
              continue;
            }
            if (name === "TodoWrite") {
              const plan = todosToPlan(input);
              if (plan) this.emit(plan);
              this.toolKinds.set(id, "plan");
              continue;
            }
            const update = toolCallUpdate(id, name, input, this.cwd, this.computers);
            this.toolKinds.set(id, String(update.kind));
            this.emit(update);
          }
        }
        return;
      }
      case "user": {
        const content = (m.message as { content?: unknown }).content;
        for (const b of (Array.isArray(content) ? content : []) as Obj[]) {
          if (b.type !== "tool_result") continue;
          const id = String(b.tool_use_id);
          const kind = this.toolKinds.get(id);
          if (kind === "plan") continue;
          this.emit(toolResultUpdate(id, kind, b));
        }
        return;
      }
      case "result": {
        const stats = this.turnStats(m as unknown as Obj);
        this.reportContext();
        const cancelled = this.cancelled;
        const outcome = turnOutcome(m as unknown as Obj, cancelled);
        this.cancelled = false;
        this.streamed.clear();
        if (this.selfTurn || !this.turn) {
          // The end of a turn Claude started itself: no prompt awaits it, so tell the hub directly.
          this.selfTurn = false;
          const end = "error" in outcome ? { stopReason: "error", error: outcome.error } : outcome;
          this.events.selfTurn?.(this.key, { state: "ended", ...end, checkpoint: this.lastEntry, stats });
          // A message that arrived meanwhile goes out now, unless you pressed Stop (that stops it too).
          const waiting = this.deferred;
          this.deferred = null;
          if (waiting && this.turn) {
            if (!cancelled) this.send(waiting);
            else {
              const t = this.turn;
              this.turn = null;
              t.resolve({ stopReason: "cancelled", checkpoint: this.lastEntry, stats: null });
            }
          }
          return;
        }
        const t = this.turn;
        this.turn = null;
        if ("error" in outcome) t.reject(new Error(outcome.error));
        else t.resolve({ ...outcome, checkpoint: this.lastEntry, stats });
        return;
      }
      case "system": {
        const s = m as unknown as Obj;
        if (s.subtype === "commands_changed" && Array.isArray(s.commands)) {
          this.emit(commandsUpdate(s.commands as { name: string; description: string }[]));
        }
        // Claude changed its own mode (e.g. it entered plan mode, or a plan was approved).
        if (s.subtype === "status" && typeof s.permissionMode === "string" && CLAUDE_MODES.some((m) => m.id === s.permissionMode)) {
          this.setControls({ mode: s.permissionMode });
        }
        const task = taskUpdate(s);
        if (task) this.emit(task);
        if (s.subtype === "compact_boundary") {
          const meta = (s.compact_metadata ?? {}) as Obj;
          this.emit({ sessionUpdate: "compacted", trigger: meta.trigger ?? "auto", preTokens: meta.pre_tokens ?? null, postTokens: meta.post_tokens ?? null });
        }
        // What info commands like /context, /usage, /mcp print.
        if (s.subtype === "local_command_output" && typeof s.content === "string") {
          this.emit({ sessionUpdate: "command_output", text: s.content });
        }
        return;
      }
      case "rate_limit_event": {
        const r = (m as unknown as { rate_limit_info?: Obj }).rate_limit_info ?? {};
        this.emit({
          sessionUpdate: "rate_limit_update",
          rateLimit: {
            status: r.status === "rejected" ? "limited" : r.status === "allowed_warning" ? "warning" : "ok",
            window: typeof r.rateLimitType === "string" ? r.rateLimitType : null,
            utilization: typeof r.utilization === "number" ? r.utilization : null,
            resetsAt: typeof r.resetsAt === "number" ? new Date(r.resetsAt * 1000).toISOString() : null,
          },
        });
        return;
      }
      // After a turn's result: Claude's guess at your next message. The hub keeps it on the session.
      case "prompt_suggestion": {
        const suggestion = (m as unknown as { suggestion?: unknown }).suggestion;
        if (typeof suggestion === "string" && suggestion.trim()) this.emit({ sessionUpdate: "prompt_suggestion", suggestion });
        return;
      }
      default:
        return;
    }
  }
}

/** The user message: plain text, or text followed by image and file blocks. */
export function claudeContent(text: string, images: PromptImage[], mentions: MentionContent[]): string | Obj[] {
  if (!images.length && !mentions.length) return text;
  const image = (mimeType: string, data: string) => ({ type: "image", source: { type: "base64", media_type: mimeType, data } });
  return [
    { type: "text", text },
    ...images.map((i) => image(i.mimeType, i.data)),
    ...mentions.flatMap((m) => (m.kind === "image" ? [{ type: "text", text: mentionAsText(m) }, image(m.mimeType, m.data)] : [{ type: "text", text: mentionAsText(m) }])),
  ];
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e: unknown) => (clearTimeout(t), reject(e instanceof Error ? e : new Error(String(e)))),
    );
  });
}

/** Same surface as the ACP AgentManager, for Claude sessions. */
export class ClaudeDriver {
  private sessions = new Map<string, ClaudeSession>();

  constructor(
    private events: AgentEvents,
    private log: (m: string) => void,
    private queryImpl: QueryFn = query,
    private workItems: WorkItemSupport | null = null,
  ) {}

  setWorkItemTools(key: string, enabled: boolean) {
    return this.get(key).setWorkItemTools(enabled);
  }

  owns(key: string) {
    return this.sessions.has(key);
  }

  private get(key: string): ClaudeSession {
    const s = this.sessions.get(key);
    if (!s) throw new Error("The agent for this session is not running");
    return s;
  }

  async start(key: string, cwd: string, loadSessionId: string | null, prefs: ClaudePrefs = { model: null, mode: null }) {
    if (this.sessions.has(key)) throw new Error("This session's agent is already running");
    if (!existsSync(cwd)) throw new Error(`Repository folder not found: ${cwd}`);
    const exe = resolveClaudeExecutable();
    if (!exe) throw new Error("Claude Code is not installed on this machine. Install it (https://claude.com/claude-code), run `claude` once to log in, then try again.");
    const start: ClaudeStart = loadSessionId ? { kind: "resume", sessionId: loadSessionId } : { kind: "new", sessionId: randomUUID() };
    const session = await this.launch(key, cwd, exe, start, prefs);
    return { acpSessionId: session.sessionId, agentInfo: claudeVersion(exe), canResume: true, controls: session.controls, acceptsImages: true };
  }

  setModel(key: string, model: string) {
    return this.get(key).setModel(model);
  }

  setMode(key: string, mode: string) {
    return this.get(key).setMode(mode);
  }

  setEffort(key: string, effort: string) {
    return this.get(key).setEffort(effort);
  }

  mcpStatus(key: string) {
    return this.get(key).mcpStatus();
  }

  mcpAction(key: string, server: string, action: "reconnect" | "enable" | "disable") {
    return this.get(key).mcpAction(server, action);
  }

  private async launch(
    key: string,
    cwd: string,
    exe: string,
    start: ClaudeStart,
    prefs: ClaudePrefs = { model: null, mode: null },
  ): Promise<ClaudeSession> {
    const session = new ClaudeSession(
      key,
      start,
      cwd,
      exe,
      this.events,
      this.log,
      // Only forget the session if it is still the current one (a rewind replaces it).
      (s) => this.sessions.get(key) === s && this.sessions.delete(key),
      this.queryImpl,
      prefs,
      this.workItems,
    );
    this.sessions.set(key, session);
    try {
      await session.ready();
    } catch (err) {
      session.stop(true);
      if (this.sessions.get(key) === session) this.sessions.delete(key);
      throw new Error(`Claude Code failed to start: ${err instanceof Error ? err.message : String(err)}`);
    }
    return session;
  }

  prompt(key: string, text: string, messageId?: string, images?: PromptImage[], mentions?: MentionContent[]) {
    return this.get(key).prompt(text, messageId, images, mentions);
  }

  steer(key: string, text: string, messageId?: string, images?: PromptImage[], mentions?: MentionContent[]) {
    this.get(key).steer(text, messageId, images, mentions);
  }

  answerQuestion(key: string, requestId: string, answers: QuestionAnswers | null) {
    this.get(key).answerQuestion(requestId, answers);
  }

  /**
   * Rewind to just before the prompt `messageId`. Code first (needs the process that recorded the checkpoints),
   * then the conversation: a new process forked from this session, ending at `resumeAt` (or empty).
   */
  async rewind(key: string, o: { cwd: string; messageId: string; resumeAt: string | null; conversation: boolean; code: boolean }) {
    const current = this.get(key);
    let filesChanged: string[] = [];
    let codeError: string | null = null;
    if (o.code) {
      // Preview first: the file list is reliably reported for a dry run; then restore for real.
      const preview = await current.rewindFiles(o.messageId, true).catch(() => null);
      const r = await current.rewindFiles(o.messageId);
      if (r.canRewind) filesChanged = r.filesChanged?.length ? r.filesChanged : (preview?.filesChanged ?? []);
      else codeError = r.error ?? "There are no saved file versions for that message";
    }
    if (!o.conversation) return { acpSessionId: current.sessionId, filesChanged, codeError };

    const exe = resolveClaudeExecutable();
    if (!exe) throw new Error("Claude Code is not installed on this machine");
    current.stop(true);
    const sessionId = randomUUID();
    const start: ClaudeStart = o.resumeAt ? { kind: "fork", from: current.sessionId, at: o.resumeAt, sessionId } : { kind: "new", sessionId };
    // The forked process keeps the model and mode you had.
    await this.launch(key, o.cwd, exe, start, {
      model: current.controls.model,
      mode: current.controls.mode,
      effort: current.controls.effort,
      workItemTools: current.workItemTools,
      locations: current.locations,
      skillsPlugin: current.skillsPlugin,
      promptSuggestions: current.promptSuggestions,
    });
    return { acpSessionId: sessionId, filesChanged, codeError };
  }

  async cancel(key: string) {
    await this.get(key).cancel();
  }

  answerPermission(key: string, requestId: string, optionId: string | null) {
    this.get(key).answerPermission(requestId, optionId);
  }

  /** Ends the session's Claude now, quietly: the session can resume at once, even before this process has ended. */
  stop(key: string) {
    const s = this.sessions.get(key);
    if (!s) return;
    this.sessions.delete(key);
    s.stop(true);
  }

  stopAll() {
    for (const s of this.sessions.values()) s.stop();
  }
}
