import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/**
 * Installing an agent from projAI, end to end: hostd runs the installer (a stand-in, via PROJAI_INSTALL_GEMINI) and
 * then finds the agent in ~/.local/bin although its PATH doesn't include that folder.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-agentinstall-"));
const saved = { HOME: process.env.HOME, PATH: process.env.PATH };
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;

beforeAll(async () => {
  process.env.HOME = path.join(tmp, "home");
  fs.mkdirSync(process.env.HOME, { recursive: true });
  // A bare PATH like ssh gives, plus Node and git for hostd itself.
  process.env.PATH = [path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter);
  process.env.PROJAI_INSTALL_GEMINI = JSON.stringify([process.execPath, fileURLToPath(new URL("./fixtures/fake-installer.mjs", import.meta.url))]);
  hub = await startHub({ port: 0, dataDir: path.join(tmp, "data"), webDist: null, log: () => {} });
  ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws`);
  client = new RpcPeer<typeof HubMethods>({ send: (m) => ws.send(JSON.stringify(m)) });
  ws.on("message", (d) => void client.receive(JSON.parse(String(d)) as WireMessage));
  await new Promise((r, j) => {
    ws.once("open", r);
    ws.once("error", j);
  });
});

afterAll(async () => {
  ws?.close();
  await hub?.close();
  process.env.HOME = saved.HOME;
  process.env.PATH = saved.PATH;
  delete process.env.PROJAI_INSTALL_GEMINI;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("installing an agent on a computer", () => {
  it("runs the installer there and then finds the agent", async () => {
    const before = await client.call("agents.detect", { hostId: "local" });
    expect(before.agents.find((a) => a.kind === "gemini")?.available).toBe(false);
    const r = await client.call("agents.install", { hostId: "local", agent: "gemini" });
    expect(r).toMatchObject({ ok: true, output: expect.stringContaining("Installed gemini") });
    expect(r.agents.find((a) => a.kind === "gemini")).toMatchObject({ available: true, command: [path.join(process.env.HOME!, ".local", "bin", "gemini")] });
  });
});
