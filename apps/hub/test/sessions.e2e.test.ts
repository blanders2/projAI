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
