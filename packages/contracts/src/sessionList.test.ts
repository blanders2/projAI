import { describe, expect, it } from "vitest";
import type { Session } from "./model.ts";
import { activeSessions, groupSessions } from "./sessionList.ts";

const s = (id: string, createdAt: string, extra: Partial<Session> = {}) => ({ id, createdAt, pinnedAt: null, completedAt: null, ...extra }) as Session;

describe("groupSessions", () => {
  it("lists pinned (in pin order), then open (newest first), then completed (latest first)", () => {
    const g = groupSessions([
      s("old", "2026-01-01"),
      s("new", "2026-01-05"),
      s("pin2", "2026-01-02", { pinnedAt: "2026-02-02" }),
      s("pin1", "2026-01-03", { pinnedAt: "2026-02-01" }),
      s("doneA", "2026-01-04", { completedAt: "2026-03-01" }),
      s("doneB", "2026-01-04", { completedAt: "2026-03-05", pinnedAt: "2026-02-03" }), // completed wins over pinned
    ]);
    expect(g.pinned.map((x) => x.id)).toEqual(["pin1", "pin2"]);
    expect(g.open.map((x) => x.id)).toEqual(["new", "old"]);
    expect(g.completed.map((x) => x.id)).toEqual(["doneB", "doneA"]);
  });
});

describe("activeSessions", () => {
  it("puts sessions waiting for you first, then pinned, then the rest, and leaves out completed ones", () => {
    const a = activeSessions([
      s("old", "2026-01-01", { status: "idle" }),
      s("waitOld", "2026-01-02", { status: "awaiting-approval" }),
      s("pin", "2026-01-03", { status: "running", pinnedAt: "2026-02-01" }),
      s("waitNew", "2026-01-04", { status: "awaiting-approval" }),
      s("waitPinned", "2026-01-01", { status: "awaiting-approval", pinnedAt: "2026-02-02" }),
      s("done", "2026-01-05", { status: "awaiting-approval", completedAt: "2026-03-01" }),
    ]);
    expect(a.waiting.map((x) => x.id)).toEqual(["waitPinned", "waitNew", "waitOld"]);
    expect(a.others.map((x) => x.id)).toEqual(["pin", "old"]);
  });
});
