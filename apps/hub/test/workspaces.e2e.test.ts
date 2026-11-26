import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type Snapshot, type WireMessage, type WorkItem, type Workspace } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/**
 * Work-item workspaces end to end: a real hub and hostd clone two "remote" repositories (bare repos on disk) into a
 * work item's folder, a session works there, and archiving moves the folder with the session logs.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-ws-"));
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

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" }).toString();

/** A bare repository with one commit on main (and optionally another branch). */
function remote(name: string, branch?: string): string {
  const bare = path.join(tmp, "remotes", `${name}.git`);
  fs.mkdirSync(bare, { recursive: true });
  git(bare, "init", "-q", "--bare", "-b", "main");
  const work = path.join(tmp, "seed", name);
  fs.mkdirSync(work, { recursive: true });
  git(work, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(work, "README.md"), `# ${name}\n`);
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "init");
  git(work, "remote", "add", "origin", bare);
  git(work, "push", "-q", "origin", "main");
  if (branch) {
    git(work, "checkout", "-q", "-b", branch);
    fs.writeFileSync(path.join(work, "started.txt"), "someone started this\n");
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", "start");
    git(work, "push", "-q", "origin", branch);
  }
  return bare;
}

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

describe("work-item workspaces", () => {
  let item: WorkItem;
  let workspace: Workspace;
  const root = path.join(tmp, "work");

  it("clones the repositories into the item's folder on its branch, and adds them as instances", async () => {
    const api = remote("api");
    const web = remote("web", "fix/login-times-out");
    await client.call("settings.update", { workspaceRoot: root });
    const project = await client.call("projects.create", { name: "Shop App" });
    item = await client.call("workItems.create", { projectId: project.id, title: "Login times out", description: null, kind: "bug" });
    const r = await client.call("workspaces.create", {
      projectId: project.id,
      item,
      hostId: "local",
      path: path.join(root, "shop-app", "login-times-out"),
      branch: "fix/login-times-out",
      remotes: [api, web, path.join(tmp, "remotes", "missing.git")],
    });
    workspace = r.workspace;
    expect(r.failed).toEqual([{ remote: path.join(tmp, "remotes", "missing.git"), error: expect.any(String) }]);
    expect(workspace).toMatchObject({ status: "active", branch: "fix/login-times-out", itemKey: item.key, path: path.join(root, "shop-app", "login-times-out") });
    expect(workspace.repoIds).toHaveLength(2);
    // api got a new branch; web checked out the one already on its remote.
    expect(git(path.join(workspace.path, "api"), "branch", "--show-current").trim()).toBe("fix/login-times-out");
    expect(fs.readFileSync(path.join(workspace.path, "web", "started.txt"), "utf8")).toContain("someone started");
    const s = await until("the instances and their status", () => {
      const st = snap?.repoStatuses.filter((x) => workspace.repoIds.includes(x.repoId) && x.git?.branch === "fix/login-times-out");
      return st?.length === 2 && snap;
    });
    expect(s.repos.filter((x) => workspace.repoIds.includes(x.id)).map((x) => [x.name, x.archived])).toEqual([
      ["api", false],
      ["web", false],
    ]);
    expect(s.workItemLinks.filter((l) => l.itemKey === item.key).map((l) => l.repoId).sort()).toEqual([...workspace.repoIds].sort());
  });

  it("refuses a second workspace for the item on the same computer, and bad branch names", async () => {
    const base = { projectId: workspace.projectId, item, hostId: "local", remotes: ["x"] };
    await expect(client.call("workspaces.create", { ...base, path: path.join(root, "again"), branch: "fix/x" })).rejects.toThrow(/already has a workspace/);
    await expect(client.call("workspaces.create", { ...base, path: path.join(root, "again"), branch: "bad..name" })).rejects.toThrow(/isn't a valid branch/);
  });

  it("archives the folder with the session logs, completes the sessions and stops listing the instances", async () => {
    const [apiId, webId] = workspace.repoIds as [string, string];
    const session = await client.call("sessions.create", { repoId: apiId, agent: "gemini", locations: [webId] });
    await until("the agent", () => snap?.sessions.find((x) => x.id === session.id)?.status === "idle");
    await client.call("sessions.prompt", { sessionId: session.id, text: "Please look at the login timeout" });
    await until("the reply", () => snap?.sessions.find((x) => x.id === session.id)?.status === "idle" && snap.sessions.find((x) => x.id === session.id)!.title !== "New Gemini CLI session");
    await new Promise((r) => setTimeout(r, 300));

    const archived = await client.call("workspaces.archive", { workspaceId: workspace.id });
    const target = path.join(root, "archive", "shop-app", "login-times-out");
    expect(archived).toMatchObject({ status: "archived", archivedPath: target });
    expect(fs.existsSync(workspace.path)).toBe(false);
    expect(fs.readFileSync(path.join(target, "api", "README.md"), "utf8")).toBe("# api\n");
    const logs = fs.readdirSync(path.join(target, "projai-sessions"));
    expect(logs).toEqual(["01-please-look-at-the-login-timeout.jsonl", "01-please-look-at-the-login-timeout.md"]);
    const md = fs.readFileSync(path.join(target, "projai-sessions", logs[1]!), "utf8");
    expect(md).toContain("## You\n\n> Please look at the login timeout");
    expect(md).toContain("- Where: api + web");
    expect(fs.readFileSync(path.join(target, "WORK-ITEM.md"), "utf8")).toContain("- Branch: fix/login-times-out");

    const s = await until("the snapshot", () => snap?.workspaces.find((w) => w.id === workspace.id)?.status === "archived" && snap);
    expect(s.repos.filter((x) => workspace.repoIds.includes(x.id)).map((x) => [x.archived, x.path])).toEqual([
      [true, path.join(target, "api")],
      [true, path.join(target, "web")],
    ]);
    expect(s.sessions.find((x) => x.id === session.id)?.completedAt).toBeTruthy();
  });
});
