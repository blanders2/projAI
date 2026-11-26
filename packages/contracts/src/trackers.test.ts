import { describe, expect, it } from "vitest";
import { parseItemReference } from "./trackers.ts";

const gh = { id: "t-gh", kind: "github-repo" as const, ref: "Octo/App", url: "https://github.com/octo/app" };
const board = { id: "t-board", kind: "github-board" as const, ref: "PVT_1", url: "https://github.com/users/octo/projects/3" };
const pio = { id: "t-pio", kind: "planio-project" as const, ref: "2", url: "https://acme.plan.io/projects/hardware" };

describe("parseItemReference", () => {
  it("reads GitHub URLs and owner/repo#n, matching the repository", () => {
    expect(parseItemReference("https://github.com/octo/app/issues/12", [gh, pio])).toEqual({ trackerId: "t-gh", number: 12 });
    expect(parseItemReference("octo/app#4", [gh])).toEqual({ trackerId: "t-gh", number: 4 });
    // An issue of another repository can still be on a board.
    expect(parseItemReference("https://github.com/octo/lib/issues/7", [gh, board])).toEqual({ trackerId: "t-board", number: 7 });
    expect(parseItemReference("https://github.com/other/x/issues/7", [gh])).toBeNull();
  });
  it("reads Plan.io issue URLs by site, and #n when there is one numbered tracker", () => {
    expect(parseItemReference("https://acme.plan.io/issues/501#note-2", [gh, pio])).toEqual({ trackerId: "t-pio", number: 501 });
    expect(parseItemReference("#5", [pio, board])).toEqual({ trackerId: "t-pio", number: 5 });
    expect(parseItemReference("5", [gh, pio])).toBeNull(); // ambiguous
    expect(parseItemReference("nothing", [gh])).toBeNull();
  });
});

import { hoursToLog, planningMode, sessionTime, workItemPrompt } from "./trackers.ts";

describe("sessionTime", () => {
  const ev = (ts: string, kind: string) => ({ ts, event: { kind } });
  it("counts the agent's turns and your gaps (capped), per day", () => {
    const t = sessionTime([
      ev("2026-11-24T10:00:00Z", "user"),
      ev("2026-11-24T10:05:00Z", "update"),
      ev("2026-11-24T10:10:00Z", "turn_end"), // agent 10 min
      ev("2026-11-24T10:14:00Z", "user"), // you 4 min
      ev("2026-11-24T10:15:00Z", "error"), // agent 1 min (failed turn)
      ev("2026-11-25T09:00:00Z", "user"), // overnight: you capped at 15 min
      ev("2026-11-25T09:02:00Z", "turn_end"), // agent 2 min
    ]);
    const m = 60_000;
    expect(t.agentMs).toBe(13 * m);
    expect(t.youMs).toBe(19 * m);
    expect(t.byDay).toEqual({ "2026-11-24": { agentMs: 11 * m, youMs: 4 * m }, "2026-11-25": { agentMs: 2 * m, youMs: 15 * m } });
  });
});

describe("hoursToLog", () => {
  it("rounds up to whole steps", () => {
    expect(hoursToLog(0, 15)).toBe(0);
    expect(hoursToLog(60_000, 15)).toBe(0.25);
    expect(hoursToLog(46 * 60_000, 15)).toBe(1);
    expect(hoursToLog(61 * 60_000, 30)).toBe(1.5);
  });
});

describe("starting from a work item", () => {
  const item = { ref: "#42", title: "ADC drifts", kind: "Bug", labels: [], url: null, description: null, repository: null };

  it("asks for research, triage and a plan first, with nothing changed until you approve", () => {
    const text = workItemPrompt(item, "plan");
    expect(text).toMatch(/^Before changing anything, research and triage this bug, then propose a plan\./);
    expect(text).toContain("until I approve the plan");
    expect(text).toContain("Then stop and wait for my go-ahead.");
    expect(text).toContain("Bug: #42 ADC drifts");
    expect(workItemPrompt(item, "none")).toBe("");
  });

  it("picks the agent's planning or read-only mode", () => {
    expect(planningMode([{ id: "default", name: "Ask before edits" }, { id: "plan", name: "Plan" }])).toBe("plan");
    expect(planningMode([{ id: "ask", name: "Ask" }, { id: "code", name: "Code" }])).toBe("ask");
    expect(planningMode([{ id: "default", name: "Default" }, { id: "yolo", name: "YOLO" }])).toBeNull();
  });
});

describe("workItemPrompt", () => {
  it("starts a session with the item's title, link and description", () => {
    expect(
      workItemPrompt({ ref: "#42", title: "ADC drifts", kind: "Bug", labels: ["analog"], url: "https://x/42", description: "Steps…", repository: null }),
    ).toBe("Please work on this bug.\n\nBug: #42 ADC drifts\nLabels: analog\nLink: https://x/42\n\nSteps…");
  });
});
