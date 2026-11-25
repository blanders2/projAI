import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { query, type PermissionResult, type PermissionUpdate, type Query, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { PermissionOption } from "@projai/contracts";
import type { AgentEvents } from "./agents.ts";
import { resolveAgentCommand } from "./agents.ts";
import { commandsUpdate, describeTool, todosToPlan, toolCallUpdate, toolResultUpdate, turnOutcome, type Update } from "./claudeMap.ts";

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

class ClaudeSession {
  private input = new InputQueue();
  private abort = new AbortController();
  private q: Query;
  private turn: { resolve: (r: { stopReason: string }) => void; reject: (e: Error) => void } | null = null;
  private cancelled = false;
  private permissions = new Map<string, (optionId: string | null) => void>();
  private nextPermission = 1;
  private streamed = new Set<string>(); // message ids whose text arrived as deltas
  private currentMessage: string | null = null;
  private toolKinds = new Map<string, string>();
  private stderrTail = "";
  private ended = false;

  constructor(
    readonly key: string,
    readonly sessionId: string,
    private cwd: string,
    exe: string,
    resume: boolean,
    private events: AgentEvents,
    private log: (m: string) => void,
    private onEnd: () => void,
    queryImpl: QueryFn,
  ) {
    this.q = queryImpl({
      prompt: this.input,
      options: {
        cwd,
        pathToClaudeCodeExecutable: exe,
        // Behave like the `claude` you run: its system prompt, your settings, CLAUDE.md, skills, MCP servers.
        systemPrompt: { type: "preset", preset: "claude_code" },
        settingSources: ["user", "project", "local"],
        permissionMode: "default",
        includePartialMessages: true,
        canUseTool: (name, input, opts) => this.canUseTool(name, input, opts),
        abortController: this.abort,
        env: { ...process.env },
        stderr: (d: string) => {
          this.stderrTail = (this.stderrTail + d).slice(-4000);
          for (const line of d.split(/\r?\n/)) if (line.trim()) log(`[claude ${key.slice(0, 8)}] ${line.trim()}`);
        },
        ...(resume ? { resume: sessionId } : { sessionId }),
      },
    });
  }

  /** Waits until Claude Code is up (it answers the SDK's handshake), then starts reading its output. */
  async ready(): Promise<void> {
    const commands = await withTimeout(this.q.supportedCommands(), 90_000, "Claude Code did not start within 90 seconds");
    this.emit(commandsUpdate(commands));
    void this.pump();
  }

  prompt(text: string): Promise<{ stopReason: string }> {
    if (this.ended) return Promise.reject(new Error("Claude Code is not running"));
    if (this.turn) return Promise.reject(new Error("Claude is still working on the previous message"));
    this.cancelled = false;
    return new Promise((resolve, reject) => {
      this.turn = { resolve, reject };
      this.input.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: this.sessionId });
    });
  }

  async cancel() {
    this.cancelled = true;
    this.cancelPermissions();
    await this.q.interrupt().catch(() => {});
  }

  answerPermission(requestId: string, optionId: string | null) {
    const done = this.permissions.get(requestId);
    if (!done) throw new Error("That permission request is no longer pending");
    done(optionId);
  }

  stop() {
    this.cancelPermissions();
    this.input.end();
    this.abort.abort();
  }

  private cancelPermissions() {
    for (const done of [...this.permissions.values()]) done(null);
  }

  private emit(update: Update) {
    this.events.update(this.key, update, false);
  }

  private canUseTool(
    name: string,
    input: Obj,
    opts: { signal: AbortSignal; suggestions?: PermissionUpdate[]; title?: string; toolUseID?: string },
  ): Promise<PermissionResult> {
    const requestId = String(this.nextPermission++);
    const view = describeTool(name, input, this.cwd);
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
        { toolCallId: opts.toolUseID ?? "", title: opts.title ?? view.title, kind: view.kind },
        PERMISSION_OPTIONS(canRemember),
      );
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
    if (!this.abort.signal.aborted) {
      const tail = this.stderrTail.trim().split(/\r?\n/).slice(-2).join(" ");
      this.events.exited(this.key, `${reason}${tail ? `: ${tail.slice(0, 500)}` : ""}`);
    } else this.events.exited(this.key, "stopped");
    this.turn?.reject(new Error(reason));
    this.turn = null;
    this.onEnd();
  }

  private handle(m: SDKMessage) {
    // Subagent internals (inside a Task tool call) stay folded into that tool call.
    if ("parent_tool_use_id" in m && m.parent_tool_use_id) return;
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
            if (name === "TodoWrite") {
              const plan = todosToPlan(input);
              if (plan) this.emit(plan);
              this.toolKinds.set(id, "plan");
              continue;
            }
            const update = toolCallUpdate(id, name, input, this.cwd);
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
        const outcome = turnOutcome(m as unknown as Obj, this.cancelled);
        const t = this.turn;
        this.turn = null;
        this.cancelled = false;
        this.streamed.clear();
        if (!t) return;
        if ("error" in outcome) t.reject(new Error(outcome.error));
        else t.resolve(outcome);
        return;
      }
      case "system": {
        const s = m as unknown as Obj;
        if (s.subtype === "commands_changed" && Array.isArray(s.commands)) {
          this.emit(commandsUpdate(s.commands as { name: string; description: string }[]));
        }
        return;
      }
      default:
        return;
    }
  }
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
  ) {}

  owns(key: string) {
    return this.sessions.has(key);
  }

  private get(key: string): ClaudeSession {
    const s = this.sessions.get(key);
    if (!s) throw new Error("The agent for this session is not running");
    return s;
  }

  async start(key: string, cwd: string, loadSessionId: string | null) {
    if (this.sessions.has(key)) throw new Error("This session's agent is already running");
    if (!existsSync(cwd)) throw new Error(`Repository folder not found: ${cwd}`);
    const exe = resolveClaudeExecutable();
    if (!exe) throw new Error("Claude Code is not installed on this machine. Install it (https://claude.com/claude-code), run `claude` once to log in, then try again.");
    const sessionId = loadSessionId ?? randomUUID();
    const session = new ClaudeSession(
      key,
      sessionId,
      cwd,
      exe,
      loadSessionId !== null,
      this.events,
      this.log,
      () => this.sessions.delete(key),
      this.queryImpl,
    );
    this.sessions.set(key, session);
    try {
      await session.ready();
    } catch (err) {
      session.stop();
      this.sessions.delete(key);
      throw new Error(`Claude Code failed to start: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { acpSessionId: sessionId, agentInfo: claudeVersion(exe), canResume: true };
  }

  prompt(key: string, text: string) {
    return this.get(key).prompt(text);
  }

  async cancel(key: string) {
    await this.get(key).cancel();
  }

  answerPermission(key: string, requestId: string, optionId: string | null) {
    this.get(key).answerPermission(requestId, optionId);
  }

  stop(key: string) {
    this.sessions.get(key)?.stop();
  }

  stopAll() {
    for (const s of this.sessions.values()) s.stop();
  }
}
