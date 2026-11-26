import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/**
 * Compare in your diff tool (roadmap 15), end to end on this computer: a session's changes since it started, and two
 * instances of a repository. The diff tool is a stand-in that records what it was given.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-compare-"));
const fakeAgent = fileURLToPath(new URL("./fixtures/fake-agent.mjs", import.meta.url));
const fakeDiff = fileURLToPath(new URL("./fixtures/fake-diff.mjs", import.meta.url));
const diffLog = path.join(tmp, "diff.log");
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let snap: Snapshot | null = null;

type Seen = { left: string; right: string; leftLabel: string; rightLabel: string; leftHas: unknown; rightHas: unknown };
async function nextDiff(n: number): Promise<Seen> {
  const end = Date.now() + 10_000;
  for (;;) {
    const lines = fs.existsSync(diffLog) ? fs.readFileSync(diffLog, "utf8").trim().split("\n").filter(Boolean) : [];
    if (lines.length >= n) return JSON.parse(lines[n - 1]!) as Seen;
    if (Date.now() > end) throw new Error("the diff tool wasn't started");
    await new Promise((r) => setTimeout(r, 30));
  }
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" }).toString();

beforeAll(async () => {
  process.env.PROJAI_AGENT_GEMINI = JSON.stringify([process.execPath, fakeAgent]);
  process.env.FAKE_AGENT_STATE = path.join(tmp, "fake-agent-state.json");
  process.env.FAKE_DIFF_LOG = diffLog;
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
  await client.call("settings.update", { diffTool: [process.execPath, fakeDiff, "{left}", "{right}", "{leftLabel}", "{rightLabel}"] });
});

afterAll(async () => {
  ws?.close();
  await hub?.close();
  delete process.env.PROJAI_AGENT_GEMINI;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("comparing in the diff tool", () => {
  const repo = path.join(tmp, "app");
  let projectId = "";
  let repoId = "";
  let sessionId = "";

  it("records where a session started, and lists what changed since (commits by the agent included)", async () => {
    fs.mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, "a.txt"), "old\n");
    fs.writeFileSync(path.join(repo, "keep.txt"), "same\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    const start = git(repo, "rev-parse", "HEAD").trim();
    projectId = (await client.call("projects.create", { name: "App" })).id;
    repoId = (await client.call("repos.add", { projectId, hostId: "local", path: repo, name: null })).id;
    const s = await client.call("sessions.create", { repoId, agent: "gemini" });
    sessionId = s.id;
    expect(s.baseRevision).toBe(start);

    fs.writeFileSync(path.join(repo, "a.txt"), "new\n");
    git(repo, "commit", "-q", "-am", "agent's commit");
    fs.writeFileSync(path.join(repo, "added.txt"), "fresh\n");
    const ch = await client.call("compare.changes", { sessionId });
    expect(ch).toMatchObject({ base: start, error: null, files: [{ path: "a.txt", status: "M" }, { path: "added.txt", status: "?" }] });
    expect(ch.baseLabel).toMatch(/since the session started/);
  });

  it("opens one file at the start against the real file now", async () => {
    await client.call("compare.session", { sessionId, file: "a.txt" });
    const d = await nextDiff(1);
    expect(d.leftHas).toBe("old\n");
    expect(d.right).toBe(path.join(repo, "a.txt")); // this computer: in place
    expect(d.rightHas).toBe("new\n");
    expect(d.leftLabel).toMatch(/^app\/a\.txt \(at [0-9a-f]{7}\)$/);
    expect(d.rightLabel).toBe("app/a.txt (now)");
  });

  it("opens all the changes as two folders holding just the changed files", async () => {
    await client.call("compare.session", { sessionId, file: null });
    const d = await nextDiff(2);
    expect(d.leftHas).toEqual({ "a.txt": "old\n" });
    expect(d.rightHas).toEqual({ "a.txt": "new\n", "added.txt": "fresh\n" });
  });

  it("opens two instances of a repository, whole or one file", async () => {
    const other = path.join(tmp, "app-copy");
    git(tmp, "clone", "-q", repo, other);
    fs.writeFileSync(path.join(other, "keep.txt"), "changed here\n");
    const otherId = (await client.call("repos.add", { projectId, hostId: "local", path: other, name: null })).id;
    await client.call("compare.instances", { leftRepoId: repoId, rightRepoId: otherId, file: "keep.txt" });
    const one = await nextDiff(3);
    expect([one.left, one.leftHas, one.right, one.rightHas]).toEqual([path.join(repo, "keep.txt"), "same\n", path.join(other, "keep.txt"), "changed here\n"]);
    await client.call("compare.instances", { leftRepoId: repoId, rightRepoId: otherId, file: null });
    expect((await nextDiff(4)).right).toBe(other);
    await expect(client.call("compare.instances", { leftRepoId: repoId, rightRepoId: repoId, file: null })).rejects.toThrow(/two different/);
  });

  it("won't open folders in a tool that compares files only", async () => {
    await client.call("settings.update", { diffTool: ["code", "--diff", "{left}", "{right}"] });
    await expect(client.call("compare.session", { sessionId, file: null })).rejects.toThrow(/compares files only/);
  });
});
