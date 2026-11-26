import { describe, expect, it } from "vitest";
import { parsePorcelainV2, remoteShellCommand, syncState, toRemoteUriPath, vscodeArgs } from "./git.ts";

describe("parsePorcelainV2", () => {
  it("reads branch, upstream, ahead/behind and counts entries", () => {
    const out = [
      "# branch.oid 1234abcd",
      "# branch.head main",
      "# branch.upstream origin/main",
      "# branch.ab +2 -3",
      "1 .M N... 100644 100644 100644 aaa bbb src/a.ts",
      "2 R. N... 100644 100644 100644 aaa bbb R100 new.ts\told.ts",
      "u UU N... 100644 100644 100644 100644 a b c conflict.ts",
      "? untracked.txt",
      "! ignored.log",
      "",
    ].join("\n");
    expect(parsePorcelainV2(out)).toEqual({
      branch: "main",
      upstream: "origin/main",
      ahead: 2,
      behind: 3,
      dirty: 4,
      fetchedAt: null,
      fetchError: null,
      revision: "1234abcd",
    });
    expect(parsePorcelainV2("# branch.oid (initial)\n# branch.head main\n").revision).toBeNull();
  });

  it("handles detached HEAD, no upstream, and CRLF", () => {
    const s = parsePorcelainV2("# branch.oid abc\r\n# branch.head (detached)\r\n");
    expect(s.branch).toBeNull();
    expect(s.upstream).toBeNull();
    expect(s.dirty).toBe(0);
  });
});

describe("syncState", () => {
  const base = { vcs: "git" as const, branch: "main", upstream: "origin/main", ahead: 0, behind: 0, dirty: 0, fetchedAt: null, fetchError: null, revision: null, remoteUrl: null, identity: null };
  it("classifies", () => {
    expect(syncState(null, null)).toBe("unknown");
    expect(syncState(base, "boom")).toBe("error");
    expect(syncState({ ...base, upstream: null }, null)).toBe("no-upstream");
    expect(syncState(base, null)).toBe("up-to-date");
    expect(syncState({ ...base, behind: 1 }, null)).toBe("behind");
    expect(syncState({ ...base, ahead: 1 }, null)).toBe("ahead");
    expect(syncState({ ...base, ahead: 1, behind: 1 }, null)).toBe("diverged");
  });
});

describe("VS Code remote paths", () => {
  it("converts Windows paths", () => {
    expect(toRemoteUriPath("C:\\src\\my app", "win32")).toBe("/c:/src/my app");
    expect(toRemoteUriPath("D:\\", "win32")).toBe("/d:/");
  });
  it("leaves POSIX paths alone", () => {
    expect(toRemoteUriPath("/home/me/app", "linux")).toBe("/home/me/app");
  });
  it("builds --folder-uri for ssh hosts and a plain path locally", () => {
    expect(vscodeArgs({ path: "/srv/app" }, { kind: "local", sshTarget: null, platform: "linux" })).toEqual(["/srv/app"]);
    expect(vscodeArgs({ path: "C:\\src\\my app" }, { kind: "ssh", sshTarget: "me@win-box", platform: "win32" })).toEqual([
      "--folder-uri",
      "vscode-remote://ssh-remote+me%40win-box/c:/src/my%20app",
    ]);
  });
});

describe("remoteShellCommand", () => {
  it("quotes POSIX paths safely", () => {
    expect(remoteShellCommand("/home/me/it's here", "linux")).toBe(`cd '/home/me/it'\\''s here' && exec "\${SHELL:-/bin/sh}" -l`);
  });
  it("uses cmd syntax on Windows", () => {
    expect(remoteShellCommand("C:\\src\\app", "win32")).toBe('cd /d "C:\\src\\app" && cmd');
  });
});
