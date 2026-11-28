import { describe, expect, it } from "vitest";
import type { Session } from "./model.ts";
import { activeIssues, activeSessions, completedChats, groupSessions, isChat, isProjectSession } from "./sessionList.ts";
import type { WorkItemLink } from "./trackers.ts";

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

describe("activeIssues", () => {
  const link = (sessionId: string, itemKey: string, main = true) => ({ id: `${sessionId}-${itemKey}`, sessionId, itemKey, main, repoId: null }) as WorkItemLink;
  it("groups active sessions under their main issue, waiting ones first, and keeps the rest apart", () => {
    const r = activeIssues(
      [
        s("a", "2026-01-01", { status: "idle" }),
        s("b", "2026-01-02", { status: "awaiting-approval" }),
        s("c", "2026-01-03", { status: "running" }),
        s("loose", "2026-01-04", { status: "idle" }),
        s("done", "2026-01-05", { status: "idle", completedAt: "2026-02-01" }),
      ],
      [link("a", "gh:1"), link("b", "gh:2"), link("c", "gh:1"), link("c", "gh:2", false), link("done", "gh:3"), link("loose", "gh:4", false)],
    );
    expect(r.issues.map((i) => [i.itemKey, i.sessions.map((x) => x.id), i.waiting])).toEqual([
      ["gh:2", ["b"], true],
      ["gh:1", ["c", "a"], false],
    ]);
    expect(r.loose.map((x) => x.id)).toEqual(["loose"]);
  });
});

describe("chats", () => {
  const chat = (id: string, createdAt: string, extra: Partial<Session> = {}) => s(id, createdAt, { projectId: null, repoId: null, status: "idle", ...extra });
  const inProject = (id: string, createdAt: string, extra: Partial<Session> = {}) => s(id, createdAt, { projectId: "p", repoId: "r", status: "idle", ...extra });

  it("tells chats from project sessions", () => {
    expect(isChat(chat("c", "2026-01-01"))).toBe(true);
    expect(isProjectSession(chat("c", "2026-01-01"))).toBe(false);
    expect(isChat(inProject("p", "2026-01-01"))).toBe(false);
    expect(isProjectSession(inProject("p", "2026-01-01"))).toBe(true);
  });

  it("lists active chats in the sidebar like other sessions without an issue, waiting ones first", () => {
    const r = activeIssues(
      [chat("chat", "2026-01-03"), inProject("proj", "2026-01-02"), chat("asks", "2026-01-01", { status: "awaiting-approval" }), chat("done", "2026-01-04", { completedAt: "2026-02-01" })],
      [],
    );
    expect(r.loose.map((x) => x.id)).toEqual(["asks", "chat", "proj"]);
  });

  it("keeps completed chats (only chats) for the sidebar, latest first", () => {
    const done = completedChats([
      chat("a", "2026-01-01", { completedAt: "2026-02-01" }),
      chat("open", "2026-01-02"),
      inProject("projDone", "2026-01-03", { completedAt: "2026-02-03" }),
      chat("b", "2026-01-04", { completedAt: "2026-02-02" }),
    ]);
    expect(done.map((x) => x.id)).toEqual(["b", "a"]);
  });
});
