// Chats end to end: a session in no project, started without any projects, working in its own folder under the hub's
// data folder, followed through the (fake) Claude's hooks like any session, kept apart from projects and issues,
// completed and reopened, and deleted with its folder.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { completedChats, RpcPeer, type HubMethods, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";
import { LOCAL_HOST_ID } from "../src/store.ts";
import { claudeRuns, fakeClaude, nextSession, oneTurn, until, useFakeClaude } from "./fixtures/nativeSessions.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-chats-"));
const dataDir = path.join(tmp, "data");
let restore: () => void = () => {};
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let snap: Snapshot | null = null;
const sessions = () => snap?.sessions ?? [];
const session = (id: string) => sessions().find((s) => s.id === id);

beforeAll(async () => {
  restore = useFakeClaude(tmp);
  hub = await startHub({ port: 0, dataDir, webDist: null, log: () => {} });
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
  await client.call("integration.install", { hostId: LOCAL_HOST_ID });
});

afterAll(async () => {
  ws?.close();
  await hub?.close();
  restore();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("chats", () => {
  let chatId = "";
  let folder = "";

  it("starts a chat with no projects, without making a project or a location", async () => {
    const s = await client.call("sessions.createChat", { agent: "claude" });
    chatId = s.id;
    folder = s.agentCwd!;
    expect(s).toMatchObject({ projectId: null, repoId: null, agent: "claude", status: "stopped", title: "New Claude Code chat" });
    expect(folder).toBe(path.join(dataDir, "chats", s.id));
    expect(fs.statSync(folder).isDirectory()).toBe(true);
    await until("the snapshot", () => !!session(chatId));
    expect(snap!.projects).toEqual([]);
    expect(snap!.repos).toEqual([]);
    // Each chat has a folder of its own.
    const other = await client.call("sessions.createChat", { agent: "claude" });
    expect(other.agentCwd).not.toBe(folder);
    await client.call("sessions.remove", { sessionId: other.id });
  });

  it("runs in its folder and is followed through the hooks like any session, and continues the same conversation", async () => {
    nextSession(oneTurn("What is a monad?"));
    await client.call("sessions.open", { sessionId: chatId, in: "terminal" });
    // The fake writes down its run when it ends.
    await until("the turn", () => claudeRuns(tmp).length === 1 && session(chatId)?.status === "stopped");
    const run = claudeRuns(tmp).at(-1)!;
    expect(run.cwd).toBe(folder);
    expect(run.context).toBeNull();
    expect(session(chatId)).toMatchObject({ title: "What is a monad?", agentCwd: folder, projectId: null });
    const { events } = await client.call("sessions.transcript", { sessionId: chatId });
    expect(events.map((e) => e.event.kind)).toEqual(["user", "turn_end"]);

    const agentId = session(chatId)!.agentSessionId!;
    nextSession(oneTurn("And a functor?"));
    await client.call("sessions.open", { sessionId: chatId, in: "terminal" });
    await until("the second turn", async () => claudeRuns(tmp).length === 2 && (await client.call("sessions.transcript", { sessionId: chatId })).events.length === 4);
    expect(claudeRuns(tmp).at(-1)!.argv.slice(0, 2)).toEqual(["--resume", agentId]);
    expect(session(chatId)!.agentCwd).toBe(folder);
    nextSession(null);
  });

  it("opens in Claude's app in its folder and takes the session the app reports", async () => {
    const s = await client.call("sessions.createChat", { agent: "claude" });
    const runs = claudeRuns(tmp).length;
    const { command } = await client.call("sessions.open", { sessionId: s.id });
    expect(command).toContain(encodeURIComponent(s.agentCwd!));
    await until("Claude's report", () => claudeRuns(tmp).length === runs + 1 && session(s.id)?.agentSessionId !== null && session(s.id)?.status === "stopped");
    expect(session(s.id)!.agentSessionId).toBe(claudeRuns(tmp)[runs]!.sessionId);
    expect(session(s.id)!.agentCwd).toBe(s.agentCwd);
    await client.call("sessions.remove", { sessionId: s.id });
  });

  it("shows a chat waiting for your permission", async () => {
    nextSession([
      { hook: "SessionStart" },
      { hook: "UserPromptSubmit", prompt: "Write notes.md" },
      { hook: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Write" },
      { wait: 1500 },
      { hook: "Stop" },
      { hook: "SessionEnd", reason: "exit" },
    ]);
    await client.call("sessions.open", { sessionId: chatId, in: "terminal" });
    await until("awaiting approval", () => session(chatId)?.status === "awaiting-approval");
    await until("closed", () => session(chatId)?.status === "stopped");
    nextSession(null);
  });

  it("stays the same chat when a new conversation starts in its folder, even inside a project's folder", async () => {
    // A project whose folder holds the hub's data folder (like a "Home" project of ~).
    const projectId = (await client.call("projects.create", { name: "Home" })).id;
    await client.call("repos.add", { projectId, hostId: LOCAL_HOST_ID, path: tmp, name: "Home", kind: "folder" });
    const before = sessions().length;
    const old = session(chatId)!.agentSessionId;
    // Claude started in the chat's folder by hand (or after /clear): a new conversation of its own.
    await promisify(execFile)(process.execPath, [fakeClaude], { cwd: folder, env: process.env });
    await until("the chat to take it", () => session(chatId)?.agentSessionId !== old && session(chatId)?.status === "stopped");
    expect(sessions().length).toBe(before);
    expect(sessions().filter((s) => s.projectId === projectId)).toEqual([]);
  });

  it("can't have an issue, a comparison or a bug report", async () => {
    const projectId = snap!.projects[0]!.id;
    const issue = await client.call("workItems.create", { projectId, title: "Something", description: null, kind: "task" });
    await expect(client.call("workItems.associate", { item: issue, sessionId: chatId, repoId: null, note: null })).rejects.toThrow(/chat/);
    await expect(client.call("workItems.captureFromSession", { sessionId: chatId, title: "Bug", description: null, kind: "bug" })).rejects.toThrow(/chat/);
    expect(await client.call("compare.changes", { sessionId: chatId })).toMatchObject({ files: [], error: expect.stringMatching(/chat/) });
    await expect(client.call("compare.session", { sessionId: chatId, file: null })).rejects.toThrow(/chat/);
  });

  it("is found and reopened when completed, and deleted with its folder", async () => {
    await client.call("sessions.setCompleted", { sessionId: chatId, completed: true });
    await until("completed", () => !!session(chatId)?.completedAt);
    expect(completedChats(sessions()).map((s) => s.id)).toEqual([chatId]);
    await client.call("sessions.setCompleted", { sessionId: chatId, completed: false });
    await until("reopened", () => session(chatId)?.completedAt === null);
    expect(completedChats(sessions())).toEqual([]);

    fs.writeFileSync(path.join(folder, "notes.md"), "hi");
    await client.call("sessions.remove", { sessionId: chatId });
    await until("removed", () => !session(chatId));
    expect(fs.existsSync(folder)).toBe(false);
  });
});
