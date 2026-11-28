import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";
import { until, useFakeClaude } from "./fixtures/nativeSessions.ts";

/**
 * Skill directories (Settings → Skills): listed where they are, and carried by projAI's Claude plugin to every
 * computer, which projAI keeps installed on its own (here for a fake `claude`, inside the test folder).
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-skills-e2e-"));
let restore: () => void = () => {};
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let snap: Snapshot | null = null;
const skillFile = () => path.join(process.env.PROJAI_HOSTD_HOME!, "claude-plugin", "skills", "changelog", "SKILL.md");

beforeAll(async () => {
  restore = useFakeClaude(tmp);
  process.env.PROJAI_AUTO_INTEGRATION = "1";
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
  process.env.PROJAI_AUTO_INTEGRATION = "0";
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("skill directories", () => {
  it("installs projAI's plugin when the computer connects", async () => {
    await until("the plugin", async () => (await client.call("integration.status", {})).hosts[0]?.status.state === "installed");
    void snap;
  });

  it("lists a directory's skills and puts them in every computer's plugin", async () => {
    const lib = path.join(tmp, "skills", "changelog");
    fs.mkdirSync(lib, { recursive: true });
    fs.writeFileSync(path.join(lib, "SKILL.md"), "---\nname: changelog\ndescription: Keep CHANGELOG.md in step with each change\n---\nSteps…\n");
    await client.call("settings.update", { skillDirs: [{ hostId: "local", path: path.join(tmp, "skills") }, { hostId: "local", path: path.join(tmp, "nope") }] });
    const { dirs } = await client.call("skills.list", {});
    expect(dirs[0]).toMatchObject({ skills: [{ name: "changelog", description: "Keep CHANGELOG.md in step with each change", rel: "changelog" }], error: null });
    expect(dirs[1]!.error).toMatch(/isn't a folder/);
    await until("the skill in the plugin", () => fs.existsSync(skillFile()));
    expect(fs.readFileSync(skillFile(), "utf8")).toContain("Steps…");
    await until("the new version in use", async () => (await client.call("integration.status", {})).hosts[0]?.status.state === "installed");
  });

  it("removes the plugin when you turn the integration off", async () => {
    await client.call("settings.update", { claudeIntegration: false });
    // Claude stops using it first, then its folder goes.
    await until("removed", async () => (await client.call("integration.status", {})).hosts[0]?.status.state === "missing" && !fs.existsSync(skillFile()));
  });
});
