import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PermissionOption } from "@projai/contracts";
import { ClaudeDriver, claudeDefaultMode, type QueryFn } from "../src/claude.ts";
import { describeTool, turnOutcome } from "../src/claudeMap.ts";

/**
 * The Claude driver against a scripted stand-in for the Agent SDK's query():
 * it records the options projAI passes, yields Claude-style messages per
 * prompt, and calls canUseTool like Claude Code does. (Real Claude runs were
 * checked by hand; they need a login and cost model calls.)
 */

type Obj = Record<string, unknown>;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-claude-"));
let lastOptions: Obj = {};
let interrupted = 0;
let costRuns = 0;
const rewound: string[] = [];
const controlCalls: string[] = [];

/** Script: what "Claude" does for each prompt text. */
type Ctx = { emit: (m: Obj) => void; canUseTool: (n: string, i: Obj, o: Obj) => Promise<Obj>; waitInterrupt: () => Promise<void> };
const scripts: Record<string, (c: Ctx) => Promise<void>> = {
  hi: async ({ emit }) => {
    emit({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id: "m1" } } });
    for (const t of ["Hel", "lo"]) emit({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } });
    // The full message repeats the streamed text; it must not be shown twice.
    emit({ type: "assistant", uuid: "entry-hi", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "Hello" }] } });
    emit({ type: "result", subtype: "success", is_error: false, result: "Hello" });
  },
  ask: async ({ emit, canUseTool }) => {
    const questions = [{ question: "Tea or coffee?", header: "Drink", multiSelect: false, options: [{ label: "Tea", description: "Leaves" }, { label: "Coffee", description: "Beans" }] }];
    const d = await canUseTool("AskUserQuestion", { questions }, { signal: new AbortController().signal, toolUseID: "q1" });
    const answer = d.behavior === "allow" ? ((d.updatedInput as Obj).answers as Obj)["Tea or coffee?"] : `dismissed: ${String(d.message)}`;
    emit({ type: "assistant", uuid: "entry-ask", parent_tool_use_id: null, message: { id: "m6", content: [{ type: "text", text: `You said ${String(answer)}` }] } });
    emit({ type: "result", subtype: "success", is_error: false });
  },
  plan: async ({ emit, canUseTool }) => {
    emit({ type: "system", subtype: "status", status: null, permissionMode: "plan" }); // Claude entered plan mode itself
    emit({ type: "assistant", uuid: "entry-plan", parent_tool_use_id: null, message: { id: "m7", content: [{ type: "tool_use", id: "p1", name: "ExitPlanMode", input: { plan: "1. Do it" } }] } });
    const d = await canUseTool("ExitPlanMode", { plan: "1. Do it" }, { signal: new AbortController().signal, toolUseID: "p1" });
    emit({ type: "assistant", uuid: "entry-plan2", parent_tool_use_id: null, message: { id: "m8", content: [{ type: "text", text: d.behavior === "allow" ? "Coding now" : String(d.message) }] } });
    emit({ type: "result", subtype: "success", is_error: false });
  },
  costly: async ({ emit }) => {
    emit({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.92, resetsAt: 1795576800 } });
    emit({ type: "assistant", uuid: "entry-c", parent_tool_use_id: null, message: { id: "mc", content: [{ type: "text", text: "ok" }] } });
    costRuns++;
    // Like Claude Code: total_cost_usd is a running total for the process.
    emit({ type: "result", subtype: "success", is_error: false, duration_ms: 1500, total_cost_usd: 0.002 * costRuns,
      usage: { input_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 10, output_tokens: 5 } });
  },
  "look at @notes.md": async ({ emit }) => {
    emit({ type: "result", subtype: "success", is_error: false });
  },
  ctx: async ({ emit }) => {
    emit({ type: "system", subtype: "local_command_output", content: "Context: 12% used" });
    emit({ type: "result", subtype: "success", is_error: false });
  },
  edit: async ({ emit, canUseTool }) => {
    emit({ type: "assistant", parent_tool_use_id: null, message: { id: "m2", content: [
      { type: "tool_use", id: "todo1", name: "TodoWrite", input: { todos: [{ content: "Edit file", status: "in_progress" }] } },
      { type: "tool_use", id: "t1", name: "Edit", input: { file_path: path.join(tmp, "a.ts"), old_string: "x", new_string: "y" } },
    ] } });
    const decision = await canUseTool("Edit", { file_path: path.join(tmp, "a.ts") }, { signal: new AbortController().signal, title: "Edit a.ts", toolUseID: "t1", suggestions: [{ type: "addRules" }] });
    const ok = decision.behavior === "allow";
    emit({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: !ok, content: ok ? "done" : "rejected" }] } });
    emit({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "todo1", content: "ok" }] } });
    emit({ type: "assistant", parent_tool_use_id: null, message: { id: "m3", content: [{ type: "text", text: ok ? "Edited." : "Skipped." }] } });
    emit({ type: "result", subtype: "success", is_error: false });
  },
  bash: async ({ emit }) => {
    emit({ type: "assistant", parent_tool_use_id: null, message: { id: "m4", content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "ls", description: "List files" } }] } });
    emit({ type: "assistant", parent_tool_use_id: "b1", message: { id: "sub", content: [{ type: "text", text: "subagent chatter" }] } });
    emit({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "b1", content: [{ type: "text", text: "a.ts\nb.ts" }] }] } });
    emit({ type: "result", subtype: "success", is_error: false });
  },
  wait: async ({ emit, waitInterrupt }) => {
    emit({ type: "assistant", parent_tool_use_id: null, message: { id: "m5", content: [{ type: "text", text: "working…" }] } });
    await waitInterrupt();
    emit({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["interrupted"] });
  },
  agent: async ({ emit }) => {
    emit({ type: "assistant", uuid: "e-a", parent_tool_use_id: null, message: { id: "ma", content: [{ type: "tool_use", id: "a1", name: "Agent", input: { description: "Find tests", subagent_type: "Explore" } }] } });
    emit({ type: "system", subtype: "task_started", task_id: "t1", tool_use_id: "a1", description: "Find tests", subagent_type: "Explore", task_type: "local_agent" });
    emit({ type: "system", subtype: "task_started", task_id: "hk", description: "housekeeping", ambient: true });
    emit({ type: "stream_event", parent_tool_use_id: "a1", event: { type: "content_block_delta", delta: { type: "text_delta", text: "streamed" } } });
    emit({ type: "assistant", parent_tool_use_id: "a1", message: { id: "s1", content: [{ type: "text", text: "Looking around" }, { type: "tool_use", id: "g1", name: "Grep", input: { pattern: "describe(" } }] } });
    emit({ type: "user", parent_tool_use_id: "a1", message: { content: [{ type: "tool_result", tool_use_id: "g1", content: "lots of output" }] } });
    emit({ type: "system", subtype: "task_progress", task_id: "t1", tool_use_id: "a1", description: "Find tests", last_tool_name: "Grep", usage: { total_tokens: 1200, tool_uses: 1, duration_ms: 900 } });
    emit({ type: "system", subtype: "task_notification", task_id: "t1", tool_use_id: "a1", status: "completed", summary: "Found 3 test files", output_file: "", usage: { total_tokens: 1500, tool_uses: 1, duration_ms: 1100 } });
    emit({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "a1", content: "3 files" }] } });
    emit({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 150000, post_tokens: 20000 } });
    emit({ type: "result", subtype: "success", is_error: false });
  },
  // Like Claude Code with promptSuggestions: the guess at your next message comes after the turn's result.
  suggest: async ({ emit }) => {
    emit({ type: "result", subtype: "success", is_error: false });
    emit({ type: "prompt_suggestion", suggestion: "Run the tests", uuid: "s-1", session_id: "x" });
  },
  fail: async ({ emit }) => emit({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" }),
  crash: async () => {
    throw new Error("Claude Code process exited with code 1");
  },
  // Like starting a Monitor: the turn ends, but Claude can wake up later by itself (through `background`).
  watch: async ({ emit }) => {
    background = emit;
    emit({ type: "result", subtype: "success", is_error: false });
  },
  // A long turn, still running while you steer.
  slow: async ({ emit }) => {
    emit({ type: "assistant", uuid: "entry-slow", parent_tool_use_id: null, message: { id: "msl", content: [{ type: "text", text: "Working" }] } });
    await new Promise<void>((r) => (releaseSlow = r));
    emit({ type: "result", subtype: "success", is_error: false });
  },
};
/** Sends messages as "Claude" outside any prompt (set by the `watch` script). */
let background: ((m: Obj) => void) | null = null;

/** Minimal stand-in for the SDK Query object. */
let lastContent: unknown = null;
let mcpEnabled = true;
type Msg = { message: { content: string | Obj[] }; uuid?: string };
const textOf = (msg: Msg) => {
  const c = msg.message.content;
  return typeof c === "string" ? c : String(c.find((b) => b.type === "text")?.text ?? "");
};
/** Every message Claude Code was handed, when it was handed it (before its turn runs). */
const arrivals: { text: string; uuid?: string }[] = [];
const interruptOptions: unknown[] = [];
/** Lets the `slow` script finish its turn. */
let releaseSlow: (() => void) | null = null;
const fakeQuery: QueryFn = ((args: { prompt: AsyncIterable<Msg>; options: Obj }) => {
  lastOptions = args.options;
  const queue: Obj[] = [];
  let wake: (() => void) | null = null;
  let onInterrupt: (() => void) | null = null;
  let failure: Error | null = null;
  let finished = false;
  const emit = (m: Obj) => {
    queue.push(m);
    wake?.();
  };
  // Like Claude Code: messages are taken in as they arrive (steering sends them mid-turn), and run one by one.
  const pending: Msg[] = [];
  let more: (() => void) | null = null;
  let inputEnded = false;
  void (async () => {
    for await (const msg of args.prompt) {
      arrivals.push({ text: textOf(msg), uuid: msg.uuid });
      pending.push(msg);
      more?.();
    }
    inputEnded = true;
    more?.();
  })();
  async function* taken() {
    for (;;) {
      if (pending.length) {
        yield pending.shift()!;
        continue;
      }
      if (inputEnded) return;
      await new Promise<void>((r) => (more = r));
      more = null;
    }
  }
  void (async () => {
    try {
      for await (const msg of taken()) {
        lastContent = msg.message.content;
        const key = textOf(msg);
        const script = scripts[key];
        if (!script) throw new Error(`no script for ${key}`);
        await script({
          emit,
          canUseTool: (n, i, o) => (args.options.canUseTool as (n: string, i: Obj, o: Obj) => Promise<Obj>)(n, i, o),
          waitInterrupt: () => new Promise<void>((r) => (onInterrupt = r)),
        });
      }
    } catch (e) {
      failure = e as Error;
    }
    finished = true;
    wake?.();
  })();
  return {
    supportedCommands: async () => [{ name: "review", description: "Review changes", argumentHint: "" }],
    supportedModels: async () => [
      { value: "default", displayName: "Default (recommended)", description: "Opus", supportsEffort: true, supportedEffortLevels: ["low", "high", "max"] },
      { value: "sonnet", displayName: "Sonnet", description: "Fast", supportsEffort: false },
    ],
    applyFlagSettings: async (o: { effortLevel?: string | null }) => void controlCalls.push(`effort:${o.effortLevel ?? "(default)"}`),
    mcpServerStatus: async () => [
      { name: "github", status: mcpEnabled ? "connected" : "disabled", scope: "user", serverInfo: { name: "gh", version: "1.2" }, tools: [{ name: "create_issue" }] },
      { name: "broken", status: "failed", error: "spawn ENOENT", scope: "project" },
    ],
    reconnectMcpServer: async (n: string) => void controlCalls.push(`reconnect:${n}`),
    setMcpServers: async (servers: Record<string, unknown>) => void controlCalls.push(`mcp:${Object.keys(servers).join(",") || "(none)"}`),
    toggleMcpServer: async (n: string, on: boolean) => {
      controlCalls.push(`toggle:${n}:${on}`);
      mcpEnabled = on;
    },
    setModel: async (m?: string) => void controlCalls.push(`model:${m ?? "(default)"}`),
    setPermissionMode: async (m: string) => void controlCalls.push(`mode:${m}`),
    getContextUsage: async () => ({ totalTokens: 19667, maxTokens: 1000000, percentage: 2 }),
    rewindFiles: async (id: string, o?: { dryRun?: boolean }) => {
      if (o?.dryRun) return id === "no-backup" ? { canRewind: false } : { canRewind: true, filesChanged: ["a.ts"] };
      rewound.push(id);
      // Like the real CLI: a real rewind may not list the files.
      return id === "no-backup" ? { canRewind: false, error: "No file checkpoint for that message" } : { canRewind: true };
    },
    interrupt: async (o?: unknown) => {
      interrupted++;
      interruptOptions.push(o);
      onInterrupt?.();
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (queue.length) {
          yield queue.shift()!;
          continue;
        }
        if (failure) throw failure;
        if (finished) return;
        await new Promise<void>((r) => (wake = r));
        wake = null;
      }
    },
  };
}) as unknown as QueryFn;

const updates: Obj[] = [];
const perms: { requestId: string; toolCall: Obj | null; options: PermissionOption[] }[] = [];
const asks: { requestId: string; questions: unknown[] }[] = [];
const exits: string[] = [];
const selfTurns: Obj[] = [];
const driver = new ClaudeDriver(
  {
    update: (_k, u) => updates.push(u),
    permissionRequest: (_k, requestId, toolCall, options) => perms.push({ requestId, toolCall, options }),
    questionRequest: (_k, requestId, questions) => asks.push({ requestId, questions }),
    exited: (_k, reason) => exits.push(reason),
    selfTurn: (_k, turn) => selfTurns.push(turn),
  },
  () => {},
  fakeQuery,
);
// Usage reports follow every turn; most tests care about the conversation updates.
const convo = () => updates.filter((u) => u.sessionUpdate !== "usage_update" && u.sessionUpdate !== "rate_limit_update");
const kinds = () => convo().map((u) => u.sessionUpdate);
const text = () => updates.filter((u) => u.sessionUpdate === "agent_message_chunk").map((u) => (u.content as Obj).text).join("");

beforeAll(() => {
  process.env.CLAUDE_CODE_EXECUTABLE = process.execPath; // any existing executable
  // Your real ~/.claude settings (e.g. a defaultMode) must not leak into these tests.
  process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude-config");
});
afterAll(() => {
  delete process.env.CLAUDE_CODE_EXECUTABLE;
  delete process.env.CLAUDE_CONFIG_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("default permission mode from your Claude settings", () => {
  it("takes defaultMode like claude does: local project, then project, then user settings", () => {
    const root = fs.mkdtempSync(path.join(tmp, "modes-"));
    const cwd = path.join(root, "repo");
    const config = path.join(root, "config");
    const write = (file: string, defaultMode: string) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ permissions: { defaultMode } }));
    };
    expect(claudeDefaultMode(cwd, config)).toBeNull();
    write(path.join(config, "settings.json"), "bypassPermissions");
    expect(claudeDefaultMode(cwd, config)).toBe("bypassPermissions");
    write(path.join(cwd, ".claude", "settings.json"), "acceptEdits");
    expect(claudeDefaultMode(cwd, config)).toBe("acceptEdits");
    write(path.join(cwd, ".claude", "settings.local.json"), "plan");
    expect(claudeDefaultMode(cwd, config)).toBe("plan");
    // A mode projAI doesn't offer, or a broken file, leaves it to the next file.
    write(path.join(cwd, ".claude", "settings.local.json"), "nonsense");
    fs.writeFileSync(path.join(cwd, ".claude", "settings.json"), "{ not json");
    expect(claudeDefaultMode(cwd, config)).toBe("bypassPermissions");
  });

  it("starts a new session in that mode and shows it in the picker", async () => {
    const config = process.env.CLAUDE_CONFIG_DIR!;
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify({ permissions: { defaultMode: "bypassPermissions" } }));
    try {
      const r = await driver.start("k-mode", tmp, null);
      expect(r.controls?.mode).toBe("bypassPermissions");
      expect(lastOptions).toMatchObject({ permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true });
      await driver.stop("k-mode");
    } finally {
      fs.rmSync(path.join(config, "settings.json"));
    }
  });
});

describe("Claude driver (Agent SDK)", () => {
  let sessionId = "";

  it("starts your claude like the terminal does and reports its commands", async () => {
    const r = await driver.start("k1", tmp, null);
    expect(r.controls).toEqual({
      models: [
        { id: "default", name: "Default (recommended)", description: "Opus" },
        { id: "sonnet", name: "Sonnet", description: "Fast" },
      ],
      model: "default",
      modes: expect.arrayContaining([expect.objectContaining({ id: "plan", name: "Plan" })]),
      mode: "default",
      efforts: [
        expect.objectContaining({ id: "default" }),
        expect.objectContaining({ id: "low", name: "Low effort" }),
        expect.objectContaining({ id: "high" }),
        expect.objectContaining({ id: "max" }),
      ],
      effort: "default",
    });
    sessionId = r.acpSessionId;
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.canResume).toBe(true);
    expect(lastOptions).toMatchObject({
      cwd: tmp,
      pathToClaudeCodeExecutable: process.execPath,
      systemPrompt: { type: "preset", preset: "claude_code" },
      settingSources: ["user", "project", "local"],
      permissionMode: "default",
      includePartialMessages: true,
      enableFileCheckpointing: true,
      sessionId,
    });
    expect(lastOptions.resume).toBeUndefined();
    // Prompt suggestions are off unless the hub asks for them (Settings → General).
    expect(lastOptions.promptSuggestions).toBeUndefined();
    expect(updates[0]).toEqual({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "review", description: "Review changes" }] });
  });

  it("streams text once, even though the full message repeats it", async () => {
    updates.length = 0;
    expect(await driver.prompt("k1", "hi", "11111111-1111-4111-8111-111111111111")).toMatchObject({ stopReason: "end_turn", checkpoint: "entry-hi" });
    expect(text()).toBe("Hello");
  });

  it("reports turns Claude starts by itself, and holds back a message sent during one", async () => {
    await driver.prompt("k1", "watch");
    expect(selfTurns).toEqual([]);
    // A Monitor event wakes Claude: a turn with no prompt waiting on it.
    background!({ type: "assistant", uuid: "entry-self", parent_tool_use_id: null, message: { id: "ms1", content: [{ type: "text", text: "Connected again" }] } });
    background!({ type: "result", subtype: "success", is_error: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(selfTurns).toEqual([
      { state: "started" },
      { state: "ended", stopReason: "end_turn", checkpoint: "entry-self", stats: expect.anything() },
    ]);

    // You send a message while Claude is in another turn of its own: it waits for that turn to end.
    selfTurns.length = 0;
    background!({ type: "assistant", uuid: "entry-self2", parent_tool_use_id: null, message: { id: "ms2", content: [{ type: "text", text: "Dropped off" }] } });
    await new Promise((r) => setTimeout(r, 10));
    let done = false;
    const reply = driver.prompt("k1", "hi", "22222222-2222-4222-8222-222222222222").finally(() => (done = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(selfTurns).toEqual([{ state: "started" }]);
    expect(done).toBe(false);
    background!({ type: "result", subtype: "success", is_error: false });
    expect(await reply).toMatchObject({ stopReason: "end_turn", checkpoint: "entry-hi" });
    expect(selfTurns).toEqual([{ state: "started" }, expect.objectContaining({ state: "ended", checkpoint: "entry-self2" })]);
  });

  it("steers a message into the running turn at once", async () => {
    selfTurns.length = 0;
    arrivals.length = 0;
    const turn = driver.prompt("k1", "slow", "33333333-3333-4333-8333-333333333333");
    await new Promise((r) => setTimeout(r, 10));
    driver.steer("k1", "hi", "44444444-4444-4444-8444-444444444444");
    await new Promise((r) => setTimeout(r, 10));
    // Claude Code has it while the turn still runs, with its id (for linking replies to it).
    expect(arrivals).toEqual([
      { text: "slow", uuid: "33333333-3333-4333-8333-333333333333" },
      { text: "hi", uuid: "44444444-4444-4444-8444-444444444444" },
    ]);
    releaseSlow!();
    expect(await turn).toMatchObject({ stopReason: "end_turn", checkpoint: "entry-slow" });
    // This stand-in answers it in a turn of its own (real Claude folds it into the running one, when it can):
    // nothing waits on that turn, so it is reported like one Claude started itself.
    await new Promise((r) => setTimeout(r, 10));
    expect(selfTurns).toEqual([{ state: "started" }, expect.objectContaining({ state: "ended", checkpoint: "entry-hi" })]);
  });

  it("shows TodoWrite as the plan, edits as diffs, and asks permission with the tool's title", async () => {
    updates.length = 0;
    const turn = driver.prompt("k1", "edit");
    await vitestUntil(() => perms.length === 1);
    expect(perms[0]!.toolCall).toMatchObject({ toolCallId: "t1", title: "Edit a.ts", kind: "edit" });
    expect(perms[0]!.options.map((o) => o.name)).toEqual(["Allow", "Always allow", "Reject"]);
    driver.answerPermission("k1", perms[0]!.requestId, "allow");
    expect(await turn).toMatchObject({ stopReason: "end_turn" });
    expect(kinds()).toEqual(["plan", "tool_call", "tool_call_update", "agent_message_chunk"]);
    expect(convo()[1]).toMatchObject({ title: "Edit a.ts", kind: "edit", content: [{ type: "diff", path: "a.ts", oldText: "x", newText: "y" }] });
    expect(convo()[2]).toEqual({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" }); // diff kept, no text dump
    expect(text()).toBe("Edited.");
  });

  it("a rejected tool fails and the turn continues", async () => {
    updates.length = 0;
    perms.length = 0;
    const turn = driver.prompt("k1", "edit");
    await vitestUntil(() => perms.length === 1);
    driver.answerPermission("k1", perms[0]!.requestId, "reject");
    await turn;
    expect(updates.find((u) => u.sessionUpdate === "tool_call_update")).toMatchObject({ status: "failed" });
    expect(text()).toBe("Skipped.");
  });

  it("shows command output, and hides subagent internals", async () => {
    updates.length = 0;
    await driver.prompt("k1", "bash");
    expect(updates.find((u) => u.sessionUpdate === "tool_call")).toMatchObject({ title: "List files", kind: "execute" });
    expect(updates.find((u) => u.sessionUpdate === "tool_call_update")).toMatchObject({
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "a.ts\nb.ts" } }],
    });
    expect(text()).not.toContain("subagent chatter");
  });

  it("puts a subagent's steps and task progress inside its tool card, and reports compaction", async () => {
    updates.length = 0;
    await driver.prompt("k1", "agent");
    const sub = updates.filter((u) => u.sessionUpdate === "subagent_update");
    expect(sub.map((u) => [u.toolCallId, (u.update as Obj).sessionUpdate])).toEqual([
      ["a1", "agent_message_chunk"],
      ["a1", "tool_call"],
      ["a1", "tool_call_update"],
    ]);
    expect(sub[1]!.update).toEqual({ sessionUpdate: "tool_call", toolCallId: "g1", title: "Search for describe(", kind: "search", status: "pending" });
    expect(sub[2]!.update).toEqual({ sessionUpdate: "tool_call_update", toolCallId: "g1", status: "completed" }); // no output copied
    const tasks = updates.filter((u) => u.sessionUpdate === "task_update");
    expect(tasks).toEqual([
      expect.objectContaining({ taskId: "t1", toolCallId: "a1", status: "running", description: "Find tests", taskType: "local_agent", background: false }),
      expect.objectContaining({ taskId: "t1", status: "running", lastTool: "Grep", tokens: 1200, toolUses: 1 }),
      expect.objectContaining({ taskId: "t1", status: "completed", summary: "Found 3 test files", tokens: 1500 }),
    ]); // the ambient housekeeping task is left out
    expect(updates.find((u) => u.sessionUpdate === "compacted")).toEqual({ sessionUpdate: "compacted", trigger: "auto", preTokens: 150000, postTokens: 20000 });
    expect(text()).not.toContain("streamed");
  });

  it("sets the effort level, follows the model's levels, and reports MCP servers", async () => {
    controlCalls.length = 0;
    updates.length = 0;
    await driver.setEffort("k1", "high");
    await driver.setEffort("k1", "default");
    await expect(driver.setEffort("k1", "extreme")).rejects.toThrow(/Unknown effort/);
    expect(controlCalls).toEqual(["effort:high", "effort:(default)"]);
    await driver.setEffort("k1", "max");
    await driver.setModel("k1", "sonnet"); // no effort levels on this model
    const last = updates.filter((u) => u.sessionUpdate === "controls_update").at(-1)!.controls as Obj;
    expect(last).toMatchObject({ model: "sonnet", efforts: [], effort: "default" });
    await driver.setModel("k1", "default");

    expect(await driver.mcpStatus("k1")).toEqual([
      { name: "github", status: "connected", error: null, scope: "user", version: "gh 1.2", tools: ["create_issue"] },
      { name: "broken", status: "failed", error: "spawn ENOENT", scope: "project", version: null, tools: [] },
    ]);
    expect((await driver.mcpAction("k1", "github", "disable"))[0]).toMatchObject({ status: "disabled" });
    await driver.mcpAction("k1", "broken", "reconnect");
    expect(controlCalls.slice(-2)).toEqual(["toggle:github:false", "reconnect:broken"]);
  });

  it("refuses a second prompt mid-turn, and cancel interrupts Claude", async () => {
    const turn = driver.prompt("k1", "wait");
    await expect(driver.prompt("k1", "hi")).rejects.toThrow(/still working/);
    await vitestUntil(() => text().includes("working"));
    await driver.cancel("k1");
    expect(await turn).toMatchObject({ stopReason: "cancelled" });
    expect(interrupted).toBe(1);
    // Stop also drops messages steered in that Claude hasn't read yet.
    expect(interruptOptions.at(-1)).toEqual({ cancelQueued: true });
  });

  it("asks your questions as questions, and returns the answers to Claude", async () => {
    updates.length = 0;
    const turn = driver.prompt("k1", "ask");
    await vitestUntil(() => asks.length === 1);
    expect(perms.filter((p) => (p.toolCall as Obj | null)?.title === "AskUserQuestion")).toHaveLength(0); // not a permission card
    expect(asks[0]!.questions).toEqual([
      { question: "Tea or coffee?", header: "Drink", multiSelect: false, options: [{ label: "Tea", description: "Leaves" }, { label: "Coffee", description: "Beans" }] },
    ]);
    driver.answerQuestion("k1", asks[0]!.requestId, { "Tea or coffee?": "Coffee" });
    expect(await turn).toMatchObject({ stopReason: "end_turn", checkpoint: "entry-ask" });
    expect(text()).toBe("You said Coffee");

    // Dismissing tells Claude nobody answered.
    updates.length = 0;
    const turn2 = driver.prompt("k1", "ask");
    await vitestUntil(() => asks.length === 2);
    driver.answerQuestion("k1", asks[1]!.requestId, null);
    await turn2;
    expect(text()).toBe("You said dismissed: The user dismissed the question without answering.");
  });

  it("sends images and @-mentioned files as content blocks after the text", async () => {
    const mentions = [{ path: "notes.md", abs: "/r/notes.md", kind: "text" as const, text: "hello" }];
    await driver.prompt("k1", "look at @notes.md", undefined, [{ mimeType: "image/png", data: "iVBORw0KGgo=" }], mentions);
    expect(lastContent).toEqual([
      { type: "text", text: "look at @notes.md" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
      { type: "text", text: '<file path="notes.md">\nhello\n</file>' },
    ]);
    await driver.prompt("k1", "hi");
    expect(lastContent).toBe("hi"); // plain text stays a plain string
  });

  it("shows what info commands print", async () => {
    updates.length = 0;
    await driver.prompt("k1", "ctx");
    expect(convo()).toEqual([{ sessionUpdate: "command_output", text: "Context: 12% used" }]);
  });

  it("rewinds code with the message id, and the conversation by forking at the checkpoint", async () => {
    const before = (lastOptions.sessionId as string) ?? "";
    const codeOnly = await driver.rewind("k1", { cwd: tmp, messageId: "msg-2", resumeAt: "entry-hi", conversation: false, code: true });
    expect(codeOnly).toEqual({ acpSessionId: before, filesChanged: ["a.ts"], codeError: null });
    expect(rewound).toEqual(["msg-2"]);

    const missing = await driver.rewind("k1", { cwd: tmp, messageId: "no-backup", resumeAt: null, conversation: false, code: true });
    expect(missing.codeError).toBe("No file checkpoint for that message");

    exits.length = 0;
    const both = await driver.rewind("k1", { cwd: tmp, messageId: "msg-2", resumeAt: "entry-hi", conversation: true, code: true });
    expect(both.acpSessionId).not.toBe(before);
    expect(lastOptions).toMatchObject({ resume: before, resumeSessionAt: "entry-hi", forkSession: true, sessionId: both.acpSessionId, enableFileCheckpointing: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(exits).toEqual([]); // the replaced process ends quietly
    expect(driver.owns("k1")).toBe(true);
    updates.length = 0;
    await driver.prompt("k1", "hi"); // the new process works
    expect(text()).toBe("Hello");

    // Rewinding to the first message starts over with an empty conversation.
    const fresh = await driver.rewind("k1", { cwd: tmp, messageId: "msg-1", resumeAt: null, conversation: true, code: false });
    expect(lastOptions.resume).toBeUndefined();
    expect(lastOptions.sessionId).toBe(fresh.acpSessionId);
  });

  it("switches model and mode, and follows mode changes Claude makes itself", async () => {
    updates.length = 0;
    controlCalls.length = 0;
    await driver.setModel("k1", "sonnet");
    await driver.setMode("k1", "acceptEdits");
    await driver.setModel("k1", "default");
    expect(controlCalls).toEqual(["model:sonnet", "mode:acceptEdits", "model:(default)"]);
    const last = updates.filter((u) => u.sessionUpdate === "controls_update").at(-1)!.controls as Obj;
    expect(last).toMatchObject({ model: "default", mode: "acceptEdits" });
    await expect(driver.setMode("k1", "nonsense")).rejects.toThrow(/Unknown mode/);
  });

  it("plan mode: shows the plan for approval, and approving switches to the chosen mode", async () => {
    updates.length = 0;
    controlCalls.length = 0;
    perms.length = 0;
    const turn = driver.prompt("k1", "plan");
    await vitestUntil(() => perms.length === 1);
    expect(updates.find((u) => u.sessionUpdate === "controls_update")).toMatchObject({ controls: { mode: "plan" } });
    expect(updates.some((u) => u.sessionUpdate === "tool_call")).toBe(false); // the plan card replaces the tool card
    expect(perms[0]!.toolCall).toMatchObject({ kind: "switch_mode", plan: "1. Do it" });
    expect(perms[0]!.options.map((o) => o.name)).toEqual(["Yes, auto-accept edits", "Yes, ask before edits", "No, keep planning"]);
    driver.answerPermission("k1", perms[0]!.requestId, "plan-accept");
    await turn;
    expect(controlCalls).toEqual(["mode:acceptEdits"]);
    expect(text()).toBe("Coding now");
  });

  it("reports each turn's time, tokens and cost (from running totals), context use, and usage limits", async () => {
    // Cost so far in this process came from earlier scripted turns without totals; start the count here.
    updates.length = 0;
    const t1 = await driver.prompt("k1", "costly");
    const t2 = await driver.prompt("k1", "costly");
    expect(t1.stats).toEqual({ durationMs: 1500, inputTokens: 112, outputTokens: 5, cost: { amount: 0.002, currency: "USD" } });
    expect(t2.stats?.cost?.amount).toBeCloseTo(0.002, 6); // 0.004 total minus 0.002 already counted
    expect(updates).toContainEqual({ sessionUpdate: "usage_update", used: 19667, size: 1000000 });
    expect(updates).toContainEqual({
      sessionUpdate: "rate_limit_update",
      rateLimit: { status: "warning", window: "five_hour", utilization: 0.92, resetsAt: new Date(1795576800 * 1000).toISOString() },
    });
  });

  it("reapplies the remembered model and mode when starting", async () => {
    await driver.start("k9", tmp, null, { model: "sonnet", mode: "plan" });
    expect(lastOptions).toMatchObject({ model: "sonnet", permissionMode: "plan" });
    driver.stop("k9");
  });

  it("asks for prompt suggestions when they're on, and passes each one on after the turn", async () => {
    await driver.start("k10", tmp, null, { model: null, mode: null, promptSuggestions: true });
    expect(lastOptions).toMatchObject({ promptSuggestions: true });
    updates.length = 0;
    expect(await driver.prompt("k10", "suggest")).toMatchObject({ stopReason: "end_turn" });
    await vitestUntil(() => updates.some((u) => u.sessionUpdate === "prompt_suggestion"));
    expect(updates.find((u) => u.sessionUpdate === "prompt_suggestion")).toEqual({ sessionUpdate: "prompt_suggestion", suggestion: "Run the tests" });
    driver.stop("k10");
  });

  it("turns Claude's errors into a failed turn with its message", async () => {
    await expect(driver.prompt("k1", "fail")).rejects.toThrow("Not logged in · Please run /login");
  });

  it("reports a crash, and resumes by session id", async () => {
    await new Promise((r) => setTimeout(r, 50));
    exits.length = 0;
    await expect(driver.prompt("k1", "crash")).rejects.toThrow(/exited with code 1/);
    await vitestUntil(() => exits.length === 1);
    expect(exits[0]).toMatch(/Claude Code stopped: Claude Code process exited with code 1/);
    expect(driver.owns("k1")).toBe(false);

    const r = await driver.start("k1", tmp, sessionId);
    expect(r.acpSessionId).toBe(sessionId);
    expect(lastOptions.resume).toBe(sessionId);
    expect(lastOptions.sessionId).toBeUndefined();
    // Stopping on purpose frees the session at once (it can resume right away) and reports nothing.
    driver.stop("k1");
    expect(driver.owns("k1")).toBe(false);
    await new Promise((r) => setTimeout(r, 100));
    expect(exits).toHaveLength(1);
  });

  it("explains when Claude Code is not installed", async () => {
    process.env.CLAUDE_CODE_EXECUTABLE = "/nope/claude";
    const saved = process.env.PATH;
    process.env.PATH = "/nonexistent";
    await expect(driver.start("k2", tmp, null)).rejects.toThrow(/Claude Code is not installed/);
    process.env.PATH = saved;
    process.env.CLAUDE_CODE_EXECUTABLE = process.execPath;
  });
});

describe("claudeMap", () => {
  it("titles tools usefully", () => {
    expect(describeTool("Read", { file_path: "/r/src/x.ts", offset: 10 }, "/r")).toMatchObject({ title: "Read src/x.ts", kind: "read", locations: [{ path: "/r/src/x.ts", line: 10 }] });
    expect(describeTool("Write", { file_path: "/elsewhere/y", content: "c" }, "/r")).toMatchObject({ title: "Write /elsewhere/y", content: [{ oldText: null, newText: "c" }] });
    expect(describeTool("Grep", { pattern: "TODO" }, "/r").title).toBe("Search for TODO");
    expect(describeTool("mcp__github__create_issue", {}, "/r").title).toBe("github: create_issue");
  });
  it("maps turn results", () => {
    expect(turnOutcome({ subtype: "success", is_error: false }, false)).toEqual({ stopReason: "end_turn" });
    expect(turnOutcome({ subtype: "error_max_turns", is_error: true }, false)).toEqual({ stopReason: "max_turn_requests" });
    expect(turnOutcome({ subtype: "error_during_execution", is_error: true }, true)).toEqual({ stopReason: "cancelled" });
    expect(turnOutcome({ subtype: "error_during_execution", is_error: true, errors: ["boom"] }, false)).toEqual({ error: "boom" });
  });
});

async function vitestUntil(fn: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("work-item tools (Claude)", () => {
  const forwarded: { key: string; tool: string; input: unknown }[] = [];
  const wiPerms: { title: unknown; content: unknown }[] = [];
  const wiDriver = new ClaudeDriver(
    {
      update: () => {},
      permissionRequest: (_k, requestId, toolCall) => {
        wiPerms.push({ title: toolCall?.title, content: toolCall?.content });
        void wiDriver.answerPermission("w1", requestId, "allow");
      },
      questionRequest: () => {},
      exited: () => {},
    },
    () => {},
    fakeQuery,
    {
      forward: async (key, tool, input) => {
        forwarded.push({ key, tool, input });
        return { text: `did ${tool}`, isError: false };
      },
      plugin: () => "/tmp/projai-plugin",
    },
  );

  it("gives sessions with a work item the projai tools and the skill plugin; reads need no approval, writes do", async () => {
    await wiDriver.start("w1", tmp, null, { model: null, mode: null, workItemTools: true });
    expect(lastOptions.plugins).toEqual([{ type: "local", path: "/tmp/projai-plugin" }]);
    const server = (lastOptions.mcpServers as Record<string, { instance: { _registeredTools: Record<string, { handler: (a: Obj, e: Obj) => Promise<Obj> }> } }>).projai!;
    expect(Object.keys(server.instance._registeredTools)).toEqual(["read_work_item", "comment_on_work_item", "set_work_item_status", "log_time_on_work_item"]);
    // A tool call is forwarded to the hub for this session.
    expect(await server.instance._registeredTools.comment_on_work_item!.handler({ body: "hi" }, {})).toEqual({ content: [{ type: "text", text: "did comment_on_work_item" }], isError: false });
    expect(forwarded).toEqual([{ key: "w1", tool: "comment_on_work_item", input: { body: "hi" } }]);

    const canUse = lastOptions.canUseTool as (n: string, i: Obj, o: Obj) => Promise<Obj>;
    expect(await canUse("mcp__projai__read_work_item", {}, { signal: new AbortController().signal })).toMatchObject({ behavior: "allow" });
    expect(wiPerms).toEqual([]);
    expect(await canUse("mcp__projai__comment_on_work_item", { body: "Fixed it" }, { signal: new AbortController().signal, title: "Claude wants to use comment_on_work_item" })).toMatchObject({ behavior: "allow" });
    expect(wiPerms).toEqual([{ title: "Post a comment on the work item", content: [{ type: "content", content: { type: "text", text: "Fixed it" } }] }]);
  });

  it("adds or removes the tools mid-session when the session's work items change", async () => {
    controlCalls.length = 0;
    await wiDriver.setWorkItemTools("w1", false);
    await wiDriver.setWorkItemTools("w1", false); // no change, no call
    await wiDriver.setWorkItemTools("w1", true);
    expect(controlCalls).toEqual(["mcp:(none)", "mcp:projai"]);
    wiDriver.stop("w1");
  });

  it("leaves the tools out of sessions without a work item", async () => {
    await wiDriver.start("w2", tmp, null, { model: null, mode: null });
    expect(lastOptions.mcpServers).toBeUndefined();
    wiDriver.stop("w2");
  });
});

describe("locations (Claude)", () => {
  const forwarded: { key: string; tool: string; input: unknown }[] = [];
  const locPerms: { title: unknown; kind: unknown; content: unknown }[] = [];
  const locDriver = new ClaudeDriver(
    {
      update: () => {},
      permissionRequest: (_k, requestId, toolCall) => {
        locPerms.push({ title: toolCall?.title, kind: toolCall?.kind, content: toolCall?.content });
        void locDriver.answerPermission("l1", requestId, "allow");
      },
      questionRequest: () => {},
      exited: () => {},
    },
    () => {},
    fakeQuery,
    {
      forward: async () => ({ text: "", isError: false }),
      forwardLocation: async (key, tool, input) => {
        forwarded.push({ key, tool, input });
        return { text: `ran ${tool}`, isError: false };
      },
      plugin: () => null,
    },
  );
  const locations = {
    directories: ["/work/frontend"],
    remote: [{ repoId: "r2", label: "api", computer: "lab-server", path: "/srv/api", kind: "git" as const, remote: true }],
    context: "This session works in several locations",
  };

  it("adds same-computer folders as directories, tells Claude about all of them, and serves the other computer's", async () => {
    await locDriver.start("l1", tmp, null, { model: null, mode: null, locations });
    expect(lastOptions.additionalDirectories).toEqual(["/work/frontend"]);
    expect(lastOptions.systemPrompt).toEqual({ type: "preset", preset: "claude_code", append: "This session works in several locations" });
    const server = (lastOptions.mcpServers as Record<string, { instance: { _registeredTools: Record<string, { handler: (a: Obj, e: Obj) => Promise<Obj> }> } }>)
      .projai_locations!;
    expect(Object.keys(server.instance._registeredTools)).toEqual(["list_files", "read_file", "search_files", "write_file", "edit_file", "run_command"]);
    expect(await server.instance._registeredTools.read_file!.handler({ location: "api", path: "README.md" }, {})).toEqual({
      content: [{ type: "text", text: "ran read_file" }],
      isError: false,
    });
    expect(forwarded).toEqual([{ key: "l1", tool: "read_file", input: { location: "api", path: "README.md" } }]);
  });

  it("reads without asking; edits and commands ask, naming the computer", async () => {
    const canUse = lastOptions.canUseTool as (n: string, i: Obj, o: Obj) => Promise<Obj>;
    const signal = new AbortController().signal;
    expect(await canUse("mcp__projai_locations__search_files", { location: "api", pattern: "x" }, { signal })).toMatchObject({ behavior: "allow" });
    expect(locPerms).toEqual([]);
    await canUse("mcp__projai_locations__edit_file", { location: "api", path: "routes.ts", old_string: "a", new_string: "b" }, { signal, title: "generic" });
    await canUse("mcp__projai_locations__run_command", { location: "api", command: "npm test" }, { signal });
    expect(locPerms).toEqual([
      { title: "Edit routes.ts in api on lab-server", kind: "edit", content: [{ type: "diff", path: "api:routes.ts", oldText: "a", newText: "b" }] },
      { title: "Run npm test in api on lab-server", kind: "execute", content: [{ type: "content", content: { type: "text", text: "$ npm test" } }] },
    ]);
    locDriver.stop("l1");
  });

  it("loads the skills from Settings → Skills as a plugin", async () => {
    await locDriver.start("l3", tmp, null, { model: null, mode: null, skillsPlugin: "/home/me/.projai/skills/abc" });
    expect(lastOptions.plugins).toEqual([{ type: "local", path: "/home/me/.projai/skills/abc" }]);
    locDriver.stop("l3");
  });

  it("leaves it all out without other locations", async () => {
    await locDriver.start("l2", tmp, null, { model: null, mode: null, locations: null });
    expect(lastOptions.additionalDirectories).toBeUndefined();
    expect(lastOptions.systemPrompt).toEqual({ type: "preset", preset: "claude_code" });
    expect(lastOptions.mcpServers).toBeUndefined();
    locDriver.stop("l2");
  });
});
