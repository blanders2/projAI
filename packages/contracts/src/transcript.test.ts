import { describe, expect, it } from "vitest";
import { parseCommandOverride } from "./agents.ts";
import type { SessionEvent, StoredEvent } from "./model.ts";
import { canCoalesce, coalesce, reduceTranscript } from "./transcript.ts";

let seq = 0;
const ev = (event: SessionEvent): StoredEvent => ({ seq: ++seq, ts: "2026-01-01T00:00:00Z", event });
const upd = (update: Record<string, unknown>) => ev({ kind: "update", update });
const text = (t: string) => ({ type: "text", text: t });

describe("reduceTranscript", () => {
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
