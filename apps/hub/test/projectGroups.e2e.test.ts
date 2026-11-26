import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/** Sidebar groups of projects, and folding groups and projects up: kept on the hub, in the snapshot. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-groups-"));
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;

beforeAll(async () => {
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
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("project groups", () => {
  it("groups projects, folds groups and projects up, and keeps projects when a group goes", async () => {
    const a = await client.call("projects.create", { name: "Firmware" });
    const b = await client.call("projects.create", { name: "Website" });
    const work = await client.call("projectGroups.create", { name: "Work" });
    const home = await client.call("projectGroups.create", { name: "Home lab" });
    await client.call("projects.setGroup", { projectId: a.id, groupId: work.id });
    await client.call("projects.setGroup", { projectId: b.id, groupId: work.id });
    await client.call("projectGroups.setCollapsed", { groupId: work.id, collapsed: true });
    await client.call("projects.setCollapsed", { projectId: b.id, collapsed: true });
    await client.call("projectGroups.rename", { groupId: home.id, name: "Bench" });
    let s = await client.call("state.snapshot", {});
    expect(s.projectGroups.map((g) => [g.name, g.collapsed])).toEqual([
      ["Bench", false],
      ["Work", true],
    ]);
    expect(s.projects.map((p) => [p.name, p.groupId, p.collapsed])).toEqual([
      ["Firmware", work.id, false],
      ["Website", work.id, true],
    ]);
    await expect(client.call("projects.setGroup", { projectId: a.id, groupId: "nope" })).rejects.toThrow(/No such group/);

    await client.call("projectGroups.remove", { groupId: work.id });
    s = await client.call("state.snapshot", {});
    expect(s.projectGroups.map((g) => g.name)).toEqual(["Bench"]);
    expect(s.projects.map((p) => p.groupId)).toEqual([null, null]);
  });
});
