import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { hashTree, readTree, scanArtifacts, writeFiles } from "../../hostd/src/artifacts.ts";
import { readFiles } from "../../hostd/src/compare.ts";
import { ArtifactService } from "../src/artifactService.ts";
import { CompareService } from "../src/compareService.ts";
import type { HostManager } from "../src/hostManager.ts";
import { LOCAL_HOST_ID, Store } from "../src/store.ts";

/**
 * Comparing with another computer (roadmap 15): its files are copied here first, labelled with the computer. The
 * "lab-server" is a temp folder served by hostd's real functions behind a stand-in connection (no ssh here).
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-cmp-remote-"));
const diffLog = path.join(tmp, "diff.log");
const fakeDiff = fileURLToPath(new URL("./fixtures/fake-diff.mjs", import.meta.url));
process.env.FAKE_DIFF_LOG = diffLog;
process.env.PROJAI_OPEN_COMMAND = "true";
afterAll(() => {
  delete process.env.PROJAI_OPEN_COMMAND;
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function lastDiff(n: number) {
  const end = Date.now() + 10_000;
  for (;;) {
    const lines = fs.existsSync(diffLog) ? fs.readFileSync(diffLog, "utf8").trim().split("\n").filter(Boolean) : [];
    if (lines.length >= n) return JSON.parse(lines[n - 1]!) as { left: string; right: string; leftLabel: string; rightLabel: string; leftHas: unknown; rightHas: unknown };
    if (Date.now() > end) throw new Error("the diff tool wasn't started");
    await new Promise((r) => setTimeout(r, 30));
  }
}

function setup() {
  const local = path.join(tmp, "here", "fw");
  const remote = path.join(tmp, "lab", "fw");
  for (const d of [local, path.join(remote, "hw")]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(local, "main.c"), "int main() { return 0; }\n");
  fs.writeFileSync(path.join(remote, "main.c"), "int main() { return 1; }\n");
  fs.writeFileSync(path.join(remote, "hw", "board.kicad_pro"), "{}");
  fs.writeFileSync(path.join(remote, "hw", "board.kicad_sch"), "(v1)");
  const store = new Store(":memory:");
  store.saveHubSettings({ ...store.getHubSettings(), diffTool: [process.execPath, fakeDiff, "{left}", "{right}", "{leftLabel}", "{rightLabel}"] });
  const lab = store.addHost({ name: "lab-server", kind: "ssh", sshTarget: "lab" });
  const project = store.createProject("Firmware");
  const here = store.addRepo({ projectId: project.id, hostId: LOCAL_HOST_ID, path: local, name: "fw", kind: "folder" });
  const there = store.addRepo({ projectId: project.id, hostId: lab.id, path: remote, name: "fw", kind: "folder" });
  const handlers: Record<string, (p: never) => unknown> = {
    "fs.readFiles": (p: { root: string; files: string[] | null; maxBytes: number }) => readFiles(p.root, p.files, p.maxBytes),
    "artifacts.scan": (p: { path: string; rules: never }) => scanArtifacts(p.path, p.rules),
    "fs.readTree": (p: { dir: string; maxBytes: number }) => readTree(p.dir, p.maxBytes),
    "fs.hashTree": (p: { dir: string }) => hashTree(p.dir),
    "fs.writeFiles": async (p: { dir: string; files: never }) => (await writeFiles(p.dir, p.files), { ok: true }),
  };
  const hosts = {
    peer: async () => ({ call: async (m: string, p: never) => handlers[m]!(p) }),
    states: () => [{ hostId: lab.id, state: "connected", error: null, hostdVersion: "x" }],
  } as unknown as HostManager;
  const artifacts = new ArtifactService(store, hosts, () => {}, () => {}, path.join(tmp, "data"));
  const compare = new CompareService(store, hosts, path.join(tmp, "data"), () => {}, artifacts);
  return { compare, artifacts, here, there, remote };
}

describe("comparing with another computer", () => {
  const t = setup();

  it("copies the other computer's side here, labelled with it", async () => {
    await t.compare.instances(t.here.id, t.there.id, "main.c");
    const d = await lastDiff(1);
    expect(d.leftHas).toBe("int main() { return 0; }\n");
    expect(d.rightHas).toBe("int main() { return 1; }\n");
    expect(d.right.startsWith(path.join(tmp, "data", "compare"))).toBe(true);
    expect(d.rightLabel).toBe("fw/main.c on lab-server");
    await t.compare.instances(t.here.id, t.there.id, null);
    expect((await lastDiff(2)).rightHas).toMatchObject({ "main.c": "int main() { return 1; }\n", "hw/board.kicad_pro": "{}" });
  });

  it("opens an artifact's working copy against the original", async () => {
    await t.artifacts.scan(t.there.id);
    const id = "kicad-project:hw/board.kicad_pro";
    const { path: opened } = await t.artifacts.open(t.there.id, id);
    fs.writeFileSync(path.join(path.dirname(opened), "board.kicad_sch"), "(v2, mine)");
    await t.compare.artifactCopy(t.there.id, id);
    const d = await lastDiff(3);
    expect(d.leftHas).toMatchObject({ "board.kicad_sch": "(v1)" });
    expect(d.right).toBe(path.dirname(opened));
    expect(d.rightHas).toMatchObject({ "board.kicad_sch": "(v2, mine)" });
    expect([d.leftLabel, d.rightLabel]).toEqual(["fw/hw (original) on lab-server", "fw/hw (your copy)"]);
  });
});
