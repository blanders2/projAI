import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { reduceTranscript, RpcPeer, type HubMethods, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";
import { runTurn, until, useFakeClaude } from "./fixtures/nativeSessions.ts";

/**
 * Sessions end to end, the parts projAI owns: naming, pinning and completing them, sessions in folders, Claude Code
 * conversations from the terminal added to projAI (and their history read from Claude's own files), and agents that
 * aren't installed. The agent itself is a fake `claude` reporting through projAI's plugin.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-sessions-"));
let restore: () => void = () => {};
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let snap: Snapshot | null = null;
let repoId = "";
const TERMINAL_SESSION = "7e7e7e7e-0000-4000-8000-000000000000";
const session = (id: string) => snap?.sessions.find((s) => s.id === id);
const sessions = () => snap?.sessions ?? [];

beforeAll(async () => {
  restore = useFakeClaude(tmp);
  // hostd reads this when it starts: an agent that isn't installed.
  process.env.PROJAI_AGENT_OPENCODE = "/definitely/not/here/opencode";
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "README.md"), "# readme\n");
  // A conversation "you had in the terminal": Claude Code's session file, where the Agent SDK looks for it.
  process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude-config");
  const real = fs.realpathSync(repo);
  const projectDir = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", real.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(projectDir, { recursive: true });
  const base = { isSidechain: false, sessionId: TERMINAL_SESSION, cwd: real, userType: "external", entrypoint: "cli", version: "2.1.332", gitBranch: "main" };
  const lines = [
    { ...base, parentUuid: null, type: "user", uuid: "00000000-0000-4000-8000-000000000001", timestamp: "2026-11-24T10:00:00.000Z", message: { role: "user", content: "Explain the readme" } },
    { ...base, parentUuid: "00000000-0000-4000-8000-000000000001", type: "assistant", uuid: "00000000-0000-4000-8000-000000000002", timestamp: "2026-11-24T10:00:05.000Z",
      message: { id: "msg_1", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: "It is a heading." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } },
  ];
  fs.writeFileSync(path.join(projectDir, `${TERMINAL_SESSION}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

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
  await client.call("integration.install", { hostId: "local" });
  const project = await client.call("projects.create", { name: "P" });
  repoId = (await client.call("repos.add", { projectId: project.id, hostId: "local", path: repo, name: null })).id;
});

afterAll(async () => {
  ws?.close();
  await hub?.close();
  restore();
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.PROJAI_AGENT_OPENCODE;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("sessions", () => {
  it("renames, pins and completes sessions; a message reopens a completed one", async () => {
    const a = await client.call("sessions.create", { repoId, agent: "claude" });
    const b = await client.call("sessions.create", { repoId, agent: "claude" });
    expect(a).toMatchObject({ renamed: false, pinnedAt: null, completedAt: null, status: "stopped", agentSessionId: null });

    // A name you give sticks: the first message no longer titles the session.
    await client.call("sessions.rename", { sessionId: a.id, title: "  Fix the login bug  " });
    await runTurn(client, a.id, "hello there", sessions);
    expect(session(a.id)).toMatchObject({ title: "Fix the login bug", renamed: true });
    await expect(client.call("sessions.rename", { sessionId: a.id, title: "   " })).rejects.toThrow();
    // Without a name, the first message is the title.
    await runTurn(client, b.id, "Tidy the readme\nand more", sessions);
    expect(session(b.id)?.title).toBe("Tidy the readme");

    await client.call("sessions.setPinned", { sessionId: b.id, pinned: true });
    await client.call("sessions.setPinned", { sessionId: a.id, pinned: true });
    await until("pinned", () => !!(session(a.id)?.pinnedAt && session(b.id)?.pinnedAt));
    expect(session(b.id)!.pinnedAt! < session(a.id)!.pinnedAt!).toBe(true);

    // Completing unpins.
    await client.call("sessions.setCompleted", { sessionId: a.id, completed: true });
    await until("completed", () => !!session(a.id)?.completedAt);
    expect(session(a.id)).toMatchObject({ pinnedAt: null });
    await expect(client.call("sessions.setPinned", { sessionId: a.id, pinned: true })).rejects.toThrow(/Reopen/);

    // Writing to it picks it back up.
    await runTurn(client, a.id, "one more thing", sessions);
    expect(session(a.id)?.completedAt).toBeNull();
    for (const id of [a.id, b.id]) await client.call("sessions.remove", { sessionId: id });
  }, 120_000);

  it("adds folders (not git checkouts) and runs sessions in them", async () => {
    const dir = path.join(tmp, "notes folder");
    fs.mkdirSync(path.join(dir, "drafts"), { recursive: true });
    fs.writeFileSync(path.join(dir, "drafts", "plan.md"), "the plan\n");
    const projectId = snap!.projects[0]!.id;
    await expect(client.call("repos.add", { projectId, hostId: "local", path: path.join(tmp, "repo"), name: null, kind: "folder" })).rejects.toThrow(
      /is in a Git repository/,
    );
    await expect(client.call("repos.add", { projectId, hostId: "local", path: path.join(tmp, "nope"), name: null, kind: "folder" })).rejects.toThrow(
      /Not a usable folder/,
    );
    const folder = await client.call("repos.add", { projectId, hostId: "local", path: dir, name: null, kind: "folder" });
    expect(folder).toMatchObject({ kind: "folder", name: "notes folder", remoteUrl: null });
    expect((await client.call("repos.searchFiles", { repoId: folder.id, query: "plan" })).files).toContain("drafts/plan.md");

    const s = await client.call("sessions.create", { repoId: folder.id, agent: "claude" });
    await runTurn(client, s.id, "describe the plan", sessions);
    expect((await client.call("sessions.transcript", { sessionId: s.id })).events[0]!.event).toEqual({ kind: "user", text: "describe the plan" });

    // No git status is polled for folders.
    await client.call("repos.refresh", { repoId: folder.id, fetch: true });
    expect(snap!.repoStatuses.find((x) => x.repoId === folder.id)).toBeUndefined();
    await client.call("sessions.remove", { sessionId: s.id });
    await client.call("repos.remove", { repoId: folder.id });
  });

  it("lists Claude Code conversations for the repo, adds one, and reads its history from Claude's files", async () => {
    const { sessions: found } = await client.call("sessions.claudeHistory", { repoId });
    // Among the conversations this test's sessions had there (each kept by Claude), the one from the terminal.
    expect(found).toContainEqual(expect.objectContaining({ claudeSessionId: TERMINAL_SESSION, title: "Explain the readme", gitBranch: "main", sessionId: null }));
    const s = await client.call("sessions.importClaude", { repoId, claudeSessionId: TERMINAL_SESSION });
    expect(s).toMatchObject({ agent: "claude", status: "stopped", agentSessionId: TERMINAL_SESSION, title: "Explain the readme" });
    const items = reduceTranscript((await client.call("sessions.history", { sessionId: s.id })).events).items;
    expect(items.map((i) => i.type)).toEqual(["user", "agent", "turn_end"]);
    expect(items[1]).toMatchObject({ text: "It is a heading." });

    // Already in projAI: listed as such, and adding it again returns the same session.
    expect((await client.call("sessions.claudeHistory", { repoId })).sessions.find((x) => x.claudeSessionId === TERMINAL_SESSION)!.sessionId).toBe(s.id);
    expect((await client.call("sessions.importClaude", { repoId, claudeSessionId: TERMINAL_SESSION })).id).toBe(s.id);
    await client.call("sessions.remove", { sessionId: s.id });
  });

  it("says clearly when an agent isn't installed, and removes sessions", async () => {
    const s = await client.call("sessions.create", { repoId, agent: "opencode" });
    await expect(client.call("sessions.open", { sessionId: s.id })).rejects.toThrow(/opencode isn't installed/);
    await client.call("sessions.remove", { sessionId: s.id });
    await until("sessions gone", () => snap?.sessions.length === 0);
  });
});
