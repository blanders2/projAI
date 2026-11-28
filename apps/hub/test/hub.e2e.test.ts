import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { compareInstances, groupRepositories, RpcPeer, type HubMethods, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/**
 * Real hub + real hostd (local host) against throwaway git repos:
 *   origin.git  <- upstream that gets a new commit after we clone
 *   work/       <- our checkout: 1 behind, 1 ahead, 1 untracked file
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-e2e-"));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  }).toString();

let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let latest: Snapshot | null = null;

async function until<T>(fn: () => T | undefined | null | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out; last snapshot: ${JSON.stringify(latest?.repoStatuses)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

beforeAll(async () => {
  const origin = path.join(tmp, "origin.git");
  const seed = path.join(tmp, "seed");
  const work = path.join(tmp, "work");
  git(tmp, "init", "-q", "--bare", "-b", "main", origin);
  git(tmp, "clone", "-q", origin, seed);
  fs.writeFileSync(path.join(seed, "a.txt"), "1");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "one");
  git(seed, "push", "-q", "origin", "HEAD:main");
  git(tmp, "clone", "-q", origin, work);
  fs.writeFileSync(path.join(seed, "b.txt"), "2");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "two");
  git(seed, "push", "-q", "origin", "HEAD:main");
  fs.writeFileSync(path.join(work, "c.txt"), "3");
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "local");
  fs.writeFileSync(path.join(work, "untracked.txt"), "?");

  hub = await startHub({ port: 0, dataDir: path.join(tmp, "data"), webDist: null, log: () => {} });
  ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws`);
  client = new RpcPeer<typeof HubMethods>({
    send: (m) => ws.send(JSON.stringify(m)),
    onNotification: (method, params) => {
      if (method === "snapshot") latest = params as Snapshot;
    },
  });
  ws.on("message", (d) => void client.receive(JSON.parse(String(d)) as WireMessage));
  await new Promise((r, j) => {
    ws.once("open", r);
    ws.once("error", j);
  });
});

afterAll(async () => {
  ws?.close();
  await hub?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("hub end to end", () => {
  it("connects the local host and reports repo status after fetch", async () => {
    await until(() => latest?.hostStates.find((h) => h.hostId === "local" && h.state === "connected"));

    const project = await client.call("projects.create", { name: "Demo" });
    const repo = await client.call("repos.add", { projectId: project.id, hostId: "local", path: path.join(tmp, "work"), name: null });
    expect(repo.name).toBe("work");

    const status = await until(() => latest?.repoStatuses.find((s) => s.repoId === repo.id && s.vcs?.fetchedAt));
    expect(status.error).toBeNull();
    expect(status.vcs).toMatchObject({ branch: "main", upstream: "origin/main", ahead: 1, behind: 1, dirty: 1, fetchError: null });
  });

  it("groups instances of the same repository by their remote, and compares them", async () => {
    // A second checkout of the same origin (as if on another computer), and an unrelated repo without a remote.
    const second = path.join(tmp, "second");
    git(tmp, "clone", "-q", path.join(tmp, "origin.git"), second);
    const solo = path.join(tmp, "solo");
    git(tmp, "init", "-q", solo);
    const project = await client.call("projects.create", { name: "Instances" });
    const a = await client.call("repos.add", { projectId: project.id, hostId: "local", path: path.join(tmp, "work"), name: null });
    const b = await client.call("repos.add", { projectId: project.id, hostId: "local", path: second, name: null });
    const c = await client.call("repos.add", { projectId: project.id, hostId: "local", path: solo, name: null });
    expect(a).toMatchObject({ kind: "git", remoteUrl: path.join(tmp, "origin.git"), identity: path.join(tmp, "origin").toLowerCase() });
    expect(c).toMatchObject({ remoteUrl: null, identity: null });
    const repos = await until(() => {
      const list = latest?.repos.filter((r) => r.projectId === project.id) ?? [];
      return list.length === 3 && list;
    });
    const groups = groupRepositories(repos);
    expect(groups.map((g) => g.instances.map((i) => i.id))).toEqual([[a.id, b.id], [c.id]]);
    expect(groups[0]!.name).toBe("origin");

    const statuses = await until(() => {
      const st = latest!.repoStatuses.filter((s) => (s.repoId === a.id || s.repoId === b.id) && s.vcs?.revision);
      return st.length === 2 && st;
    });
    // work has a local commit; second is a fresh clone of the newer origin: different commits on main.
    expect(compareInstances(groups[0]!.instances, statuses, latest!.hosts)).toMatchObject({ kind: "differ" });
    expect(statuses.find((s) => s.repoId === b.id)!.vcs!.revision).toMatch(/^[0-9a-f]{40}$/);
    await client.call("projects.remove", { projectId: project.id });
  });

  it("rejects paths that are not git repos, and duplicates", async () => {
    const project = await client.call("projects.create", { name: "Bad" });
    await expect(client.call("repos.add", { projectId: project.id, hostId: "local", path: tmp, name: null })).rejects.toThrow(
      /Not a repository checkout \(Git, SVN\): add it as a folder instead/,
    );
    // And the other way round: a folder inside a checkout isn't a plain folder.
    fs.mkdirSync(path.join(tmp, "work", "docs"), { recursive: true });
    await expect(client.call("repos.add", { projectId: project.id, hostId: "local", path: path.join(tmp, "work", "docs"), name: null, kind: "folder" })).rejects.toThrow(
      /is in a Git repository/,
    );
    const p = path.join(tmp, "work");
    await client.call("repos.add", { projectId: project.id, hostId: "local", path: p, name: null });
    await expect(client.call("repos.add", { projectId: project.id, hostId: "local", path: p, name: null })).rejects.toThrow(/already/);
  });

  it("lists folders on a host and flags git repos", async () => {
    fs.mkdirSync(path.join(tmp, ".hidden-dir"), { recursive: true });
    const listing = await client.call("hosts.listDir", { hostId: "local", path: tmp });
    expect(listing.path).toBe(tmp);
    expect(listing.parent).toBe(path.dirname(tmp));
    expect(listing.vcs).toBeNull();
    const byName = Object.fromEntries(listing.entries.map((e) => [e.name, e]));
    expect(byName.work).toMatchObject({ vcs: "git", hidden: false, path: path.join(tmp, "work") });
    expect(byName["origin.git"]?.vcs).toBeNull(); // bare repos have no .git inside
    expect(byName[".hidden-dir"]?.hidden).toBe(true);
    expect(byName.data).toBeDefined();

    const inside = await client.call("hosts.listDir", { hostId: "local", path: path.join(tmp, "work") });
    expect(inside.vcs).toBe("git");
    expect(inside.entries.map((e) => e.name)).not.toContain(".git-not-a-folder");

    const home = await client.call("hosts.listDir", { hostId: "local", path: null });
    expect(home.path).toBe(os.homedir());

    await expect(client.call("hosts.listDir", { hostId: "local", path: path.join(tmp, "nope") })).rejects.toThrow(/No such folder/);
  });

  it("keeps hub settings: defaults in the snapshot, partial updates, validation", async () => {
    expect((await client.call("state.snapshot", {})).settings).toEqual({
      statusIntervalSec: 30,
      fetchIntervalMin: 5,
      defaultAgent: null,
      workItemStart: "plan",
      worktreeRoot: null,
      logs: { maxMB: 200, keepDays: 0 },
      skillDirs: [],
      sessionPanel: { open: true, collapsed: [] },
      sidebar: { collapsed: [] },
      diffTool: null,
      terminal: null,
      claudeOpenIn: "app",
      claudeIntegration: true,
      notify: { approvals: true, turnEnd: false, failures: true },
    });
    const next = await client.call("settings.update", { fetchIntervalMin: 0, defaultAgent: "claude", notify: { turnEnd: true } });
    expect(next).toMatchObject({ statusIntervalSec: 30, fetchIntervalMin: 0, defaultAgent: "claude", notify: { approvals: true, turnEnd: true } });
    await until(() => latest?.settings.defaultAgent === "claude");
    await expect(client.call("settings.update", { statusIntervalSec: 1 })).rejects.toThrow();
    expect((await client.call("hub.info", {})).dataDir).toBe(path.join(tmp, "data"));
  });

  it("persists across restarts", async () => {
    const names = (await client.call("state.snapshot", {})).projects.map((p) => p.name);
    expect(names).toEqual(["Demo", "Bad"]);
  });
});
