/**
 * Pure helpers that turn Claude Agent SDK data into the transcript's update
 * shape (the same `session/update` objects every other agent produces), so the
 * hub and UI treat Claude like any other agent. No SDK runtime imports here.
 */
import path from "node:path";
import { LOCATION_SERVER, LocationToolName } from "@projai/contracts";

type Obj = Record<string, unknown>;
export type Update = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const text = (t: string) => ({ type: "text", text: t });

function rel(cwd: string, p: string | null): string {
  if (!p) return "";
  const r = path.relative(cwd, p);
  return r && !r.startsWith("..") && !path.isAbsolute(r) ? r : p;
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export interface ToolView {
  title: string;
  kind: string; // read | edit | delete | move | search | execute | think | fetch | other
  content: Obj[];
  locations: { path: string; line?: number }[];
}

/** projAI's location tools act on another computer: say where ("Edit src/api.ts in backend on lab-server"). */
function describeLocationTool(tool: string, input: Obj, computers: Record<string, string>): ToolView {
  const label = str(input.location) ?? "?";
  const where = computers[label] ? `in ${label} on ${computers[label]}` : `in ${label}`;
  const p = str(input.path) ?? ".";
  switch (tool) {
    case "read_file":
      return { title: `Read ${p} ${where}`, kind: "read", content: [], locations: [] };
    case "list_files":
      return { title: `List ${str(input.pattern) ?? "files"} ${where}`, kind: "search", content: [], locations: [] };
    case "search_files":
      return { title: `Search for ${clip(str(input.pattern) ?? "", 80)} ${where}`, kind: "search", content: [], locations: [] };
    case "write_file":
      return { title: `Write ${p} ${where}`, kind: "edit", content: [{ type: "diff", path: `${label}:${p}`, oldText: null, newText: str(input.content) ?? "" }], locations: [] };
    case "edit_file":
      return {
        title: `Edit ${p} ${where}`,
        kind: "edit",
        content: [{ type: "diff", path: `${label}:${p}`, oldText: str(input.old_string) ?? "", newText: str(input.new_string) ?? "" }],
        locations: [],
      };
    case "run_command":
      return {
        title: `Run ${clip(str(input.command) ?? "a command", 80)} ${where}`,
        kind: "execute",
        content: str(input.command) ? [{ type: "content", content: text(`$ ${input.command}`) }] : [],
        locations: [],
      };
    default:
      return { title: `${tool} ${where}`, kind: "other", content: [], locations: [] };
  }
}

/**
 * Title, kind, diff content and file locations for one Claude tool call. `computers` names the computer of each
 * of the session's other locations (by label), for projAI's location tools.
 */
export function describeTool(name: string, input: Obj, cwd: string, computers: Record<string, string> = {}): ToolView {
  if (name.startsWith(`mcp__${LOCATION_SERVER}__`)) return describeLocationTool(name.slice(`mcp__${LOCATION_SERVER}__`.length), input, computers);
  // The plugin's MCP server serves the location tools too (next to the issue tools).
  const plugin = /^mcp__plugin_projai_projai__(.+)$/.exec(name)?.[1];
  if (plugin && (LocationToolName.options as readonly string[]).includes(plugin)) return describeLocationTool(plugin, input, computers);
  const file = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path);
  const loc = file ? [{ path: file, ...(typeof input.offset === "number" ? { line: input.offset } : {}) }] : [];
  switch (name) {
    case "Bash":
      return { title: clip(str(input.description) ?? str(input.command) ?? "Run command", 120), kind: "execute", content: str(input.command) ? [{ type: "content", content: text(`$ ${input.command}`) }] : [], locations: [] };
    case "Read":
      return { title: `Read ${rel(cwd, file)}`, kind: "read", content: [], locations: loc };
    case "Edit":
      return {
        title: `Edit ${rel(cwd, file)}`,
        kind: "edit",
        content: [{ type: "diff", path: rel(cwd, file), oldText: str(input.old_string) ?? "", newText: str(input.new_string) ?? "" }],
        locations: loc,
      };
    case "MultiEdit":
      return {
        title: `Edit ${rel(cwd, file)}`,
        kind: "edit",
        content: (Array.isArray(input.edits) ? (input.edits as Obj[]) : []).map((e) => ({
          type: "diff",
          path: rel(cwd, file),
          oldText: str(e.old_string) ?? "",
          newText: str(e.new_string) ?? "",
        })),
        locations: loc,
      };
    case "Write":
      return { title: `Write ${rel(cwd, file)}`, kind: "edit", content: [{ type: "diff", path: rel(cwd, file), oldText: null, newText: str(input.content) ?? "" }], locations: loc };
    case "NotebookEdit":
      return { title: `Edit notebook ${rel(cwd, file)}`, kind: "edit", content: [], locations: loc };
    case "Glob":
      return { title: `Find ${str(input.pattern) ?? ""}`, kind: "search", content: [], locations: [] };
    case "Grep":
      return { title: `Search for ${clip(str(input.pattern) ?? "", 80)}`, kind: "search", content: [], locations: [] };
    case "WebFetch":
      return { title: `Fetch ${str(input.url) ?? ""}`, kind: "fetch", content: [], locations: [] };
    case "WebSearch":
      return { title: `Search the web: ${clip(str(input.query) ?? "", 80)}`, kind: "fetch", content: [], locations: [] };
    case "Task":
    case "Agent":
      return { title: `Subagent: ${clip(str(input.description) ?? str(input.subagent_type) ?? "task", 80)}`, kind: "think", content: [], locations: [] };
    default: {
      // projAI's issue tools (the plugin's names, and the earlier in-app ones): say exactly what goes to the tracker.
      const issueTool = /^mcp__(?:plugin_projai_projai|projai)__(.+)$/.exec(name)?.[1];
      switch (issueTool) {
        case "comment_on_issue":
        case "comment_on_work_item":
          return { title: "Post a comment on the issue", kind: "other", content: [{ type: "content", content: text(str(input.body) ?? "") }], locations: [] };
        case "set_issue_status":
        case "set_work_item_status":
          return { title: `Set the issue's status to "${str(input.status) ?? "?"}"`, kind: "other", content: [], locations: [] };
        case "log_time_on_issue":
        case "log_time_on_work_item":
          return {
            title: `Log ${typeof input.hours === "number" ? input.hours : "?"} h on the issue`,
            kind: "other",
            content: str(input.comment) ? [{ type: "content", content: text(str(input.comment)!) }] : [],
            locations: [],
          };
        case "read_issue":
        case "read_work_item":
          return { title: "Read the issue", kind: "read", content: [], locations: [] };
      }
      const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
      return { title: mcp ? `${mcp[1]}: ${mcp[2]}` : name, kind: "other", content: [], locations: [] };
    }
  }
}

/** TodoWrite is Claude's plan: show it as the plan, not as a tool card. */
export function todosToPlan(input: Obj): Update | null {
  if (!Array.isArray(input.todos)) return null;
  return {
    sessionUpdate: "plan",
    entries: (input.todos as Obj[]).map((t) => ({
      content: str(t.content) ?? str(t.activeForm) ?? "",
      status: str(t.status) ?? "pending",
      priority: str(t.priority) ?? "medium",
    })),
  };
}

export function toolCallUpdate(id: string, name: string, input: Obj, cwd: string, computers: Record<string, string> = {}): Update {
  const v = describeTool(name, input, cwd, computers);
  return { sessionUpdate: "tool_call", toolCallId: id, title: v.title, kind: v.kind, status: "pending", content: v.content, locations: v.locations, rawInput: input };
}

const RESULT_LIMIT = 2000;

/** The text of a tool_result block's content (string or content blocks). */
export function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Obj[])
    .map((b) => (b.type === "text" ? (str(b.text) ?? "") : b.type === "image" ? "[image]" : ""))
    .filter(Boolean)
    .join("\n");
}

/**
 * Update for a finished tool call. Edits keep their diff (already shown);
 * reads don't repeat file contents; everything else shows a clipped result.
 */
export function toolResultUpdate(id: string, toolKind: string | undefined, block: Obj): Update {
  const failed = block.is_error === true;
  const out = toolResultText(block.content).trim();
  const showText = failed || (toolKind !== "edit" && toolKind !== "read");
  return {
    sessionUpdate: "tool_call_update",
    toolCallId: id,
    status: failed ? "failed" : "completed",
    ...(showText && out ? { content: [{ type: "content", content: text(clip(out, RESULT_LIMIT)) }] } : {}),
  };
}

export function commandsUpdate(commands: { name: string; description: string }[]): Update {
  return { sessionUpdate: "available_commands_update", availableCommands: commands.map((c) => ({ name: c.name, description: c.description })) };
}

/** Maps an SDK `result` message to a stop reason, or an error message for failed turns. */
export function turnOutcome(result: Obj, cancelled: boolean): { stopReason: string } | { error: string } {
  if (cancelled) return { stopReason: "cancelled" };
  const subtype = str(result.subtype);
  if (subtype === "error_max_turns") return { stopReason: "max_turn_requests" };
  if (result.is_error === true || (subtype && subtype !== "success")) {
    const errors = Array.isArray(result.errors) ? (result.errors as unknown[]).map(String).join("; ") : "";
    return { error: str(result.result) || errors || `Claude Code stopped (${subtype ?? "error"})` };
  }
  return { stopReason: "end_turn" };
}

/** A message from a Claude Code session file (the SDK's SessionMessage). */
export interface HistoryMessage {
  type: string;
  uuid: string;
  message: unknown;
  parent_tool_use_id: string | null;
}

type HistoryEvent =
  | { kind: "user"; text: string; messageId: string }
  | { kind: "update"; update: Update }
  | { kind: "turn_end"; stopReason: string; checkpoint: string | null };

const tagged = (s: string, tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(s)?.[1]?.trim() ?? null;

/**
 * A saved Claude Code conversation as transcript events, in the shapes the live driver produces: user messages
 * (with their UUIDs, so rewind works), the agent's text, thinking, tool calls and results, and a turn_end with a
 * checkpoint before each new prompt. Subagent steps (if the file has them) go inside their tool card, as live.
 */
export function historyEvents(messages: readonly HistoryMessage[], cwd: string): HistoryEvent[] {
  const out: HistoryEvent[] = [];
  const toolKinds = new Map<string, string>();
  let lastEntry: string | null = null;
  let inTurn = false;
  const endTurn = (stopReason = "end_turn") => {
    if (inTurn) out.push({ kind: "turn_end", stopReason, checkpoint: lastEntry });
    inTurn = false;
  };
  const userText = (text: string, uuid: string) => {
    endTurn();
    out.push({ kind: "user", text, messageId: uuid });
    inTurn = true;
  };

  for (const m of messages) {
    if (m.parent_tool_use_id) {
      for (const u of subagentUpdates(m as unknown as Obj, cwd)) out.push({ kind: "update", update: { sessionUpdate: "subagent_update", toolCallId: m.parent_tool_use_id, update: u } });
      continue;
    }
    const content = (m.message as { content?: unknown } | null)?.content;
    if (m.type === "user") {
      if (typeof content === "string") {
        const command = tagged(content, "command-name");
        const stdout = tagged(content, "local-command-stdout");
        if (command) userText([command, tagged(content, "command-args")].filter(Boolean).join(" "), m.uuid);
        else if (stdout !== null) {
          if (stdout) out.push({ kind: "update", update: { sessionUpdate: "command_output", text: stdout } });
        } else if (/^\[Request interrupted/.test(content)) endTurn("cancelled");
        else userText(content, m.uuid);
      } else if (Array.isArray(content)) {
        const blocks = content as Obj[];
        const texts = blocks.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text as string);
        const images = blocks.filter((b) => b.type === "image").length;
        for (const b of blocks) {
          if (b.type !== "tool_result") continue;
          const id = String(b.tool_use_id);
          const kind = toolKinds.get(id);
          if (kind !== "plan") out.push({ kind: "update", update: toolResultUpdate(id, kind, b) });
        }
        const interrupted = texts.some((t) => /^\[Request interrupted/.test(t));
        if (interrupted) endTurn("cancelled");
        else if (texts.length || images) {
          const note = images ? `${texts.length ? "\n\n" : ""}(${images} image${images > 1 ? "s" : ""})` : "";
          userText(`${texts.join("\n\n")}${note}`, m.uuid);
        }
      }
      lastEntry = m.uuid;
      continue;
    }
    if (m.type !== "assistant") continue;
    lastEntry = m.uuid;
    for (const b of (Array.isArray(content) ? content : []) as Obj[]) {
      if (b.type === "text" && typeof b.text === "string") out.push({ kind: "update", update: { sessionUpdate: "agent_message_chunk", content: text(b.text) } });
      else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking) {
        out.push({ kind: "update", update: { sessionUpdate: "agent_thought_chunk", content: text(b.thinking) } });
      } else if (b.type === "tool_use") {
        const id = String(b.id);
        const name = String(b.name);
        const input = (b.input ?? {}) as Obj;
        if (name === "ExitPlanMode") toolKinds.set(id, "plan");
        else if (name === "TodoWrite") {
          const plan = todosToPlan(input);
          if (plan) out.push({ kind: "update", update: plan });
          toolKinds.set(id, "plan");
        } else {
          const update = toolCallUpdate(id, name, input, cwd);
          toolKinds.set(id, String(update.kind));
          out.push({ kind: "update", update });
        }
      }
    }
  }
  endTurn();
  return out;
}

/**
 * A subagent's message (one with parent_tool_use_id) as steps for its tool card: what it said, the tools it ran,
 * and how they ended. Kept small: no tool inputs or outputs, which the subagent's summary covers.
 */
export function subagentUpdates(m: Obj, cwd: string): Update[] {
  const content = (m.message as Obj | undefined)?.content;
  const blocks = (Array.isArray(content) ? content : []) as Obj[];
  const out: Update[] = [];
  if (m.type === "assistant") {
    for (const b of blocks) {
      if (b.type === "text" && typeof b.text === "string" && b.text.trim()) out.push({ sessionUpdate: "agent_message_chunk", content: text(b.text) });
      else if (b.type === "tool_use") {
        const v = describeTool(String(b.name), (b.input ?? {}) as Obj, cwd);
        out.push({ sessionUpdate: "tool_call", toolCallId: String(b.id), title: v.title, kind: v.kind, status: "pending" });
      }
    }
  } else if (m.type === "user") {
    for (const b of blocks) {
      if (b.type === "tool_result") out.push({ sessionUpdate: "tool_call_update", toolCallId: String(b.tool_use_id), status: b.is_error === true ? "failed" : "completed" });
    }
  }
  return out;
}

const TASK_STATUS: Record<string, string> = { killed: "stopped", pending: "running", paused: "running" };

/**
 * Claude Code's task messages (subagents, background commands) as one `task_update` shape. Housekeeping tasks
 * Claude Code marks as ambient or hidden are skipped, as it asks hosts to.
 */
export function taskUpdate(s: Obj): Update | null {
  const subtype = str(s.subtype);
  if (!subtype || !["task_started", "task_progress", "task_notification", "task_updated"].includes(subtype)) return null;
  if (s.skip_transcript === true || s.ambient === true) return null;
  const taskId = str(s.task_id);
  if (!taskId) return null;
  const usage = (s.usage ?? {}) as Obj;
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  const base: Update = { sessionUpdate: "task_update", taskId, toolCallId: str(s.tool_use_id) ?? undefined };
  switch (subtype) {
    case "task_started":
      return {
        ...base,
        status: "running",
        description: str(s.description) ?? "",
        taskType: str(s.task_type) ?? (str(s.subagent_type) ? "local_agent" : null),
        background: s.is_backgrounded === true,
      };
    case "task_progress":
      return {
        ...base,
        status: "running",
        summary: str(s.summary) ?? undefined,
        lastTool: str(s.last_tool_name) ?? undefined,
        tokens: num(usage.total_tokens),
        toolUses: num(usage.tool_uses),
        durationMs: num(usage.duration_ms),
      };
    case "task_notification":
      return {
        ...base,
        status: str(s.status) ?? "completed",
        summary: str(s.summary) || undefined,
        tokens: num(usage.total_tokens),
        toolUses: num(usage.tool_uses),
        durationMs: num(usage.duration_ms),
      };
    default: {
      const patch = (s.patch ?? {}) as Obj;
      const status = str(patch.status);
      return {
        ...base,
        ...(status ? { status: TASK_STATUS[status] ?? status } : {}),
        ...(typeof patch.is_backgrounded === "boolean" ? { background: patch.is_backgrounded } : {}),
        ...(str(patch.error) ? { summary: str(patch.error) } : {}),
      };
    }
  }
}
