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
