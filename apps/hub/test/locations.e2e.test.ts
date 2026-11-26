import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type Snapshot, type StoredEvent, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/**
 * A session in two folders on this computer, end to end: a real hub and hostd, and the scripted ACP agent, which
 * reports the additional directories it got and the locations note projAI sent with the first message.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-locs-e2e-"));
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

/** The agent's reply to the last message, once its turn ended. */
async function reply(sessionId: string, turns: number): Promise<string> {
  let events: StoredEvent[] = [];
  const end = Date.now() + 15_000;
  for (;;) {
    events = (await client.call("sessions.transcript", { sessionId })).events;
    if (events.filter((e) => e.event.kind === "turn_end").length >= turns) break;
    if (Date.now() > end) throw new Error("timed out waiting for the turn");
    await new Promise((r) => setTimeout(r, 30));
  }
  const texts = events
    .map((e) => e.event)
    .filter((e) => e.kind === "update" && e.update.sessionUpdate === "agent_message_chunk")
    .map((e) => ((e as { update: { content: { text: string } } }).update.content.text));
  return texts.at(-1) ?? "";
}

describe("a session in several folders on this computer", () => {
  it("gives the agent the extra folder and tells it about it with the first message only", async () => {
    const web = path.join(tmp, "web");
    const docs = path.join(tmp, "docs");
    fs.mkdirSync(web);
    fs.mkdirSync(docs);
    const project = await client.call("projects.create", { name: "Shop" });
    const main = await client.call("repos.add", { projectId: project.id, hostId: "local", path: web, name: null, kind: "folder" });
    const extra = await client.call("repos.add", { projectId: project.id, hostId: "local", path: docs, name: null, kind: "folder" });
    const s = await client.call("sessions.create", { repoId: main.id, agent: "gemini", locations: [extra.id] });
    expect(s.locations).toEqual([extra.id]);
    await until("the agent to start", () => snap?.sessions.find((x) => x.id === s.id)?.status === "idle");

    await client.call("sessions.prompt", { sessionId: s.id, text: "where" });
    const first = await reply(s.id, 1);
    expect(first).toContain(`dirs: ${docs} |`);
    expect(first).toContain(`- docs: ${docs}, an additional working directory on the same computer`);
    await until("idle", () => snap?.sessions.find((x) => x.id === s.id)?.status === "idle");
    await client.call("sessions.prompt", { sessionId: s.id, text: "where" });
    expect(await reply(s.id, 2)).toBe(`dirs: ${docs} | note: none`);

    // Removing it: the agent restarts without it at the next message.
    await until("idle", () => snap?.sessions.find((x) => x.id === s.id)?.status === "idle");
    const after = await client.call("sessions.setLocations", { sessionId: s.id, repoIds: [] });
    expect(after).toMatchObject({ locations: [], status: "stopped" });
    await client.call("sessions.prompt", { sessionId: s.id, text: "where" });
    expect(await reply(s.id, 3)).toBe("dirs: none | note: none");
  });
});
