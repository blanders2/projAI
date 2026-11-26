import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/**
 * Settings → Skills end to end: a skill directory is listed, and an ACP agent (the scripted one) is told about its
 * skills with paths to the copies projAI installed on its computer.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-skills-e2e-"));
const fakeAgent = fileURLToPath(new URL("./fixtures/fake-agent.mjs", import.meta.url));
const oldHome = process.env.HOME;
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
  // hostd installs skills under ~/.projai: keep that inside the test folder.
  process.env.HOME = path.join(tmp, "home");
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
  process.env.HOME = oldHome;
  delete process.env.PROJAI_AGENT_GEMINI;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("skill directories", () => {
  it("lists a directory's skills and gives them to every agent", async () => {
    const lib = path.join(tmp, "skills", "changelog");
    fs.mkdirSync(lib, { recursive: true });
    fs.writeFileSync(path.join(lib, "SKILL.md"), "---\nname: changelog\ndescription: Keep CHANGELOG.md in step with each change\n---\nSteps…\n");
    await client.call("settings.update", { skillDirs: [{ hostId: "local", path: path.join(tmp, "skills") }, { hostId: "local", path: path.join(tmp, "nope") }] });
    const { dirs } = await client.call("skills.list", {});
    expect(dirs[0]).toMatchObject({ skills: [{ name: "changelog", description: "Keep CHANGELOG.md in step with each change", rel: "changelog" }], error: null });
    expect(dirs[1]!.error).toMatch(/isn't a folder/);

    const folder = path.join(tmp, "work");
    fs.mkdirSync(folder);
    const project = await client.call("projects.create", { name: "Docs" });
    const repo = await client.call("repos.add", { projectId: project.id, hostId: "local", path: folder, name: null, kind: "folder" });
    const s = await client.call("sessions.create", { repoId: repo.id, agent: "gemini" });
    await until("the agent", () => snap?.sessions.find((x) => x.id === s.id)?.status === "idle");
    await client.call("sessions.prompt", { sessionId: s.id, text: "where" });
    let reply = "";
    const end = Date.now() + 15_000;
    while (!reply && Date.now() < end) {
      const { events: ev } = await client.call("sessions.transcript", { sessionId: s.id });
      const chunk = ev.map((e) => e.event).find((e) => e.kind === "update" && e.update.sessionUpdate === "agent_message_chunk");
      if (chunk && chunk.kind === "update") reply = (chunk.update.content as { text: string }).text;
      else await new Promise((r) => setTimeout(r, 30));
    }
    const installed = path.join(tmp, "home", ".projai", "skills");
    const [hash] = fs.readdirSync(installed);
    expect(reply).toContain(`- changelog: Keep CHANGELOG.md in step with each change (${path.join(installed, hash!, "skills", "changelog", "SKILL.md")})`);
    // The unreadable directory is mentioned in the transcript, not hidden.
    const { events: ev } = await client.call("sessions.transcript", { sessionId: s.id });
    expect(ev.some((e) => e.event.kind === "notice" && /couldn't be read/.test(e.event.message))).toBe(true);
  });
});
