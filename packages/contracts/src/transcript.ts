import type { PermissionOption, StoredEvent } from "./model.ts";

/**
 * Turns a session's stored events (our own events plus raw ACP
 * `session/update` payloads) into display items. Pure, so the UI and tests
 * share it. Unknown update kinds are ignored, so newer agents don't break us.
 */

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "diff"; path: string; oldText: string | null; newText: string }
  | { type: "terminal"; terminalId: string };

export interface PlanEntry {
  content: string;
  status: string; // pending | in_progress | completed
  priority: string;
}

export type TranscriptItem =
  | { type: "user"; key: string; text: string }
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
    }
  | { type: "plan"; key: string; entries: PlanEntry[] }
  | {
      type: "permission";
      key: string;
      requestId: string;
      title: string;
      options: PermissionOption[];
      /** undefined while waiting; null when cancelled. */
      chosen: string | null | undefined;
    }
  | { type: "turn_end"; key: string; stopReason: string }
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
  const permissions = new Map<string, Extract<TranscriptItem, { type: "permission" }>>();
  let lastUserIndex = -1;

  const last = () => items[items.length - 1];
  const appendText = (type: "agent" | "thought" | "user", key: string, text: string) => {
    if (!text) return;
    const l = last();
    if (l && l.type === type) l.text += text;
    else items.push({ type, key, text });
  };

  for (const { seq, event } of events) {
    const key = String(seq);
    switch (event.kind) {
      case "user":
        items.push({ type: "user", key, text: event.text });
        lastUserIndex = items.length - 1;
        // Tool call ids only need to be unique within a turn; agents may reuse them later.
        tools.clear();
        break;
      case "turn_end":
        items.push({ type: "turn_end", key, stopReason: event.stopReason });
        break;
      case "error":
        items.push({ type: "error", key, message: event.message });
        break;
      case "notice":
        items.push({ type: "notice", key, message: event.message });
        break;
      case "permission": {
        const tc = event.toolCall ?? {};
        const id = str(tc.toolCallId);
        const title = str(tc.title) ?? (id ? tools.get(id)?.title : undefined) ?? "The agent wants to run a tool";
        const item = { type: "permission" as const, key, requestId: event.requestId, title, options: event.options, chosen: undefined };
        permissions.set(event.requestId, item);
        items.push(item);
        break;
      }
      case "permission_resolved": {
        const p = permissions.get(event.requestId);
        if (p) p.chosen = event.optionId;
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
            };
            item.title = str(u.title) ?? item.title;
            item.kind = str(u.kind) ?? item.kind;
            item.status = str(u.status) ?? item.status;
            if (u.content !== undefined) item.content = toolContent(u.content);
            if (u.locations !== undefined) item.locations = locations(u.locations);
            if (!existing) {
              tools.set(id, item);
              items.push(item);
            }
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
          default:
            break;
        }
        break;
      }
    }
  }
  return { items, meta };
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
