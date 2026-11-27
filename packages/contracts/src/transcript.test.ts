import { describe, expect, it } from "vitest";
import { parseCommandOverride } from "./agents.ts";
import type { SessionEvent, StoredEvent } from "./model.ts";
import { canCoalesce, coalesce, reduceTranscript } from "./transcript.ts";

let seq = 0;
const ev = (event: SessionEvent): StoredEvent => ({ seq: ++seq, ts: "2026-01-01T00:00:00Z", event });
const upd = (update: Record<string, unknown>) => ev({ kind: "update", update });
const text = (t: string) => ({ type: "text", text: t });

describe("reduceTranscript", () => {
  it("stops a tool's spinner when its turn ends without a result for it (stopped, failed, cut off by a restart)", () => {
    const { items } = reduceTranscript([
      ev({ kind: "user", text: "take a screenshot" }),
      upd({ sessionUpdate: "tool_call", toolCallId: "done", title: "Build", kind: "execute", status: "pending" }),
      upd({ sessionUpdate: "tool_call_update", toolCallId: "done", status: "completed" }),
      upd({ sessionUpdate: "tool_call", toolCallId: "cut", title: "Screenshot", kind: "execute", status: "pending" }),
      upd({ sessionUpdate: "tool_call_update", toolCallId: "cut", status: "in_progress" }),
      ev({ kind: "error", message: "projAI restarted while the agent was working" }),
    ]);
    expect(items.filter((i) => i.type === "tool").map((i) => [i.title, i.status])).toEqual([
      ["Build", "completed"],
      ["Screenshot", "failed"],
    ]);
  });

  it("merges streamed chunks and keeps message order", () => {
    const { items } = reduceTranscript([
      ev({ kind: "user", text: "hi" }),
      upd({ sessionUpdate: "agent_thought_chunk", content: text("thinking ") }),
      upd({ sessionUpdate: "agent_thought_chunk", content: text("hard") }),
      upd({ sessionUpdate: "agent_message_chunk", content: text("Hel") }),
      upd({ sessionUpdate: "agent_message_chunk", content: text("lo") }),
      ev({ kind: "turn_end", stopReason: "end_turn" }),
    ]);
    expect(items.map((i) => i.type)).toEqual(["user", "thought", "agent", "turn_end"]);
    expect(items[1]).toMatchObject({ text: "thinking hard" });
    expect(items[2]).toMatchObject({ text: "Hello" });
  });

  it("tracks a tool call through updates, with diff content and locations", () => {
    const { items } = reduceTranscript([
      upd({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Edit a.ts", kind: "edit", status: "pending" }),
      upd({ sessionUpdate: "agent_message_chunk", content: text("working") }),
      upd({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
        content: [{ type: "diff", path: "/r/a.ts", oldText: "a", newText: "b" }, { type: "content", content: text("ok") }],
        locations: [{ path: "/r/a.ts", line: 3 }],
      }),
      upd({ sessionUpdate: "tool_call_update", toolCallId: "nope", status: "failed" }),
    ]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      type: "tool",
      title: "Edit a.ts",
      kind: "edit",
      status: "completed",
      content: [
        { type: "diff", path: "/r/a.ts", oldText: "a", newText: "b" },
        { type: "text", text: "ok" },
      ],
      locations: ["/r/a.ts:3"],
    });
  });

  it("treats a reused tool call id in a later turn as a new tool call", () => {
    const { items } = reduceTranscript([
      ev({ kind: "user", text: "one" }),
      upd({ sessionUpdate: "tool_call", toolCallId: "t1", title: "First", status: "completed" }),
      ev({ kind: "user", text: "two" }),
      upd({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Second", status: "pending" }),
      upd({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" }),
    ]);
    expect(items.filter((i) => i.type === "tool").map((i) => i.type === "tool" && [i.title, i.status])).toEqual([
      ["First", "completed"],
      ["Second", "completed"],
    ]);
  });

  it("links permission prompts to their tool and records the choice", () => {
    const opts = [
      { optionId: "y", name: "Allow", kind: "allow_once" },
      { optionId: "n", name: "Reject", kind: "reject_once" },
    ];
    const before = reduceTranscript([
      upd({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Run rm -rf build", kind: "execute" }),
      ev({ kind: "permission", requestId: "r1", toolCall: { toolCallId: "t1" }, options: opts }),
    ]);
    expect(before.items[1]).toMatchObject({ type: "permission", title: "Run rm -rf build", chosen: undefined });
    const after = reduceTranscript([
      upd({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Run rm -rf build", kind: "execute" }),
      ev({ kind: "permission", requestId: "r1", toolCall: { toolCallId: "t1" }, options: opts }),
      ev({ kind: "permission_resolved", requestId: "r1", optionId: "y" }),
    ]);
    expect(after.items[1]).toMatchObject({ chosen: "y" });
  });

  it("keeps one live plan per turn and collects metadata", () => {
    const { items, meta } = reduceTranscript([
      ev({ kind: "user", text: "go" }),
      upd({ sessionUpdate: "plan", entries: [{ content: "a", status: "pending", priority: "high" }] }),
      upd({ sessionUpdate: "plan", entries: [{ content: "a", status: "completed", priority: "high" }] }),
      upd({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "init", description: "Init" }] }),
      upd({ sessionUpdate: "current_mode_update", currentModeId: "plan" }),
      upd({ sessionUpdate: "session_info_update", title: "Fix the build" }),
      upd({ sessionUpdate: "something_new_from_the_future", x: 1 }),
      ev({ kind: "user", text: "again" }),
      upd({ sessionUpdate: "plan", entries: [] }),
    ]);
    expect(items.filter((i) => i.type === "plan")).toHaveLength(2);
    expect(items[1]).toMatchObject({ entries: [{ content: "a", status: "completed" }] });
    expect(meta).toEqual({ commands: [{ name: "init", description: "Init" }], currentMode: "plan", title: "Fix the build" });
  });
});

describe("coalescing", () => {
  it("merges consecutive text chunks of the same kind only", () => {
    const a: SessionEvent = { kind: "update", update: { sessionUpdate: "agent_message_chunk", content: text("a") } };
    const b: SessionEvent = { kind: "update", update: { sessionUpdate: "agent_message_chunk", content: text("b") } };
    const t: SessionEvent = { kind: "update", update: { sessionUpdate: "agent_thought_chunk", content: text("t") } };
    expect(canCoalesce(a, b)).toBe(true);
    expect(canCoalesce(a, t)).toBe(false);
    expect(canCoalesce(a, { kind: "user", text: "x" })).toBe(false);
    expect(coalesce(a, b)).toEqual({ kind: "update", update: { sessionUpdate: "agent_message_chunk", content: text("ab") } });
  });
});

describe("parseCommandOverride", () => {
  it("accepts whitespace or JSON", () => {
    expect(parseCommandOverride(undefined)).toBeNull();
    expect(parseCommandOverride("  ")).toBeNull();
    expect(parseCommandOverride("node /x/a.js --acp")).toEqual(["node", "/x/a.js", "--acp"]);
    expect(parseCommandOverride('["C:\\\\Program Files\\\\g.exe","--acp"]')).toEqual(["C:\\Program Files\\g.exe", "--acp"]);
  });
});

import { collapseContext, lineDiff } from "./diff.ts";

describe("lineDiff", () => {
  it("diffs lines and handles new files", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc\nd")).toEqual([
      { op: " ", text: "a" },
      { op: "-", text: "b" },
      { op: "+", text: "B" },
      { op: " ", text: "c" },
      { op: "+", text: "d" },
    ]);
    expect(lineDiff(null, "x")).toEqual([{ op: "+", text: "x" }]);
  });
  it("collapses unchanged runs", () => {
    const lines = lineDiff(Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n"), Array.from({ length: 20 }, (_, i) => (i === 10 ? "X" : `l${i}`)).join("\n"));
    const c = collapseContext(lines, 1);
    expect(c).toEqual([null, { op: " ", text: "l9" }, { op: "-", text: "l10" }, { op: "+", text: "X" }, { op: " ", text: "l11" }]);
  });
});

describe("questions, command output and rewind", () => {
  it("tracks a question until it is answered", () => {
    const q = [{ question: "Which DB?", header: "DB", multiSelect: false, options: [{ label: "Postgres", description: "" }, { label: "SQLite", description: "" }] }];
    const open = reduceTranscript([ev({ kind: "question", requestId: "q1", questions: q })]);
    expect(open.items[0]).toMatchObject({ type: "question", requestId: "q1", answers: undefined });
    const done = reduceTranscript([ev({ kind: "question", requestId: "q1", questions: q }), ev({ kind: "question_resolved", requestId: "q1", answers: { "Which DB?": "SQLite" } })]);
    expect(done.items[0]).toMatchObject({ answers: { "Which DB?": "SQLite" } });
  });

  it("shows info command output without colour codes", () => {
    const { items } = reduceTranscript([upd({ sessionUpdate: "command_output", text: "\u001b[1mContext\u001b[0m 12% used\n" })]);
    expect(items).toEqual([expect.objectContaining({ type: "command_output", text: "Context 12% used" })]);
  });

  it("rewinding the conversation hides the message and everything after it", () => {
    seq = 100;
    const events = [
      ev({ kind: "user", text: "one", messageId: "m1" }), // 101
      upd({ sessionUpdate: "agent_message_chunk", content: text("A1") }), // 102
      ev({ kind: "turn_end", stopReason: "end_turn", checkpoint: "c1" }), // 103
      ev({ kind: "user", text: "two", messageId: "m2" }), // 104
      upd({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Edit x", kind: "edit" }), // 105
      ev({ kind: "turn_end", stopReason: "end_turn", checkpoint: "c2" }), // 106
    ];
    const before = reduceTranscript(events);
    expect(before.items.find((i) => i.type === "user" && i.text === "two")).toMatchObject({ seq: 104, messageId: "m2" });

    const after = reduceTranscript([
      ...events,
      ev({ kind: "rewind", toSeq: 104, conversation: true, code: true, filesChanged: ["x.ts"] }),
      ev({ kind: "user", text: "two, again", messageId: "m3" }),
    ]);
    expect(after.items.map((i) => (i.type === "user" ? `user:${i.text}` : i.type))).toEqual([
      "user:one",
      "agent",
      "turn_end",
      "notice",
      "user:two, again",
    ]);
    expect(after.items[3]).toMatchObject({ message: "Rewound the conversation and code (1 file restored)" });

    const codeOnly = reduceTranscript([...events, ev({ kind: "rewind", toSeq: 104, conversation: false, code: true, filesChanged: [] })]);
    expect(codeOnly.items).toHaveLength(before.items.length + 1);
    expect(codeOnly.items.at(-1)).toMatchObject({ message: "Rewound code only (0 files restored); the conversation is unchanged" });
  });
});

import { planRewind } from "./transcript.ts";

describe("planRewind", () => {
  const E = (s: number, event: SessionEvent): StoredEvent => ({ seq: s, ts: "", event });
  const base = [
    E(1, { kind: "user", text: "one", messageId: "m1" }),
    E(2, { kind: "turn_end", stopReason: "end_turn", checkpoint: "c1" }),
    E(3, { kind: "user", text: "two", messageId: "m2" }),
    E(4, { kind: "turn_end", stopReason: "end_turn", checkpoint: "c2" }),
    E(5, { kind: "user", text: "three", messageId: "m3" }),
    E(6, { kind: "turn_end", stopReason: "end_turn", checkpoint: "c3" }),
  ];
  it("forks at the previous turn's checkpoint, or starts over for the first message", () => {
    expect(planRewind(base, 5)).toEqual({ messageId: "m3", text: "three", attachments: [], resumeAt: "c2" });
    expect(planRewind(base, 1)).toEqual({ messageId: "m1", text: "one", attachments: [], resumeAt: null });
  });
  it("respects earlier rewinds", () => {
    const after = [...base, E(7, { kind: "rewind", toSeq: 3, conversation: true, code: false, filesChanged: [] }), E(8, { kind: "user", text: "two b", messageId: "m4" }), E(9, { kind: "turn_end", stopReason: "end_turn", checkpoint: "c4" })];
    expect(() => planRewind(after, 5)).toThrow(/no longer in the conversation/);
    expect(planRewind(after, 8)).toEqual({ messageId: "m4", text: "two b", attachments: [], resumeAt: "c1" });
    // A code-only rewind hides nothing.
    const codeOnly = [...base, E(7, { kind: "rewind", toSeq: 3, conversation: false, code: true, filesChanged: [] })];
    expect(planRewind(codeOnly, 5).resumeAt).toBe("c2");
  });
  it("refuses messages without ids or turns without checkpoints", () => {
    expect(() => planRewind([E(1, { kind: "user", text: "old" })], 1)).toThrow(/before rewind support/);
    const noCheckpoint = [E(1, { kind: "user", text: "a", messageId: "m1" }), E(2, { kind: "turn_end", stopReason: "end_turn" }), E(3, { kind: "user", text: "b", messageId: "m2" })];
    expect(() => planRewind(noCheckpoint, 3)).toThrow(/no checkpoint/);
    expect(planRewind(noCheckpoint, 3, false)).toEqual({ messageId: "m2", text: "b", attachments: [], resumeAt: null }); // code only is fine
  });
});

describe("subagents, tasks and compaction", () => {
  it("puts a subagent's steps and task progress in its tool card", () => {
    const u = (update: Record<string, unknown>) => ev({ kind: "update", update });
    const t = reduceTranscript([
      ev({ kind: "user", text: "go" }),
      u({ sessionUpdate: "tool_call", toolCallId: "a1", title: "Subagent: Find tests", kind: "think", status: "pending" }),
      u({ sessionUpdate: "task_update", taskId: "t1", toolCallId: "a1", status: "running", description: "Find tests", taskType: "local_agent", background: false }),
      u({ sessionUpdate: "subagent_update", toolCallId: "a1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Look" } } }),
      u({ sessionUpdate: "subagent_update", toolCallId: "a1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ing" } } }),
      u({ sessionUpdate: "subagent_update", toolCallId: "a1", update: { sessionUpdate: "tool_call", toolCallId: "g1", title: "Search", kind: "search", status: "pending" } }),
      u({ sessionUpdate: "subagent_update", toolCallId: "a1", update: { sessionUpdate: "tool_call_update", toolCallId: "g1", status: "completed" } }),
      u({ sessionUpdate: "subagent_update", toolCallId: "nope", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lost" } } }),
      u({ sessionUpdate: "task_update", taskId: "t1", status: "completed", summary: "Found 3", tokens: 1500, toolUses: 1, durationMs: 1100 }),
      u({ sessionUpdate: "tool_call", toolCallId: "b1", title: "Run tests", kind: "execute", status: "completed" }),
      u({ sessionUpdate: "task_update", taskId: "t2", toolCallId: "b1", status: "running", description: "npm test", background: true }),
      u({ sessionUpdate: "compacted", trigger: "auto", preTokens: 150000, postTokens: 20000 }),
      ev({ kind: "user", text: "next" }),
      // A background command finishing after its turn still lands on its card.
      u({ sessionUpdate: "task_update", taskId: "t2", toolCallId: "b1", status: "completed", summary: "42 passed" }),
      u({ sessionUpdate: "task_update", taskId: "t3", status: "running", description: "npm run dev", taskType: "local_bash", background: true }),
    ]);
    const tool = t.items.find((i) => i.type === "tool")!;
    expect(tool).toMatchObject({
      steps: [
        { type: "text", text: "Looking" },
        { type: "tool", toolCallId: "g1", title: "Search", status: "completed" },
      ],
      task: { taskId: "t1", status: "completed", summary: "Found 3", tokens: 1500, description: "Find tests" },
    });
    expect(t.items.filter((i) => i.type === "tool")[1]).toMatchObject({ task: { taskId: "t2", status: "completed", summary: "42 passed", background: true } });
    expect(t.items.find((i) => i.type === "notice")).toMatchObject({ message: "Conversation compacted automatically (150k → 20k tokens)" });
    expect(t.items.at(-1)).toMatchObject({ type: "task", task: { taskId: "t3", description: "npm run dev", background: true } });
  });
});
