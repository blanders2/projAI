import type { AgentQuestion, Attachment, PermissionOption, QuestionAnswers, StoredEvent, TurnStats } from "./model.ts";

/**
 * Turns a session's stored events (our own events plus raw ACP
 * `session/update` payloads) into display items. Pure, so the UI and tests
 * share it. Unknown update kinds are ignored, so newer agents don't break us.
 */

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "diff"; path: string; oldText: string | null; newText: string }
  | { type: "terminal"; terminalId: string };

/** One step inside a subagent's tool card: a tool it ran, or something it said. */
export type SubagentStep =
  | { type: "tool"; toolCallId: string; title: string; kind: string; status: string }
  | { type: "text"; text: string };

/** A background or subagent task Claude Code tracks (task_started / task_progress / task_notification). */
export interface TaskInfo {
  taskId: string;
  description: string;
  /** running | completed | failed | stopped */
  status: string;
  /** e.g. local_agent (subagent), local_bash (background command) */
  taskType: string | null;
  background: boolean;
  /** Latest progress line or final summary. */
  summary: string | null;
  lastTool: string | null;
  tokens: number | null;
  toolUses: number | null;
  durationMs: number | null;
}

export interface PlanEntry {
  content: string;
  status: string; // pending | in_progress | completed
  priority: string;
}

export type TranscriptItem =
  /** `seq` and `messageId` let the UI offer "rewind to before this message". */
  /** `steered`: sent while the agent worked; it joined that turn (no rewind point of its own). */
  | { type: "user"; key: string; seq: number; text: string; messageId: string | null; attachments: Attachment[]; steered: boolean }
  | { type: "agent"; key: string; text: string }
  | { type: "thought"; key: string; text: string }
  | {
      type: "tool";
      key: string;
      toolCallId: string;
      title: string;
      kind: string;
      status: string; // pending | in_progress | completed | failed
      content: ToolContent[];
      locations: string[];
      /** What a subagent (Task/Agent tool) did inside this call. */
      steps: SubagentStep[];
      /** Claude Code's task tracking for this call (subagents, background commands). */
      task: TaskInfo | null;
    }
  /** A task with no tool card in view (e.g. it outlived the turn that started it). */
  | { type: "task"; key: string; task: TaskInfo }
  | { type: "plan"; key: string; entries: PlanEntry[] }
  | {
      type: "permission";
      key: string;
      requestId: string;
      title: string;
      options: PermissionOption[];
      /** Claude's plan when it asks to leave plan mode (ExitPlanMode). */
      plan: string | null;
      /** undefined while waiting; null when cancelled. */
      chosen: string | null | undefined;
    }
  | {
      type: "question";
      key: string;
      requestId: string;
      questions: AgentQuestion[];
      /** undefined while waiting; null when dismissed or cancelled. */
      answers: QuestionAnswers | null | undefined;
    }
  /** Output of an agent's built-in info command (e.g. Claude's /context, /usage). */
  | { type: "command_output"; key: string; text: string }
  | { type: "turn_end"; key: string; stopReason: string; stats: TurnStats | null }
  | { type: "error"; key: string; message: string }
  | { type: "notice"; key: string; message: string };

export interface TranscriptMeta {
  /** Slash commands the agent advertises. */
  commands: { name: string; description: string }[];
  currentMode: string | null;
  /** Title the agent suggested via session_info_update. */
  title: string | null;
}

export interface Transcript {
  items: TranscriptItem[];
  meta: TranscriptMeta;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Text of an ACP ContentBlock; non-text blocks become a short placeholder. */
export function contentText(block: unknown): string {
  if (!isObj(block)) return "";
  switch (block.type) {
    case "text":
      return str(block.text) ?? "";
    case "image":
      return "[image]";
    case "audio":
      return "[audio]";
    case "resource_link":
      return `[${str(block.name) ?? str(block.uri) ?? "link"}]`;
    case "resource": {
      const r = isObj(block.resource) ? block.resource : {};
      return str(r.text) ?? `[${str(r.uri) ?? "resource"}]`;
    }
    default:
      return "";
  }
}

function toolContent(list: unknown): ToolContent[] {
  if (!Array.isArray(list)) return [];
  const out: ToolContent[] = [];
  for (const c of list) {
    if (!isObj(c)) continue;
    if (c.type === "content") {
      const text = contentText(c.content);
      if (text) out.push({ type: "text", text });
    } else if (c.type === "diff") {
      out.push({ type: "diff", path: str(c.path) ?? "", oldText: str(c.oldText), newText: str(c.newText) ?? "" });
    } else if (c.type === "terminal") {
      out.push({ type: "terminal", terminalId: str(c.terminalId) ?? "" });
    }
  }
  return out;
}

function locations(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter(isObj)
    .map((l) => (typeof l.line === "number" ? `${str(l.path) ?? ""}:${l.line}` : (str(l.path) ?? "")))
    .filter(Boolean);
}

export function reduceTranscript(events: StoredEvent[]): Transcript {
  const items: TranscriptItem[] = [];
  const meta: TranscriptMeta = { commands: [], currentMode: null, title: null };
  const tools = new Map<string, Extract<TranscriptItem, { type: "tool" }>>();
  /** Every tool card by id, across turns (Claude's ids are unique), for subagent steps and late task updates. */
  const anyTool = new Map<string, Extract<TranscriptItem, { type: "tool" }>>();
  const tasks = new Map<string, TaskInfo>();
  const permissions = new Map<string, Extract<TranscriptItem, { type: "permission" }>>();
  let lastUserIndex = -1;

  const questions = new Map<string, Extract<TranscriptItem, { type: "question" }>>();

  const last = () => items[items.length - 1];
  /** The turn is over (ended, stopped, failed, or cut off by a restart): a tool it left unfinished never will. */
  const endOpenTools = () => {
    for (const t of tools.values()) if (t.status === "pending" || t.status === "in_progress") t.status = "failed";
  };
  const appendText =(type: "agent" | "thought" | "user", key: string, text: string) => {
    if (!text) return;
    const l = last();
    if (l && l.type === type) l.text += text;
    else if (type === "user") items.push({ type, key, seq: Number(key), text, messageId: null, attachments: [], steered: false });
    else items.push({ type, key, text });
  };

  for (const { seq, event } of events) {
    const key = String(seq);
    switch (event.kind) {
      case "user":
        items.push({
          type: "user",
          key,
          seq,
          text: event.text,
          messageId: event.messageId ?? null,
          attachments: event.attachments ?? [],
          steered: event.steered === true,
        });
        lastUserIndex = items.length - 1;
        // Tool call ids only need to be unique within a turn; agents may reuse them later.
        tools.clear();
        break;
      case "turn_end":
        endOpenTools();
        items.push({ type: "turn_end", key, stopReason: event.stopReason, stats: event.stats ?? null });
        break;
      case "error":
        endOpenTools();
        items.push({ type: "error", key, message: event.message });
        break;
      case "notice":
        items.push({ type: "notice", key, message: event.message });
        break;
      case "permission": {
        const tc = event.toolCall ?? {};
        const id = str(tc.toolCallId);
        const title = str(tc.title) ?? (id ? tools.get(id)?.title : undefined) ?? "The agent wants to run a tool";
        const plan = str(tc.plan);
        const item = { type: "permission" as const, key, requestId: event.requestId, title, options: event.options, plan, chosen: undefined };
        permissions.set(event.requestId, item);
        items.push(item);
        break;
      }
      case "permission_resolved": {
        const p = permissions.get(event.requestId);
        if (p) p.chosen = event.optionId;
        break;
      }
      case "question": {
        const item = { type: "question" as const, key, requestId: event.requestId, questions: event.questions, answers: undefined };
        questions.set(event.requestId, item);
        items.push(item);
        break;
      }
      case "question_resolved": {
        const q = questions.get(event.requestId);
        if (q) q.answers = event.answers;
        break;
      }
      case "rewind": {
        if (event.conversation) {
          // Hide the rewound message and everything after it (items are keyed by their first event's seq).
          for (let i = items.length - 1; i >= 0; i--) if (Number(items[i]!.key) >= event.toSeq) items.splice(i, 1);
          tools.clear();
          lastUserIndex = items.map((i) => i.type).lastIndexOf("user");
        }
        const files = event.filesChanged.length;
        const restored = `${files} file${files === 1 ? "" : "s"} restored`;
        const message = event.conversation
          ? event.code
            ? `Rewound the conversation and code (${restored})`
            : "Rewound the conversation"
          : `Rewound code only (${restored}); the conversation is unchanged`;
        items.push({ type: "notice", key, message });
        break;
      }
      case "update": {
        const u = event.update;
        switch (u.sessionUpdate) {
          case "agent_message_chunk":
            appendText("agent", key, contentText(u.content));
            break;
          case "agent_thought_chunk":
            appendText("thought", key, contentText(u.content));
            break;
          case "user_message_chunk":
            appendText("user", key, contentText(u.content));
            break;
          case "tool_call": {
            const id = str(u.toolCallId) ?? key;
            const existing = tools.get(id);
            const item = existing ?? {
              type: "tool" as const,
              key,
              toolCallId: id,
              title: "",
              kind: "other",
              status: "pending",
              content: [],
              locations: [],
              steps: [],
              task: null,
            };
            item.title = str(u.title) ?? item.title;
            item.kind = str(u.kind) ?? item.kind;
            item.status = str(u.status) ?? item.status;
            if (u.content !== undefined) item.content = toolContent(u.content);
            if (u.locations !== undefined) item.locations = locations(u.locations);
            if (!existing) {
              tools.set(id, item);
              anyTool.set(id, item);
              items.push(item);
            }
            break;
          }
          case "subagent_update": {
            const parent = anyTool.get(str(u.toolCallId) ?? "");
            if (parent && isObj(u.update)) applySubagentStep(parent.steps, u.update);
            break;
          }
          case "task_update": {
            const taskId = str(u.taskId);
            if (!taskId) break;
            const prev = tasks.get(taskId);
            const task: TaskInfo = prev ?? {
              taskId,
              description: "",
              status: "running",
              taskType: null,
              background: false,
              summary: null,
              lastTool: null,
              tokens: null,
              toolUses: null,
              durationMs: null,
            };
            task.description = str(u.description) || task.description;
            task.status = str(u.status) ?? task.status;
            task.taskType = str(u.taskType) ?? task.taskType;
            if (typeof u.background === "boolean") task.background = u.background;
            task.summary = str(u.summary) ?? task.summary;
            task.lastTool = str(u.lastTool) ?? task.lastTool;
            for (const k of ["tokens", "toolUses", "durationMs"] as const) if (typeof u[k] === "number") task[k] = u[k] as number;
            if (prev) break; // already shown (objects are shared)
            tasks.set(taskId, task);
            const parent = anyTool.get(str(u.toolCallId) ?? "");
            if (parent) parent.task = task;
            else items.push({ type: "task", key, task });
            break;
          }
          case "compacted": {
            const pre = typeof u.preTokens === "number" ? u.preTokens : null;
            const post = typeof u.postTokens === "number" ? u.postTokens : null;
            const k = (n: number) => `${Math.round(n / 1000)}k`;
            const sizes = pre !== null ? ` (${k(pre)}${post !== null ? ` → ${k(post)}` : ""} tokens)` : "";
            items.push({ type: "notice", key, message: `${u.trigger === "manual" ? "Conversation compacted" : "Conversation compacted automatically"}${sizes}` });
            break;
          }
          case "tool_call_update": {
            const id = str(u.toolCallId);
            const t = id ? tools.get(id) : undefined;
            if (!t) break;
            if (str(u.title)) t.title = str(u.title)!;
            if (str(u.kind)) t.kind = str(u.kind)!;
            if (str(u.status)) t.status = str(u.status)!;
            if (Array.isArray(u.content)) t.content = toolContent(u.content);
            if (Array.isArray(u.locations)) t.locations = locations(u.locations);
            break;
          }
          case "plan": {
            const entries: PlanEntry[] = (Array.isArray(u.entries) ? u.entries : []).filter(isObj).map((e) => ({
              content: str(e.content) ?? "",
              status: str(e.status) ?? "pending",
              priority: str(e.priority) ?? "medium",
            }));
            // One live plan per turn: replace the latest plan since the last user message.
            let idx = -1;
            for (let i = items.length - 1; i > lastUserIndex; i--) if (items[i]!.type === "plan") idx = i;
            if (idx >= 0) (items[idx] as Extract<TranscriptItem, { type: "plan" }>).entries = entries;
            else items.push({ type: "plan", key, entries });
            break;
          }
          case "available_commands_update":
            meta.commands = (Array.isArray(u.availableCommands) ? u.availableCommands : [])
              .filter(isObj)
              .map((c) => ({ name: str(c.name) ?? "", description: str(c.description) ?? "" }))
              .filter((c) => c.name);
            break;
          case "current_mode_update":
            meta.currentMode = str(u.currentModeId) ?? meta.currentMode;
            break;
          case "session_info_update":
            meta.title = str(u.title) ?? meta.title;
            break;
          case "command_output": {
            // Strip terminal colour codes some commands include.
            const out = (str(u.text) ?? "").replace(/\x1b\[[0-9;]*m/g, "").trim();
            if (out) items.push({ type: "command_output", key, text: out });
            break;
          }
          default:
            break;
        }
        break;
      }
    }
  }
  return { items, meta };
}

function applySubagentStep(steps: SubagentStep[], u: Obj) {
  switch (u.sessionUpdate) {
    case "agent_message_chunk": {
      const text = contentText(u.content);
      if (!text) return;
      const l = steps[steps.length - 1];
      if (l?.type === "text") l.text += text;
      else steps.push({ type: "text", text });
      return;
    }
    case "tool_call": {
      const id = str(u.toolCallId);
      if (!id || steps.some((s) => s.type === "tool" && s.toolCallId === id)) return;
      steps.push({ type: "tool", toolCallId: id, title: str(u.title) ?? "", kind: str(u.kind) ?? "other", status: str(u.status) ?? "pending" });
      return;
    }
    case "tool_call_update": {
      const step = steps.find((s): s is Extract<SubagentStep, { type: "tool" }> => s.type === "tool" && s.toolCallId === str(u.toolCallId));
      if (step && str(u.status)) step.status = str(u.status)!;
      return;
    }
  }
}

/** True when two stored events can be merged into one (streamed text chunks). */
export function canCoalesce(prev: StoredEvent["event"], next: StoredEvent["event"]): boolean {
  if (prev.kind !== "update" || next.kind !== "update") return false;
  const a = prev.update;
  const b = next.update;
  const kinds = ["agent_message_chunk", "agent_thought_chunk"];
  if (a.sessionUpdate !== b.sessionUpdate || !kinds.includes(String(a.sessionUpdate))) return false;
  return isObj(a.content) && isObj(b.content) && a.content.type === "text" && b.content.type === "text";
}

/** Merges `next` into `prev` (both must pass canCoalesce). */
export function coalesce(prev: StoredEvent["event"], next: StoredEvent["event"]): StoredEvent["event"] {
  if (prev.kind !== "update" || next.kind !== "update") return prev;
  const a = prev.update.content as Obj;
  const b = next.update.content as Obj;
  return { kind: "update", update: { ...prev.update, content: { ...a, text: `${str(a.text) ?? ""}${str(b.text) ?? ""}` } } };
}

export interface RewindPlan {
  /** The agent's id for the user message being rewound to (Claude: user message UUID). */
  messageId: string;
  text: string;
  /** Images that were sent with it, so an edited message can include them again. */
  attachments: Attachment[];
  /** Checkpoint of the last turn kept, or null when rewinding to the first message (start over empty). */
  resumeAt: string | null;
}

/**
 * Where a rewind to just before the user message at `seq` lands, using the conversation as currently shown:
 * earlier conversation rewinds hide everything from their target up to the rewind itself.
 */
export function planRewind(events: StoredEvent[], seq: number, conversation = true): RewindPlan {
  let visible = events;
  for (const e of events) {
    if (e.event.kind === "rewind" && e.event.conversation) {
      const to = e.event.toSeq;
      visible = visible.filter((x) => x.seq < to || x.seq >= e.seq);
    }
  }
  const target = visible.find((e) => e.seq === seq);
  if (!target || target.event.kind !== "user") throw new Error("That message is no longer in the conversation");
  if (!target.event.messageId) throw new Error("This message was sent before rewind support and can't be rewound to");
  const previousTurn = [...visible].reverse().find((e) => e.seq < seq && e.event.kind === "turn_end");
  const resumeAt = previousTurn?.event.kind === "turn_end" ? (previousTurn.event.checkpoint ?? null) : null;
  // Only a conversation rewind needs a fork point; restoring code uses the message id alone.
  if (conversation && previousTurn && !resumeAt) throw new Error("The turn before this message has no checkpoint to rewind to");
  return { messageId: target.event.messageId, text: target.event.text, attachments: target.event.attachments ?? [], resumeAt };
}
