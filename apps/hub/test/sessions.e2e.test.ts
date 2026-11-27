import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  reduceTranscript,
  RpcPeer,
  type HubMethods,
  type Session,
  type Snapshot,
  type StoredEvent,
  type WireMessage,
} from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/**
 * Agent sessions end to end: UI client -> hub -> hostd -> a real ACP agent
 * (the SDK-based fake in fixtures/), started as if it were "gemini".
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-sessions-"));
const fakeAgent = fileURLToPath(new URL("./fixtures/fake-agent.mjs", import.meta.url));

let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let snap: Snapshot | null = null;
const pushed = new Map<string, Map<number, StoredEvent>>();
let repoId = "";
const TERMINAL_SESSION = "7e7e7e7e-0000-4000-8000-000000000000";
// A 1x1 PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const session = (id: string) => snap?.sessions.find((s) => s.id === id);
async function until<T>(what: string, fn: () => T | undefined | null | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const waitStatus = (id: string, status: Session["status"]) => until(`status ${status}`, () => session(id)?.status === status);
/** Waits for the n-th turn_end pushed for a session (1-based), then for the session to settle. */
async function waitTurns(id: string, n: number) {
  await until(`turn ${n}`, () => [...(pushed.get(id)?.values() ?? [])].filter((e) => e.event.kind === "turn_end").length >= n);
  await until("settled", () => ["idle", "stopped", "error"].includes(session(id)?.status ?? ""));
}
const transcript = async (id: string) => reduceTranscript((await client.call("sessions.transcript", { sessionId: id })).events);

beforeAll(async () => {
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  process.env.PROJAI_AGENT_GEMINI = JSON.stringify([process.execPath, fakeAgent]);
  process.env.FAKE_AGENT_STATE = path.join(tmp, "fake-agent-state.json");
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
      if (method === "sessionEvents") {
        const p = params as { sessionId: string; events: StoredEvent[] };
        const box = pushed.get(p.sessionId) ?? new Map();
        for (const e of p.events) box.set(e.seq, e);
        pushed.set(p.sessionId, box);
      }
    },
  });
  ws.on("message", (d) => void client.receive(JSON.parse(String(d)) as WireMessage));
  await new Promise((r, j) => {
    ws.once("open", r);
    ws.once("error", j);
  });
  const project = await client.call("projects.create", { name: "P" });
  repoId = (await client.call("repos.add", { projectId: project.id, hostId: "local", path: repo, name: null })).id;
});

afterAll(async () => {
  ws?.close();
  await hub?.close();
  delete process.env.PROJAI_AGENT_GEMINI;
  delete process.env.CLAUDE_CONFIG_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("agent sessions", () => {
  let id = "";

  it("detects the agent and starts a session", async () => {
    const { agents } = await client.call("agents.detect", { hostId: "local" });
    expect(agents.find((a) => a.kind === "gemini")).toMatchObject({ available: true, command: [process.execPath, fakeAgent] });

    const s = await client.call("sessions.create", { repoId, agent: "gemini" });
    id = s.id;
    expect(s).toMatchObject({ status: "idle", agentInfo: "fake-agent 1.0.0", canResume: true, error: null });
    expect(s.acpSessionId).toMatch(/^fake-/);
    // Commands announced while the session was still starting are kept.
    expect((await transcript(id)).meta.commands).toEqual([{ name: "review", description: "Review changes" }]);
  });

  it("streams a reply, merges chunks into one stored event, and pushes it live", async () => {
    await client.call("sessions.prompt", { sessionId: id, text: "hi" });
    await waitTurns(id, 1);
    expect(session(id)?.status).toBe("idle");

    const { items } = await transcript(id);
    expect(items.map((i) => i.type)).toEqual(["user", "thought", "agent", "turn_end"]);
    expect(items[2]).toMatchObject({ text: "Hello world" });
    const { events } = await client.call("sessions.transcript", { sessionId: id });
    expect(events.filter((e) => e.event.kind === "update")).toHaveLength(3); // commands + thought + 4 chunks merged into 1
    expect(session(id)?.title).toBe("hi");
  });

  it("keeps the agent's suggested next message on the session (not the transcript) until you send, unless turned off", async () => {
    expect(snap?.settings.promptSuggestions).toBe(true);
    await client.call("sessions.prompt", { sessionId: id, text: "suggest" });
    await until("suggestion", () => session(id)?.suggestion === "Run the tests");
    const { events } = await client.call("sessions.transcript", { sessionId: id });
    expect(events.some((e) => e.event.kind === "update" && e.event.update.sessionUpdate === "prompt_suggestion")).toBe(false);
    // Sending anything replaces it.
    await client.call("sessions.prompt", { sessionId: id, text: "hi" });
    await until("suggestion cleared", () => session(id)?.suggestion === null);
    await waitTurns(id, 3);

    // Turned off in Settings: suggestions are ignored.
    await client.call("settings.update", { promptSuggestions: false });
    await client.call("sessions.prompt", { sessionId: id, text: "suggest" });
    await waitTurns(id, 4);
    await new Promise((r) => setTimeout(r, 300));
    expect(session(id)?.suggestion).toBeNull();
    await client.call("settings.update", { promptSuggestions: true });
  });

  it("asks for permission, then applies the tool call", async () => {
    await client.call("sessions.prompt", { sessionId: id, text: "use tool" });
    await waitStatus(id, "awaiting-approval");
    const pending = (await transcript(id)).items.find((i) => i.type === "permission");
    expect(pending).toMatchObject({ title: "Edit README.md", chosen: undefined });
    if (pending?.type !== "permission") throw new Error("no permission item");

    await client.call("sessions.respondPermission", { sessionId: id, requestId: pending.requestId, optionId: "allow" });
    await waitTurns(id, 2);
    expect(session(id)?.status).toBe("idle");
    const { items } = await transcript(id);
    expect(items.find((i) => i.type === "permission")).toMatchObject({ chosen: "allow" });
    expect(items.find((i) => i.type === "tool")).toMatchObject({
      status: "completed",
      content: [{ type: "diff", path: "README.md", oldText: "old", newText: "new" }],
    });
    expect(items.find((i) => i.type === "plan")).toMatchObject({ entries: [{ status: "completed" }] });
    expect(items.at(-2)).toMatchObject({ type: "agent", text: "Edited." });
  });

  it("queues a message sent mid-turn; stopping the turn pauses the queue; send now resumes it", async () => {
    await client.call("sessions.prompt", { sessionId: id, text: "wait" });
    await waitStatus(id, "running");
    expect(await client.call("sessions.prompt", { sessionId: id, text: "hi" })).toEqual({ queued: true });
    await until("queued", () => session(id)?.queue.length === 1);
    await client.call("sessions.cancel", { sessionId: id });
    await waitTurns(id, 3);
    expect(session(id)?.status).toBe("idle");
    expect((await transcript(id)).items.at(-1)).toMatchObject({ type: "turn_end", stopReason: "cancelled" });
    await until("paused", () => session(id)?.queuePaused);
    expect(session(id)!.queue.map((q) => q.text)).toEqual(["hi"]);

    await client.call("sessions.dequeue", { sessionId: id, id: session(id)!.queue[0]!.id, send: true });
    await waitTurns(id, 4);
    await until("queue drained", () => session(id)?.queue.length === 0 && !session(id)?.queuePaused && session(id)?.status === "idle");
    expect((await transcript(id)).items.filter((i) => i.type === "user").at(-1)).toMatchObject({ text: "hi" });
  });

  it("sends queued messages by itself when a turn ends normally", async () => {
    await client.call("sessions.prompt", { sessionId: id, text: "use tool" });
    await waitStatus(id, "awaiting-approval");
    await client.call("sessions.prompt", { sessionId: id, text: "first" });
    await client.call("sessions.prompt", { sessionId: id, text: "second" });
    await until("two queued", () => session(id)?.queue.length === 2);
    const pending = (await transcript(id)).items.filter((i) => i.type === "permission").at(-1);
    if (pending?.type !== "permission") throw new Error("no permission");
    await client.call("sessions.respondPermission", { sessionId: id, requestId: pending.requestId, optionId: "allow" });
    await waitTurns(id, 7); // the tool turn, then "first", then "second"
    await until("queue drained", () => session(id)?.queue.length === 0 && !session(id)?.queuePaused);
    expect((await transcript(id)).items.filter((i) => i.type === "user").slice(-3).map((i) => i.type === "user" && i.text)).toEqual(["use tool", "first", "second"]);
    // The fake agent reports context use and a running cost with each reply.
    expect(session(id)!.usage).toMatchObject({ contextUsed: expect.any(Number), contextSize: 200000, cost: { amount: expect.any(Number), currency: "USD" } });
  });

  it("stops, then resumes on the next message without duplicating history", async () => {
    await client.call("sessions.stop", { sessionId: id });
    await waitStatus(id, "stopped");
    const before = (await transcript(id)).items.length;

    await client.call("sessions.prompt", { sessionId: id, text: "again" });
    await waitTurns(id, 4);
    expect(session(id)?.status).toBe("idle");
    const { items } = await transcript(id);
    const added = items.slice(before).map((i) => i.type);
    expect(added).toEqual(["notice", "user", "thought", "agent", "turn_end"]);
  });

  it("records an agent crash and marks the session stopped", async () => {
    await client.call("sessions.prompt", { sessionId: id, text: "crash" });
    await waitStatus(id, "stopped");
    const last = (await transcript(id)).items.at(-1);
    expect(last).toMatchObject({ type: "error" });
    expect(last?.type === "error" && last.message).toMatch(/exited \(code 3\)/);
  });

  it("offers the agent's models and modes, switches them, follows the agent, and remembers them on resume", async () => {
    await until("controls", () => session(id)?.controls);
    expect(session(id)!.controls).toEqual({
      models: [
        { id: "small", name: "Small", description: null },
        { id: "large", name: "Large", description: "Slower, smarter" },
      ],
      model: "small",
      modes: [
        { id: "ask", name: "Ask", description: null },
        { id: "code", name: "Code", description: "Edits freely" },
      ],
      mode: "ask",
      efforts: [
        { id: "light", name: "Light", description: null },
        { id: "deep", name: "Deep", description: null },
      ],
      effort: "light",
    });
    await client.call("sessions.setModel", { sessionId: id, model: "large" });
    await until("model large", () => session(id)?.controls?.model === "large");

    // The agent changes its own mode: the picker follows.
    await client.call("sessions.prompt", { sessionId: id, text: "switch mode" });
    await until("mode code", () => session(id)?.controls?.mode === "code");
    await until("idle", () => session(id)?.status === "idle");

    // Stop and resume: the agent reloads with its defaults; projAI puts the user's choices back.
    await client.call("sessions.stop", { sessionId: id });
    await waitStatus(id, "stopped");
    await client.call("sessions.setMode", { sessionId: id, mode: "ask" }); // chosen while stopped: remembered
    await until("mode ask", () => session(id)?.controls?.mode === "ask");
    const turnsBefore = [...(pushed.get(id)?.values() ?? [])].filter((e) => e.event.kind === "turn_end").length;
    await client.call("sessions.prompt", { sessionId: id, text: "hi" });
    await waitTurns(id, turnsBefore + 1);
    expect(session(id)!.controls).toMatchObject({ model: "large", mode: "ask" });
  });

  it("offers the agent's thinking level as an effort picker; MCP status is for Claude only", async () => {
    const s = await client.call("sessions.create", { repoId, agent: "gemini" });
    expect(s.controls).toMatchObject({ effort: "light", efforts: [{ id: "light" }, { id: "deep" }] });
    await client.call("sessions.setEffort", { sessionId: s.id, effort: "deep" });
    await until("effort deep", () => session(s.id)?.controls?.effort === "deep");
    await expect(client.call("sessions.mcpStatus", { sessionId: s.id })).rejects.toThrow(/only available for Claude Code/);
    await client.call("sessions.remove", { sessionId: s.id });
  });

  it("renames, pins and completes sessions; a message reopens a completed one", async () => {
    const a = await client.call("sessions.create", { repoId, agent: "gemini" });
    const b = await client.call("sessions.create", { repoId, agent: "gemini" });
    expect(a).toMatchObject({ renamed: false, pinnedAt: null, completedAt: null, projectId: snap!.projects[0]!.id });

    // A name you give sticks: the first message no longer titles the session.
    await client.call("sessions.rename", { sessionId: a.id, title: "  Fix the login bug  " });
    await client.call("sessions.prompt", { sessionId: a.id, text: "hello there" });
    await waitTurns(a.id, 1);
    await until("renamed", () => session(a.id)?.renamed);
    expect(session(a.id)).toMatchObject({ title: "Fix the login bug", renamed: true });
    await expect(client.call("sessions.rename", { sessionId: a.id, title: "   " })).rejects.toThrow();

    await client.call("sessions.setPinned", { sessionId: b.id, pinned: true });
    await client.call("sessions.setPinned", { sessionId: a.id, pinned: true });
    await until("pinned", () => session(a.id)?.pinnedAt && session(b.id)?.pinnedAt);
    expect(session(b.id)!.pinnedAt! < session(a.id)!.pinnedAt!).toBe(true);

    // Completing ends the idle agent and unpins; the session can still be resumed.
    await client.call("sessions.setCompleted", { sessionId: a.id, completed: true });
    await until("completed", () => session(a.id)?.completedAt);
    expect(session(a.id)).toMatchObject({ status: "stopped", pinnedAt: null });
    await expect(client.call("sessions.setPinned", { sessionId: a.id, pinned: true })).rejects.toThrow(/Reopen/);

    // Writing to it picks it back up.
    await client.call("sessions.prompt", { sessionId: a.id, text: "one more thing" });
    await waitTurns(a.id, 2);
    expect(session(a.id)).toMatchObject({ completedAt: null, status: "idle" });

    // Not while the agent is working.
    await client.call("sessions.prompt", { sessionId: b.id, text: "wait" });
    await waitStatus(b.id, "running");
    await expect(client.call("sessions.setCompleted", { sessionId: b.id, completed: true })).rejects.toThrow(/still working/);
    await client.call("sessions.cancel", { sessionId: b.id });
    await waitTurns(b.id, 1);
    for (const id of [a.id, b.id]) await client.call("sessions.remove", { sessionId: id });
  });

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

    // @-mentions list files by walking the folder (there is no git index), and are read relative to it.
    expect((await client.call("repos.searchFiles", { repoId: folder.id, query: "plan" })).files).toContain("drafts/plan.md");
    const s = await client.call("sessions.create", { repoId: folder.id, agent: "gemini" });
    expect(s.status).toBe("idle");
    await client.call("sessions.prompt", { sessionId: s.id, text: "describe @drafts/plan.md" });
    await waitTurns(s.id, 1);
    expect((await transcript(s.id)).items.find((i) => i.type === "agent")).toMatchObject({ text: "text,resource:plan.md:the plan" });

    // No git status is polled for folders.
    await client.call("repos.refresh", { repoId: folder.id, fetch: true });
    expect(snap!.repoStatuses.find((x) => x.repoId === folder.id)).toBeUndefined();
    await client.call("sessions.remove", { sessionId: s.id });
    await client.call("repos.remove", { repoId: folder.id });
  });

  it("keeps subagent steps, task progress and compaction in the transcript", async () => {
    const s = await client.call("sessions.create", { repoId, agent: "gemini" });
    await client.call("sessions.prompt", { sessionId: s.id, text: "subagent" });
    await waitTurns(s.id, 1);
    const items = (await transcript(s.id)).items;
    expect(items.find((i) => i.type === "tool")).toMatchObject({
      steps: [{ type: "text" }, { type: "tool", status: "completed" }, { type: "tool", status: "completed" }],
      task: { status: "completed", summary: "Found 12 test files across 4 packages" },
    });
    expect(items.filter((i) => i.type === "tool")[1]).toMatchObject({ task: { background: true, status: "running" } });
    expect(items.some((i) => i.type === "notice" && i.message.startsWith("Conversation compacted automatically"))).toBe(true);
    await client.call("sessions.remove", { sessionId: s.id });
  });

  it("sends images and @-mentioned files with a message, and serves the images back", async () => {
    const s = await client.call("sessions.create", { repoId, agent: "gemini" });
    expect(s.acceptsImages).toBe(true); // the fake agent advertises promptCapabilities.image
    await expect(client.call("attachments.upload", { name: "x.txt", mimeType: "text/plain", data: "aGk=" })).rejects.toThrow(/PNG, JPEG/);
    const image = await client.call("attachments.upload", { name: "dot.png", mimeType: "image/png", data: PNG });
    expect(image).toMatchObject({ kind: "image", name: "dot.png", mimeType: "image/png" });

    expect((await client.call("repos.searchFiles", { repoId, query: "read" })).files).toEqual(["README.md"]);
    await client.call("sessions.prompt", { sessionId: s.id, text: "describe @README.md and @nothing-here", attachments: [image] });
    await waitTurns(s.id, 1);
    const items = (await transcript(s.id)).items;
    expect(items.find((i) => i.type === "user")).toMatchObject({ attachments: [image] });
    expect(items.find((i) => i.type === "agent")).toMatchObject({ text: "text,image:image/png,resource:README.md:# readme" });

    const res = await fetch(`${hub.url}/api/attachments/${image.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await res.arrayBuffer()).toString("base64")).toBe(PNG);
    expect((await fetch(`${hub.url}/api/attachments/..%2Fhub.db`)).status).toBe(404);

    // Removing the session deletes its images.
    await client.call("sessions.remove", { sessionId: s.id });
    expect((await fetch(`${hub.url}/api/attachments/${image.id}`)).status).toBe(404);
  });

  it("lists Claude Code conversations for the repo and opens one with its history", async () => {
    const { sessions } = await client.call("sessions.claudeHistory", { repoId });
    expect(sessions).toEqual([
      expect.objectContaining({ claudeSessionId: TERMINAL_SESSION, title: "Explain the readme", gitBranch: "main", sessionId: null }),
    ]);
    const s = await client.call("sessions.importClaude", { repoId, claudeSessionId: TERMINAL_SESSION });
    expect(s).toMatchObject({ agent: "claude", status: "stopped", acpSessionId: TERMINAL_SESSION, canResume: true, title: "Explain the readme" });
    const items = (await transcript(s.id)).items;
    expect(items.map((i) => i.type)).toEqual(["user", "agent", "turn_end", "notice"]);
    expect(items[0]).toMatchObject({ text: "Explain the readme", messageId: "00000000-0000-4000-8000-000000000001" });
    expect(items[1]).toMatchObject({ text: "It is a heading." });

    // Already open in projAI: listed as such, and importing again returns the same session.
    expect((await client.call("sessions.claudeHistory", { repoId })).sessions[0]!.sessionId).toBe(s.id);
    expect((await client.call("sessions.importClaude", { repoId, claudeSessionId: TERMINAL_SESSION })).id).toBe(s.id);
    await client.call("sessions.remove", { sessionId: s.id });
  });

  it("reports a missing agent clearly and removes sessions", async () => {
    process.env.PROJAI_AGENT_OPENCODE = "/definitely/not/here/opencode acp";
    const s = await client.call("sessions.create", { repoId, agent: "opencode" });
    expect(s.status).toBe("error");
    expect(s.error).toMatch(/OpenCode is not installed/);
    delete process.env.PROJAI_AGENT_OPENCODE;

    await client.call("sessions.remove", { sessionId: s.id });
    await client.call("sessions.remove", { sessionId: id });
    await until("sessions gone", () => snap?.sessions.length === 0);
  });
});
