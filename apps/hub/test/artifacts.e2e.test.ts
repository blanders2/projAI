import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { BUILTIN_ARTIFACT_RULES, reduceTranscript, RpcPeer, type HubMethods, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/** Artifacts end to end: a real hub and hostd scan a folder, render previews with a stand-in kicad-cli, open files. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-artifacts-"));
const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let snap: Snapshot | null = null;
let repoId = "";
const bench = path.join(tmp, "bench");
const opened = path.join(tmp, "opened.txt");

async function until<T>(what: string, fn: () => T | undefined | null | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const found = () => snap?.artifacts.find((a) => a.repoId === repoId)?.artifacts ?? [];

beforeAll(async () => {
  for (const [rel, content] of [
    ["hw/power.kicad_pro", "{}"],
    ["hw/power.kicad_sch", "(kicad_sch)"],
    ["hw/regulator.kicad_sch", "(kicad_sch)"],
    ["legacy/board.sch", '<?xml version="1.0"?><eagle version="9"></eagle>'],
    ["legacy/notes.sch", "not eagle"],
    ["docs/datasheet.pdf", "%PDF-1.4"],
  ] as const) {
    fs.mkdirSync(path.dirname(path.join(bench, rel)), { recursive: true });
    fs.writeFileSync(path.join(bench, rel), content);
  }
  // A stand-in kicad-cli on PATH, and an "open" command that records what it was asked to open.
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(path.join(fixtures, "fake-kicad-cli.mjs"), path.join(bin, "kicad-cli"));
  fs.writeFileSync(path.join(bin, "fake-open"), `#!/bin/sh\necho "$1" >> ${opened}\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  process.env.PROJAI_OPEN_COMMAND = path.join(bin, "fake-open");
  process.env.PROJAI_AGENT_GEMINI = JSON.stringify([process.execPath, path.join(fixtures, "fake-agent.mjs")]);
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
  const p = await client.call("projects.create", { name: "Bench" });
  repoId = (await client.call("repos.add", { projectId: p.id, hostId: "local", path: bench, name: null, kind: "folder" })).id;
});

afterAll(async () => {
  ws?.close();
  await hub?.close();
  delete process.env.PROJAI_OPEN_COMMAND;
  delete process.env.PROJAI_AGENT_GEMINI;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("artifacts", () => {
  it("finds a KiCad project (with its sheets) and an Eagle schematic, but not other .sch files", async () => {
    expect(snap!.artifactRules.map((r) => r.id)).toEqual(BUILTIN_ARTIFACT_RULES.map((r) => r.id));
    await client.call("artifacts.rescan", { repoId });
    const a = await until("scan", () => found().length && found());
    expect(a.map((x) => [x.ruleId, x.path, x.members])).toEqual([
      ["kicad-project", "hw/power.kicad_pro", ["hw/power.kicad_sch", "hw/regulator.kicad_sch"]],
      ["eagle-schematic", "legacy/board.sch", []],
    ]);
  });

  it("renders a preview on the computer that holds it, serves it safely, and caches it until the file changes", async () => {
    const id = "kicad-project:hw/power.kicad_pro";
    const first = await client.call("artifacts.preview", { repoId, artifactId: id });
    expect(first.cached).toBe(false);
    expect(first.images.map((i) => i.name)).toEqual(["power.svg", "power-regulator.svg"]); // the top sheet first
    const res = await fetch(`${hub.url}${first.images[0]!.url}`);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(await res.text()).toContain("<text>power</text>");
    expect((await client.call("artifacts.preview", { repoId, artifactId: id })).cached).toBe(true);
    expect((await fetch(`${hub.url}/api/previews/../../hub.db`)).status).toBe(404);
    await expect(client.call("artifacts.preview", { repoId, artifactId: "eagle-schematic:legacy/board.sch" })).rejects.toThrow(/no preview for Eagle/);
  });

  it("explains when the tool isn't installed", async () => {
    await client.call("artifacts.setRules", {
      custom: [{ id: "drawing", name: "Drawing", icon: "document", patterns: ["**/*.pdf"], members: [], magic: null, preview: { command: ["no-such-renderer", "{file}"], target: null }, agentText: null, openWith: null, builtin: false, enabled: true }],
      disabled: ["eagle-schematic"],
    });
    await until("custom rule", () => found().some((x) => x.ruleId === "drawing") && !found().some((x) => x.ruleId === "eagle-schematic"));
    await expect(client.call("artifacts.preview", { repoId, artifactId: "drawing:docs/datasheet.pdf" })).rejects.toThrow(/no-such-renderer isn't installed/);
    await expect(client.call("artifacts.setRules", { custom: [{ ...snap!.artifactRules[0]!, id: "kicad-project" }], disabled: [] })).rejects.toThrow(/taken/);
  });

  it("opens a file on this computer in place", async () => {
    expect(await client.call("artifacts.open", { repoId, artifactId: "drawing:docs/datasheet.pdf" })).toEqual({ path: path.join(bench, "docs/datasheet.pdf"), copied: false });
    await until("opened", () => fs.existsSync(opened) && fs.readFileSync(opened, "utf8").includes("datasheet.pdf"));
  });

  it("gives agents the netlist when a schematic is @-mentioned", async () => {
    const s = await client.call("sessions.create", { repoId, agent: "gemini" });
    await client.call("sessions.prompt", { sessionId: s.id, text: "describe @hw/power.kicad_sch" });
    await until("reply", () => snap?.sessions.find((x) => x.id === s.id)?.status === "idle");
    await new Promise((r) => setTimeout(r, 200));
    const items = reduceTranscript((await client.call("sessions.transcript", { sessionId: s.id })).events).items;
    const reply = items.find((i) => i.type === "agent");
    expect(reply?.type === "agent" && reply.text).toContain("<value>LM1117</value>");
    expect(reply?.type === "agent" && reply.text).toContain("kicad-cli exported this");
  });
});
