import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { hashTree, readTree, scanArtifacts, writeFiles } from "../../hostd/src/artifacts.ts";
import { ArtifactService } from "../src/artifactService.ts";
import type { HostManager } from "../src/hostManager.ts";
import { Store } from "../src/store.ts";

/**
 * Working copies of artifacts on another computer: the "remote" is a temp folder served by hostd's real file
 * functions behind a stand-in host connection (the container has no ssh).
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-copies-"));
const remote = path.join(tmp, "lab", "firmware");
const opened: string[] = [];
process.env.PROJAI_OPEN_COMMAND = "true";

afterAll(() => {
  delete process.env.PROJAI_OPEN_COMMAND;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function setup() {
  fs.mkdirSync(path.join(remote, "hw", "lib"), { recursive: true });
  fs.writeFileSync(path.join(remote, "hw", "power.kicad_pro"), "{}");
  fs.writeFileSync(path.join(remote, "hw", "power.kicad_sch"), "(kicad_sch v1)");
  fs.writeFileSync(path.join(remote, "hw", "lib", "parts.kicad_sym"), "(sym)");
  const store = new Store(":memory:");
  const host = store.addHost({ name: "lab-server", kind: "ssh", sshTarget: "lab" });
  const project = store.createProject("Bench");
  const repo = store.addRepo({ projectId: project.id, hostId: host.id, path: remote, name: "firmware", kind: "folder" });
  const handlers: Record<string, (p: never) => unknown> = {
    "artifacts.scan": (p: { path: string; rules: never }) => scanArtifacts(p.path, p.rules),
    "fs.readTree": (p: { dir: string; maxBytes: number }) => readTree(p.dir, p.maxBytes),
    "fs.hashTree": (p: { dir: string }) => hashTree(p.dir),
    "fs.writeFiles": async (p: { dir: string; files: never }) => (await writeFiles(p.dir, p.files), { ok: true }),
  };
  const hosts = {
    peer: async () => ({ call: async (m: string, p: never) => handlers[m]!(p) }),
    states: () => [{ hostId: host.id, state: "connected", error: null, hostdVersion: "x" }],
  } as unknown as HostManager;
  const svc = new ArtifactService(store, hosts, () => {}, (m) => opened.push(m), path.join(tmp, "data"));
  return { svc, repo, store };
}

describe("working copies of artifacts on other computers", () => {
  it("copies the folder, opens the copy, and sends your changes back", async () => {
    const { svc, repo } = setup();
    await svc.scan(repo.id);
    const id = "kicad-project:hw/power.kicad_pro";
    const r = await svc.open(repo.id, id);
    expect(r.copied).toBe(true);
    expect(fs.readFileSync(r.path, "utf8")).toBe("{}");
    const localDir = path.dirname(r.path);
    expect(fs.readFileSync(path.join(localDir, "lib", "parts.kicad_sym"), "utf8")).toBe("(sym)"); // the whole folder
    expect(svc.copies()).toEqual([expect.objectContaining({ repoId: repo.id, artifactId: id, localDir })]);

    // Nothing changed yet: nothing to send.
    expect(await svc.sendBack(repo.id, id, false)).toEqual({ written: [], conflicts: [] });
    fs.writeFileSync(path.join(localDir, "power.kicad_sch"), "(kicad_sch v2)");
    fs.writeFileSync(path.join(localDir, "new-sheet.kicad_sch"), "(new)");
    expect(await svc.sendBack(repo.id, id, false)).toEqual({ written: ["new-sheet.kicad_sch", "power.kicad_sch"], conflicts: [] });
    expect(fs.readFileSync(path.join(remote, "hw", "power.kicad_sch"), "utf8")).toBe("(kicad_sch v2)");
    expect(fs.existsSync(path.join(remote, "hw", ".projai-copy.json"))).toBe(false); // the record stays local

    // Opening again keeps a copy you changed; an unchanged one is refreshed from the other computer.
    fs.writeFileSync(path.join(remote, "hw", "power.kicad_pro"), "{ remote }");
    await svc.open(repo.id, id);
    expect(fs.readFileSync(path.join(localDir, "power.kicad_pro"), "utf8")).toBe("{ remote }");
  });

  it("refuses to overwrite a file that changed on the other computer, unless forced", async () => {
    const { svc, repo } = setup();
    await svc.scan(repo.id);
    const id = "kicad-project:hw/power.kicad_pro";
    const localDir = path.dirname((await svc.open(repo.id, id)).path);
    fs.writeFileSync(path.join(localDir, "power.kicad_sch"), "(mine)");
    fs.writeFileSync(path.join(remote, "hw", "power.kicad_sch"), "(someone else's)");
    expect(await svc.sendBack(repo.id, id, false)).toEqual({ written: [], conflicts: ["power.kicad_sch"] });
    expect(fs.readFileSync(path.join(remote, "hw", "power.kicad_sch"), "utf8")).toBe("(someone else's)");
    expect(await svc.sendBack(repo.id, id, true)).toEqual({ written: ["power.kicad_sch"], conflicts: ["power.kicad_sch"] });
    expect(fs.readFileSync(path.join(remote, "hw", "power.kicad_sch"), "utf8")).toBe("(mine)");
    svc.dropCopy(repo.id, id);
    expect(fs.existsSync(localDir)).toBe(false);
    expect(svc.copies()).toEqual([]);
  });

  it("never writes outside the folder it was copied from", async () => {
    await expect(writeFiles(remote, [{ rel: "../escape.txt", data: "eA==" }])).rejects.toThrow(/outside/);
  });
});
