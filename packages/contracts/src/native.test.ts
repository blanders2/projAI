// Opening sessions in the agents' own apps: launch commands, links, quoting, hook handling and folder matching.
import { describe, expect, it } from "vitest";
import {
  claudeNewLink,
  claudeResumeLink,
  commandLine,
  hookConfig,
  hookEffect,
  isInside,
  launchArgs,
  locationOf,
  remoteRunCommand,
  HOOKS,
} from "./native.ts";

const base = { sessionId: null, resume: false, cwd: "/src/app", addDirs: [], rules: null };

describe("launchArgs", () => {
  it("names a new Claude session and continues it later, with extra folders", () => {
    expect(launchArgs("claude", ["/bin/claude"], { ...base, sessionId: "u1", addDirs: ["/src/lib"] })).toEqual([
      "/bin/claude",
      "--session-id",
      "u1",
      "--add-dir",
      "/src/lib",
    ]);
    expect(launchArgs("claude", ["/bin/claude"], { ...base, sessionId: "u1", resume: true })).toEqual(["/bin/claude", "--resume", "u1"]);
    expect(launchArgs("claude", ["/bin/claude"], { ...base, prompt: "-fix it" })).toEqual(["/bin/claude", "--", "-fix it"]);
  });

  it("gives Grok its folder, session id and rules", () => {
    expect(launchArgs("grok", ["grok"], { ...base, sessionId: "u2", rules: "Skills: x" })).toEqual([
      "grok",
      "--cwd",
      "/src/app",
      "--session-id",
      "u2",
      "--rules",
      "Skills: x",
    ]);
  });

  it("keeps an override's argv in front", () => {
    expect(launchArgs("claude", ["node", "/x/fake.mjs"], { ...base })).toEqual(["node", "/x/fake.mjs"]);
    expect(launchArgs("gemini", ["gemini"], { ...base, addDirs: ["/a", "/b"] })).toEqual(["gemini", "--include-directories", "/a,/b"]);
    expect(launchArgs("opencode", ["opencode"], { ...base, addDirs: ["/a"] })).toEqual(["opencode"]);
  });
});

describe("links", () => {
  it("encodes the folder and prompt", () => {
    expect(claudeNewLink("/home/me/my app")).toBe("claude://code/new?folder=%2Fhome%2Fme%2Fmy%20app");
    expect(claudeNewLink("C:\\src", "fix #1")).toBe("claude://code/new?folder=C%3A%5Csrc&q=fix%20%231");
    expect(claudeResumeLink("local_abc-1")).toBe("claude://code/continue?session=local_abc-1");
  });
});

describe("quoting", () => {
  it("runs a command in a folder on another computer", () => {
    expect(remoteRunCommand("/home/me/it's", ["/usr/bin/claude", "--resume", "u1"], "linux")).toBe(
      "cd '/home/me/it'\\''s' && exec '/usr/bin/claude' '--resume' 'u1'",
    );
    expect(remoteRunCommand("C:\\src\\app", ["C:\\Users\\me\\.local\\bin\\claude.exe", "--add-dir", "D:\\x"], "win32")).toBe(
      'cd /d "C:\\src\\app" && "C:\\Users\\me\\.local\\bin\\claude.exe" "--add-dir" "D:\\x"',
    );
  });

  it("quotes hook commands only where needed", () => {
    expect(commandLine(["/usr/bin/node", "/home/me/.projai/claude-plugin/hook.cjs"], "linux")).toBe("/usr/bin/node /home/me/.projai/claude-plugin/hook.cjs");
    expect(commandLine(["/opt/my node/node", "x"], "darwin")).toBe("'/opt/my node/node' x");
    expect(commandLine(["C:\\Program Files\\nodejs\\node.exe", "C:\\h.cjs"], "win32")).toBe('"C:\\Program Files\\nodejs\\node.exe" "C:\\h.cjs"');
  });

  it("hooks every event projAI follows", () => {
    const cfg = hookConfig("node /h.cjs");
    expect(Object.keys(cfg.hooks)).toEqual([...HOOKS]);
    expect(cfg.hooks.Stop![0]!.hooks[0]).toEqual({ type: "command", command: "node /h.cjs", timeout: 10 });
  });
});

describe("hookEffect", () => {
  const e = (hook: (typeof HOOKS)[number], more: Record<string, string> = {}) => ({ hook, ts: "t", sessionId: "s", cwd: "/", ...more });
  it("maps hooks to statuses, records and notifications", () => {
    expect(hookEffect(e("UserPromptSubmit"))).toEqual({ status: "running", record: "user", notify: null });
    expect(hookEffect(e("Stop"))).toEqual({ status: "idle", record: "turn_end", notify: "done" });
    expect(hookEffect(e("Notification", { notificationType: "permission_prompt" })).notify).toBe("approval");
    expect(hookEffect(e("Notification", { notificationType: "idle_prompt" }))).toEqual({ status: null, record: null, notify: null });
    expect(hookEffect(e("SessionEnd")).status).toBe("stopped");
  });
});

describe("locationOf", () => {
  const locs = [
    { id: "app", hostId: "h", path: "/src/app" },
    { id: "wt", hostId: "h", path: "/src/app/.claude/worktrees/x" },
    { id: "other", hostId: "h2", path: "/src/app" },
    { id: "win", hostId: "w", path: "C:\\Src\\App" },
  ];
  it("finds the deepest location holding a folder, on that computer", () => {
    expect(locationOf(locs, "h", "/src/app", "linux")?.id).toBe("app");
    expect(locationOf(locs, "h", "/src/app/pkg/", "linux")?.id).toBe("app");
    expect(locationOf(locs, "h", "/src/app/.claude/worktrees/x/src", "linux")?.id).toBe("wt");
    expect(locationOf(locs, "h", "/src/application", "linux")).toBeNull();
    expect(locationOf(locs, "w", "c:/src/app/lib", "win32")?.id).toBe("win");
  });
  it("compares paths exactly on POSIX", () => {
    expect(isInside("/Src", "/src", "linux")).toBe(false);
    expect(isInside("/", "/x", "linux")).toBe(true);
  });
});
