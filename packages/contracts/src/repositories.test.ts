import { describe, expect, it } from "vitest";
import { pickRemoteUrl } from "./git.ts";
import type { Host, Repo, RepoStatus } from "./model.ts";
import { compareInstances, groupRepositories, normalizeRemote, repositoryKey } from "./repositories.ts";
import { shortRevision } from "./vcs.ts";

describe("normalizeRemote", () => {
  it("gives one key for the usual spellings of a remote", () => {
    const key = "github.com/blanders2/projai";
    for (const u of [
      "git@github.com:blanders2/projAI.git",
      "https://github.com/blanders2/projAI",
      "https://user:token@github.com/blanders2/projAI.git/",
      "ssh://git@github.com:22/blanders2/projAI.git",
      "git@github.com:/blanders2/projAI",
    ]) expect(normalizeRemote(u)).toBe(key);
  });
  it("keeps local paths and different hosts apart", () => {
    expect(normalizeRemote("/srv/git/app.git")).toBe("/srv/git/app");
    expect(normalizeRemote("file:///srv/git/app")).toBe("/srv/git/app");
    expect(normalizeRemote("lab:/srv/git/app.git")).toBe("lab/srv/git/app");
    expect(normalizeRemote("C:\\repos\\app")).toBe("c:/repos/app");
    expect(normalizeRemote("gitlab.com:x/app")).not.toBe(normalizeRemote("github.com:x/app"));
    expect(normalizeRemote("")).toBeNull();
    expect(normalizeRemote(null)).toBeNull();
  });
});

describe("pickRemoteUrl", () => {
  it("prefers origin, else the first remote", () => {
    expect(pickRemoteUrl("remote.upstream.url https://a/x\nremote.origin.url git@b:y.git\n")).toBe("git@b:y.git");
    expect(pickRemoteUrl("remote.fork.url https://a/x\n")).toBe("https://a/x");
    expect(pickRemoteUrl("")).toBeNull();
  });
});

const repo = (id: string, hostId: string, remoteUrl: string | null, createdAt: string): Repo => ({
  id,
  projectId: "p",
  hostId,
  kind: "git",
  name: `folder-${id}`,
  path: `/src/${id}`,
  remoteUrl,
  identity: null,
  archived: false,
  worktreeOf: null,
  createdAt,
});
const hosts: Host[] = [
  { id: "local", name: "This computer", kind: "local", sshTarget: null, platform: "linux", createdAt: "" },
  { id: "lab", name: "lab-server", kind: "ssh", sshTarget: "lab", platform: "linux", createdAt: "" },
];
const status = (repoId: string, vcs: Partial<NonNullable<RepoStatus["vcs"]>>): RepoStatus => ({
  repoId,
  checkedAt: "",
  error: null,
  vcs: { vcs: "git", branch: "main", upstream: "origin/main", ahead: 0, behind: 0, dirty: 0, fetchedAt: null, fetchError: null, revision: "a".repeat(40), remoteUrl: null, identity: null, ...vcs },
});

describe("groupRepositories", () => {
  it("groups instances by normalized remote; instances without one stand alone", () => {
    const groups = groupRepositories([
      repo("2", "lab", "https://github.com/me/app", "2026-01-02"),
      repo("1", "local", "git@github.com:me/app.git", "2026-01-01"),
      repo("3", "local", null, "2026-01-03"),
      repo("4", "lab", null, "2026-01-04"),
      { ...repo("5", "local", null, "2026-01-05"), kind: "folder" }, // folders aren't repositories
    ]);
    expect(groups.map((g) => [g.name, g.instances.map((i) => i.id)])).toEqual([
      ["app", ["1", "2"]],
      ["folder-3", ["3"]],
      ["folder-4", ["4"]],
    ]);
  });

  it("groups by identity when the version control reports one, named from the remote", () => {
    const groups = groupRepositories([
      { ...repo("1", "local", "https://svn.example.com/repo/trunk", "1"), identity: "svn:1234" },
      { ...repo("2", "lab", "svn+ssh://svn.example.com/repo/branches/x", "2"), identity: "svn:1234" },
    ]);
    expect(groups.map((g) => [g.key, g.name, g.instances.length])).toEqual([["svn:1234", "trunk", 2]]);
    expect(repositoryKey({ identity: null, remoteUrl: "git@github.com:me/app.git" })).toBe("github.com/me/app");
  });
});

describe("shortRevision", () => {
  it("shortens commit shas and keeps revision numbers", () => {
    expect(shortRevision("a".repeat(40))).toBe("aaaaaaa");
    expect(shortRevision("1234")).toBe("1234");
  });
});

describe("compareInstances", () => {
  const a = repo("1", "local", "x", "1");
  const b = repo("2", "lab", "x", "2");
  it("says when instances are at the same commit", () => {
    expect(compareInstances([a], [], hosts)).toEqual({ kind: "single" });
    expect(compareInstances([a, b], [status("1", {})], hosts)).toEqual({ kind: "unknown", text: "Waiting for status from lab-server" });
    // An unreachable computer doesn't block comparing the others.
    const c = repo("3", "lab", "x", "3");
    expect(compareInstances([a, repo("4", "local", "x", "4"), c], [status("1", {}), status("4", {})], hosts)).toEqual({
      kind: "in-sync",
      text: "All 2 instances are at the same commit (aaaaaaa) (no status yet from lab-server)",
    });
    expect(compareInstances([a, b], [status("1", {}), status("2", { dirty: 2 })], hosts)).toEqual({
      kind: "in-sync",
      text: "All 2 instances are at the same commit (aaaaaaa); uncommitted changes on lab-server",
    });
  });
  it("explains differences: which is behind, or different branches", () => {
    expect(compareInstances([a, b], [status("1", {}), status("2", { revision: "b".repeat(40), behind: 3 })], hosts)).toEqual({
      kind: "differ",
      text: "Different commits on main: lab-server is 3 behind origin/main",
    });
    expect(compareInstances([a, b], [status("1", {}), status("2", { revision: "b".repeat(40), branch: "feature" })], hosts)).toEqual({
      kind: "differ",
      text: "On different branches: main (this computer), feature (lab-server)",
    });
  });
});
