// Verifies that settingsWithDefaults fills missing or invalid HubSettings fields from DEFAULT_SETTINGS.
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, settingsWithDefaults, Snapshot } from "./model.ts";

describe("settingsWithDefaults", () => {
  it("returns the defaults for nothing or a non-object", () => {
    expect(settingsWithDefaults(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(settingsWithDefaults(null)).toEqual(DEFAULT_SETTINGS);
    expect(settingsWithDefaults("x")).toEqual(DEFAULT_SETTINGS);
  });

  it("fills a field an older hub doesn't send and keeps the rest", () => {
    const { terminal: _, ...older } = { ...DEFAULT_SETTINGS, statusIntervalSec: 60, diffTool: ["bcompare", "{left}", "{right}"] };
    expect(settingsWithDefaults(older)).toEqual({ ...DEFAULT_SETTINGS, statusIntervalSec: 60, diffTool: ["bcompare", "{left}", "{right}"] });
  });

  it("replaces only the invalid field, and fills missing notification switches", () => {
    const got = settingsWithDefaults({ ...DEFAULT_SETTINGS, statusIntervalSec: 1, workItemStart: "plan", notify: { turnEnd: true } });
    expect(got.statusIntervalSec).toBe(DEFAULT_SETTINGS.statusIntervalSec);
    expect(got.notify).toEqual({ ...DEFAULT_SETTINGS.notify, turnEnd: true });
  });

  it("drops unknown fields so the snapshot still parses", () => {
    const got = settingsWithDefaults({ ...DEFAULT_SETTINGS, fromTheFuture: 1 });
    expect(got).toEqual(DEFAULT_SETTINGS);
    expect(Snapshot.shape.settings.safeParse(got).success).toBe(true);
  });
});
