// Sessions in the agents' own apps, end to end: projAI's plugin installed for a (fake) Claude, sessions opened in the
// terminal and in Claude's app, followed through their hooks, continued, adopted when started elsewhere, given their
// projAI context, and served the projAI tools through the plugin's MCP server.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";
import { LOCAL_HOST_ID } from "../src/store.ts";
import { claudeRuns, fakeClaude, nextSession, until, useFakeClaude } from "./fixtures/nativeSessions.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-native-"));
let restore: () => void = () => {};
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let snap: Snapshot | null = null;
const sessions = () => snap?.sessions ?? [];
const session = (id: string) => sessions().find((s) => s.id === id);

const app = path.join(tmp, "app");
const docs = path.join(tmp, "docs");
fs.mkdirSync(path.join(app, "src"), { recursive: true });
fs.mkdirSync(docs);
fs.writeFileSync(path.join(docs, "guide.md"), "# Guide\nRead me.\n");

beforeAll(async () => {
  restore = useFakeClaude(tmp);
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
  restore();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("sessions in Claude's own apps", () => {
  let projectId = "";
  let appId = "";
  let docsId = "";

  it("installs projAI's plugin for Claude on this computer", async () => {
    const status = await client.call("integration.install", { hostId: LOCAL_HOST_ID });
    expect(status).toMatchObject({ state: "installed", error: null });
    const { hosts } = await client.call("integration.status", {});
    expect(hosts.find((h) => h.hostId === LOCAL_HOST_ID)?.status.state).toBe("installed");

    projectId = (await client.call("projects.create", { name: "Shop" })).id;
    appId = (await client.call("repos.add", { projectId, hostId: LOCAL_HOST_ID, path: app, name: "app", kind: "folder" })).id;
    docsId = (await client.call("repos.add", { projectId, hostId: LOCAL_HOST_ID, path: docs, name: "docs", kind: "folder" })).id;
  });

  it("opens Claude in the terminal, follows its turn through the hooks, and continues the same conversation", async () => {
    const s = await client.call("sessions.create", { repoId: appId, agent: "claude", locations: [docsId] });
    expect(s.status).toBe("stopped");
    nextSession([
      { hook: "SessionStart" },
      { hook: "UserPromptSubmit", prompt: "Fix the login bug" },
      { wait: 700 },
      { hook: "Stop" },
      { wait: 700 },
      { hook: "SessionEnd", reason: "exit" },
    ]);
    const { command } = await client.call("sessions.open", { sessionId: s.id, in: "terminal" });
    expect(command).toContain("fake-terminal.mjs");
    await until("running", () => session(s.id)?.status === "running");
    expect(session(s.id)?.title).toBe("Fix the login bug");
    await until("idle", () => session(s.id)?.status === "idle");
    await until("stopped", () => session(s.id)?.status === "stopped");

    const agentId = session(s.id)!.agentSessionId!;
    const run = claudeRuns(tmp).at(-1)!;
    expect(run.argv).toEqual(["--session-id", agentId, "--add-dir", docs]);
    expect(run.cwd).toBe(app);
    // Claude was told about the other location at the start.
    expect(run.context).toContain(docs);
    expect(run.context).toContain('"Shop"');

    const { events } = await client.call("sessions.transcript", { sessionId: s.id });
    expect(events.map((e) => e.event.kind)).toEqual(["user", "turn_end"]);
    expect(Date.parse(events[1]!.ts) - Date.parse(events[0]!.ts)).toBeGreaterThanOrEqual(500);

    nextSession(null);
    await client.call("sessions.open", { sessionId: s.id, in: "terminal" });
    await until("the second run", () => claudeRuns(tmp).length === 2 && session(s.id)?.status === "stopped");
    expect(claudeRuns(tmp).at(-1)!.argv.slice(0, 2)).toEqual(["--resume", agentId]);
    await until("its turn", async () => (await client.call("sessions.transcript", { sessionId: s.id })).events.length === 4);
    expect(sessions().filter((x) => x.projectId === projectId)).toHaveLength(1);
  });

  it("opens Claude's app in the folder and takes the session it reports as this one", async () => {
    const s = await client.call("sessions.create", { repoId: appId, agent: "claude" });
    const runs = claudeRuns(tmp).length;
    const { command } = await client.call("sessions.open", { sessionId: s.id, prompt: "Hello there" });
    expect(command).toContain(encodeURIComponent(app));
    expect(command).toContain("q=Hello%20there");
    await until("Claude's report", () => session(s.id)?.agentSessionId !== null && session(s.id)?.status === "stopped");
    expect(session(s.id)!.agentSessionId).toBe(claudeRuns(tmp)[runs]!.sessionId);
    expect(sessions().filter((x) => x.projectId === projectId)).toHaveLength(2);
    // Opening it again continues that conversation in the app, by the app's own id for it.
    const agentId = session(s.id)!.agentSessionId!;
    const again = await client.call("sessions.open", { sessionId: s.id });
    expect(again).toMatchObject({ note: null, command: expect.stringMatching(/claude:\/\/code\/continue\?session=local_[0-9a-f-]+/) });
    await until("the app's run", () => claudeRuns(tmp).length === runs + 2 && session(s.id)?.status === "stopped");
    expect(claudeRuns(tmp).at(-1)!.sessionId).toBe(agentId);
    expect(session(s.id)!.agentSessionId).toBe(agentId);
  });

  it("continues in the terminal a conversation Claude's app doesn't have", async () => {
    // The first session was opened in the terminal, so the app never had it.
    const s = sessions().find((x) => x.locations.includes(docsId))!;
    const runs = claudeRuns(tmp).length;
    const r = await client.call("sessions.open", { sessionId: s.id });
    expect(r.note).toMatch(/continues in your terminal/);
    expect(r.command).toContain("fake-terminal.mjs");
    await until("the terminal run", () => claudeRuns(tmp).length === runs + 1 && session(s.id)?.status === "stopped");
    expect(claudeRuns(tmp).at(-1)!.argv.slice(0, 2)).toEqual(["--resume", s.agentSessionId]);
  });

  it("starts over, in the same projAI session, when the conversation was deleted in Claude", async () => {
    const s = await client.call("sessions.create", { repoId: appId, agent: "claude" });
    await client.call("sessions.open", { sessionId: s.id, in: "terminal" });
    await until("the first run", () => session(s.id)?.status === "stopped");
    const gone = session(s.id)!.agentSessionId!;
    // Deleted in Claude: its history file is gone.
    const projects = path.join(tmp, "claude-config", "projects");
    for (const d of fs.readdirSync(projects)) fs.rmSync(path.join(projects, d, `${gone}.jsonl`), { force: true });
    const r = await client.call("sessions.open", { sessionId: s.id, in: "terminal" });
    expect(r.note).toMatch(/no longer exists/);
    await until("the new run", () => session(s.id)?.status === "stopped" && session(s.id)?.agentSessionId !== gone);
    expect(claudeRuns(tmp).at(-1)!.argv.slice(0, 2)).toEqual(["--session-id", session(s.id)!.agentSessionId]);
  });

  it("adds Claude sessions you start yourself in a project's folder, and ignores other folders", async () => {
    const before = sessions().length;
    const run = (cwd: string) => promisify(execFile)(process.execPath, [fakeClaude], { cwd, env: process.env });
    await run(path.join(app, "src"));
    await until("the new session", () => sessions().length === before + 1);
    const added = sessions().find((x) => !x.renamed && x.title === "Fix the login bug" && x.agentCwd === path.join(app, "src"))!;
    expect(added).toMatchObject({ projectId, repoId: appId, agent: "claude" });
    await run(tmp);
    await new Promise((r) => setTimeout(r, 2500));
    expect(sessions().length).toBe(before + 1);
  });

  it("shows a session waiting for your permission", async () => {
    const s = await client.call("sessions.create", { repoId: appId, agent: "claude" });
    nextSession([
      { hook: "SessionStart" },
      { hook: "UserPromptSubmit", prompt: "Delete the build folder" },
      { hook: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" },
      { wait: 1500 },
      { hook: "PostToolUse" },
      { wait: 700 },
      { hook: "Stop" },
      { hook: "SessionEnd", reason: "exit" },
    ]);
    await client.call("sessions.open", { sessionId: s.id, in: "terminal" });
    await until("awaiting approval", () => session(s.id)?.status === "awaiting-approval");
    await until("working again", () => session(s.id)?.status === "running");
    await until("closed", () => session(s.id)?.status === "stopped");
    nextSession(null);
  });

  it("serves the projAI tools to Claude sessions in project folders", async () => {
    // The session with the docs location is the one open in the app folder (the others there are closed).
    const s = sessions().find((x) => x.locations.includes(docsId))!;
    nextSession([{ hook: "SessionStart" }, { wait: 8000 }, { hook: "SessionEnd", reason: "exit" }]);
    await client.call("sessions.open", { sessionId: s.id, in: "terminal" });
    await until("open", () => session(s.id)?.status === "idle");
    nextSession(null);
    const bundle = path.join(process.env.PROJAI_HOSTD_HOME!, "claude-plugin", "hostd.cjs");
    const mcp = (cwd: string) => spawn(process.execPath, [bundle, "mcp"], { cwd, env: { ...process.env, CLAUDE_PROJECT_DIR: cwd } });
    const ask = async (cwd: string, calls: { method: string; params?: Record<string, unknown> }[]) => {
      const child = mcp(cwd);
      const replies: Record<string, unknown>[] = [];
      let buf = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (d: string) => {
        buf += d;
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          replies.push(JSON.parse(buf.slice(0, nl)));
          buf = buf.slice(nl + 1);
        }
      });
      calls.forEach((c, i) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: i + 1, method: c.method, params: c.params ?? {} })}\n`));
      await until("the MCP answers", () => replies.length === calls.length);
      child.kill();
      return replies.sort((a, b) => Number(a.id) - Number(b.id)).map((r) => r.result as Record<string, unknown>);
    };
    void s;
    const [, list, read] = await ask(app, [
      { method: "initialize" },
      { method: "tools/list" },
      { method: "tools/call", params: { name: "read_file", arguments: { location: "docs", path: "guide.md" } } },
    ]);
    expect((list!.tools as { name: string }[]).map((t) => t.name)).toContain("read_work_item");
    expect(read).toMatchObject({ isError: false });
    expect(JSON.stringify(read)).toContain("Read me.");
    const [, outside] = await ask(tmp, [{ method: "initialize" }, { method: "tools/list" }]);
    expect(outside!.tools).toEqual([]);
  });
});
