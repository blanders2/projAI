import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { groupRepositories, RpcPeer, type HubMethods, type Repo, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/**
 * SVN end to end (roadmap 18): a real hub and hostd with a repository made by `svnadmin create` (over file://, standing
 * in for a server). An SVN checkout joins a project as an instance of its repository, with its status, a session's
 * changes, and a worktree (another checkout) on a branch that's only made on the server once you've said so.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-svn-e2e-"));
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
const svn = (cwd: string, ...args: string[]) => execFileSync("svn", ["--non-interactive", ...args], { cwd, stdio: "pipe" }).toString().trim();
const hasSvn = (() => {
  try {
    execFileSync("svnadmin", ["--version", "--quiet"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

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

describe.skipIf(!hasSvn)("SVN locations", () => {
  const url = pathToFileURL(path.join(tmp, "repo")).href;
  const wc = path.join(tmp, "src", "shop");
  let projectId = "";
  let instance: Repo;

  it("adds an SVN checkout as an instance, grouped with another checkout of the same repository", async () => {
    execFileSync("svnadmin", ["create", path.join(tmp, "repo")]);
    svn(tmp, "mkdir", "-q", "--parents", "-m", "layout", `${url}/trunk`, `${url}/branches/old`);
    svn(tmp, "checkout", "-q", `${url}/trunk`, wc);
    fs.writeFileSync(path.join(wc, "app.txt"), "v1\n");
    svn(wc, "add", "-q", "app.txt");
    svn(wc, "commit", "-q", "-m", "app");
    svn(tmp, "checkout", "-q", `${url}/branches/old`, path.join(tmp, "src", "old"));
    projectId = (await client.call("projects.create", { name: "Shop" })).id;
    instance = await client.call("repos.add", { projectId, hostId: "local", path: wc, name: null });
    expect(instance).toMatchObject({ kind: "svn", remoteUrl: url });
    expect(instance.identity).toMatch(/^svn:[0-9a-f-]{36}$/);
    const old = await client.call("repos.add", { projectId, hostId: "local", path: path.join(tmp, "src", "old"), name: null });
    const status = await until("status", () => snap?.repoStatuses.find((s) => s.repoId === instance.id && s.vcs));
    expect(status.vcs).toMatchObject({ vcs: "svn", branch: "trunk", revision: "2", ahead: 0, dirty: 0 });
    const repos = await until("repos", () => snap?.repos.filter((r) => r.projectId === projectId).length === 2 && snap.repos.filter((r) => r.projectId === projectId));
    expect(groupRepositories(repos).map((g) => [g.name, g.instances.map((i) => i.id)])).toEqual([["repo", [instance.id, old.id]]]);
  });

  it("records a session's start revision and lists what it changed", async () => {
    const s = await client.call("sessions.create", { repoId: instance.id, agent: "gemini" });
    expect(s.baseRevision).toBe("2");
    fs.writeFileSync(path.join(wc, "app.txt"), "v2\n");
    fs.writeFileSync(path.join(wc, "notes.md"), "n\n");
    const ch = await client.call("compare.changes", { sessionId: s.id });
    expect(ch).toMatchObject({ base: "2", error: null, files: [{ path: "app.txt", status: "M" }, { path: "notes.md", status: "?" }] });
    expect(ch.baseLabel).toBe("since the session started (2)");
    await client.call("sessions.remove", { sessionId: s.id });
  });

  it("makes a worktree on a new branch only after you agree to the server commit, and removes it", async () => {
    const first = await client.call("worktrees.create", { sourceRepoIds: [instance.id], branch: "fix/crash", item: null });
    expect(first.repos).toEqual([]);
    expect(first.failed).toEqual([{ repoId: instance.id, error: `The branch doesn't exist on the SVN server yet (${url}/branches/fix-crash)`, needsServerBranch: `${url}/branches/fix-crash` }]);
    expect(svn(tmp, "list", `${url}/branches`)).toBe("old/");
    const second = await client.call("worktrees.create", { sourceRepoIds: [instance.id], branch: "fix/crash", item: null, serverBranch: true });
    const wt = second.repos[0]!;
    expect(wt).toMatchObject({ kind: "svn", worktreeOf: instance.id, path: path.join(tmp, "src", "shop.worktrees", "fix-crash"), identity: instance.identity });
    expect(svn(tmp, "list", `${url}/branches`)).toBe("fix-crash/\nold/");
    const st = await until("worktree status", () => snap?.repoStatuses.find((s) => s.repoId === wt.id && s.vcs));
    expect(st.vcs).toMatchObject({ branch: "branches/fix-crash" });
    fs.writeFileSync(path.join(wt.path, "wip.txt"), "w\n");
    expect(await client.call("worktrees.remove", { repoId: wt.id, force: false })).toEqual({ removed: false, dirty: 1, unpushed: 0 });
    expect(await client.call("worktrees.remove", { repoId: wt.id, force: true })).toEqual({ removed: true, dirty: 1, unpushed: 0 });
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(svn(tmp, "list", `${url}/branches`)).toBe("fix-crash/\nold/"); // the branch stays
  });
});
