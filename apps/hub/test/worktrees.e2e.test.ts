import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type Repo, type Snapshot, type WireMessage, type WorkItem } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/**
 * Worktrees and session logs end to end (roadmap 17): a real hub and hostd make a git worktree of an instance for a
 * work item, a session works in it, and finishing the item saves the session's log on this computer (compressed)
 * and removes the worktree, refusing first while it holds unsaved work.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-wt-"));
const fakeAgent = fileURLToPath(new URL("./fixtures/fake-agent.mjs", import.meta.url));
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let snap: Snapshot | null = null;

async function until<T>(what: string, fn: () => T | undefined | null | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" }).toString();

beforeAll(async () => {
  process.env.PROJAI_AGENT_GEMINI = JSON.stringify([process.execPath, fakeAgent]);
  process.env.FAKE_AGENT_STATE = path.join(tmp, "fake-agent-state.json");
  hub = await startHub({ port: 0, dataDir: path.join(tmp, "data"), webDist: null, log: () => {} });
  ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws`);
  client = new RpcPeer<typeof HubMethods>({
    send: (m) => ws.send(JSON.stringify(m)),
    onNotification: (method, params) => {
      if (method === "snapshot") snap = params as Snapshot;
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
  delete process.env.PROJAI_AGENT_GEMINI;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("worktrees and session logs", () => {
  const repoDir = path.join(tmp, "src", "shop");
  let item: WorkItem;
  let instance: Repo;
  let wt: Repo;
  let sessionId = "";

  it("makes a worktree of an instance next to it, on the item's branch, associated with the item", async () => {
    const remote = path.join(tmp, "remote.git");
    fs.mkdirSync(remote, { recursive: true });
    git(remote, "init", "-q", "--bare", "-b", "main");
    fs.mkdirSync(repoDir, { recursive: true });
    git(repoDir, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repoDir, "app.txt"), "v1\n");
    git(repoDir, "add", ".");
    git(repoDir, "commit", "-q", "-m", "init");
    git(repoDir, "remote", "add", "origin", remote);
    git(repoDir, "push", "-q", "-u", "origin", "main");
    const project = await client.call("projects.create", { name: "Shop" });
    instance = await client.call("repos.add", { projectId: project.id, hostId: "local", path: repoDir, name: null });
    item = await client.call("workItems.create", { projectId: project.id, title: "Crash on start", description: null, kind: "bug" });
    const r = await client.call("worktrees.create", { sourceRepoIds: [instance.id], branch: "fix/crash-on-start", item });
    wt = r.repos[0]!;
    expect(wt).toMatchObject({ worktreeOf: instance.id, name: "shop (fix/crash-on-start)", path: path.join(tmp, "src", "shop.worktrees", "fix-crash-on-start") });
    expect(git(wt.path, "branch", "--show-current").trim()).toBe("fix/crash-on-start");
    expect(git(repoDir, "worktree", "list")).toContain(wt.path);
    const s = await until("the link", () => snap?.workItemLinks.some((l) => l.itemKey === item.key && l.repoId === wt.id) && snap);
    expect(s.repos.find((x) => x.id === wt.id)?.remoteUrl).toBe(instance.remoteUrl);
    await expect(client.call("worktrees.create", { sourceRepoIds: [instance.id], branch: "bad..name", item: null })).rejects.toThrow(/valid branch/);
  });

  it("keeps a log of a work item's session on this computer when it's completed", async () => {
    const s = await client.call("sessions.create", { repoId: wt.id, agent: "gemini" });
    sessionId = s.id;
    await client.call("workItems.associate", { item, sessionId, repoId: null, note: null });
    await until("the agent", () => snap?.sessions.find((x) => x.id === sessionId)?.status === "idle");
    await client.call("sessions.prompt", { sessionId, text: "Look at the crash" });
    await until("the reply", () => snap?.sessions.find((x) => x.id === sessionId)?.status === "idle" && snap.sessions.find((x) => x.id === sessionId)!.title === "Look at the crash");
    await new Promise((r) => setTimeout(r, 300));
    await client.call("sessions.setCompleted", { sessionId, completed: true });
    const log = await until("the log", () => snap?.sessionLogs.find((l) => l.sessionId === sessionId));
    expect(log).toMatchObject({ itemKey: item.key, itemTitle: "Crash on start", sessionTitle: "Look at the crash" });
    const res = await fetch(`http://127.0.0.1:${hub.port}/api/logs/${log.id}`);
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="look-at-the-crash-.*\.md"/);
    const text = await res.text();
    expect(text).toContain("> Work item: Crash on start");
    expect(text).toContain("## You\n\n> Look at the crash");
    // Compressed on disk, under the hub's data folder only.
    const files = fs.readdirSync(path.join(tmp, "data", "logs"), { recursive: true }).map(String).filter((f) => f.endsWith(".md.gz"));
    expect(files).toHaveLength(1);
    expect(fs.existsSync(path.join(wt.path, "projai-sessions"))).toBe(false);
  });

  it("won't remove a worktree with uncommitted or unpushed work unless forced, and keeps the branch", async () => {
    fs.writeFileSync(path.join(wt.path, "app.txt"), "v2\n");
    git(wt.path, "commit", "-q", "-am", "fix");
    fs.writeFileSync(path.join(wt.path, "notes.txt"), "wip\n");
    const first = await client.call("worktrees.finishItem", { itemKey: item.key, force: false });
    expect(first.blocked).toEqual([{ repoId: wt.id, name: "shop (fix/crash-on-start)", dirty: 1, unpushed: 1 }]);
    expect(fs.existsSync(wt.path)).toBe(true);
    const done = await client.call("worktrees.finishItem", { itemKey: item.key, force: true });
    expect(done.removed).toEqual([wt.id]);
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(git(repoDir, "worktree", "list")).not.toContain(wt.path);
    expect(git(repoDir, "branch", "--list", "fix/crash-on-start")).toContain("fix/crash-on-start");
    const s = await until("the archived instance", () => snap?.repos.find((x) => x.id === wt.id)?.archived && snap);
    expect(s.sessions.find((x) => x.id === sessionId)).toBeTruthy(); // its session (and transcript) stay
  });

  it("keeps the log when a work item's session is deleted, and none for other sessions", async () => {
    const other = await client.call("sessions.create", { repoId: instance.id, agent: "gemini" });
    await client.call("workItems.associate", { item, sessionId: other.id, repoId: null, note: null });
    await until("the agent", () => snap?.sessions.find((x) => x.id === other.id)?.status === "idle");
    await client.call("sessions.remove", { sessionId: other.id });
    await until("its log", () => snap?.sessionLogs.some((l) => l.sessionId === other.id));
    const plain = await client.call("sessions.create", { repoId: instance.id, agent: "gemini" });
    await expect(client.call("logs.save", { sessionId: plain.id })).rejects.toThrow(/isn't linked to a work item/);
  });
});
