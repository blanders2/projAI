import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readMentions } from "../../hostd/src/attachments.ts";
import { inside, runLocationTool } from "../../hostd/src/locationFiles.ts";
import type { HostManager } from "../src/hostManager.ts";
import { SessionManager } from "../src/sessions.ts";
import { LOCAL_HOST_ID, Store } from "../src/store.ts";

/**
 * Sessions across several locations (roadmap 14), hub side: the agent's computer is a recorder, and "lab-server" is a
 * temp folder served by hostd's real location functions behind a stand-in connection (the container has no ssh).
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-locs-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function setup() {
  const dirs = { web: path.join(tmp, "web"), docs: path.join(tmp, "docs"), api: path.join(tmp, "lab", "api") };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(dirs.api, "routes.ts"), "get('/a')\n");
  const store = new Store(":memory:");
  const lab = store.addHost({ name: "lab-server", kind: "ssh", sshTarget: "lab" });
  const project = store.createProject("Shop");
  const other = store.createProject("Other");
  const web = store.addRepo({ projectId: project.id, hostId: LOCAL_HOST_ID, path: dirs.web, name: "web", kind: "folder" });
  const docs = store.addRepo({ projectId: project.id, hostId: LOCAL_HOST_ID, path: dirs.docs, name: "docs", kind: "folder" });
  const api = store.addRepo({ projectId: project.id, hostId: lab.id, path: dirs.api, name: "api", kind: "folder" });
  const elsewhere = store.addRepo({ projectId: other.id, hostId: LOCAL_HOST_ID, path: tmp, name: "x", kind: "folder" });
  const calls: { host: string; method: string; params: Record<string, unknown> }[] = [];
  const handlers: Record<string, (p: never) => unknown> = {
    "agent.start": () => ({ acpSessionId: "claude-1", agentInfo: "claude", canResume: true, controls: null, acceptsImages: true }),
    "agent.prompt": () => ({ stopReason: "end_turn", checkpoint: null }),
    "agent.stop": () => ({ ok: true }),
    "location.tool": (p: { root: string; tool: never; input: never }) => runLocationTool(p.root, p.tool, p.input),
    "location.mentions": async (p: { root: string; paths: string[] }) => ({
      mentions: await readMentions(p.root, p.paths.filter((x) => (inside(p.root, x), true))),
    }),
  };
  const hosts = {
    peer: async (host: string) => ({
      call: async (method: string, params: Record<string, unknown>) => {
        calls.push({ host, method, params });
        return handlers[method]!(params as never);
      },
    }),
  } as unknown as HostManager;
  const sessions = new SessionManager(store, hosts, () => {}, () => {}, () => {});
  return { store, sessions, calls, lab, web, docs, api, elsewhere };
}

const until = async (fn: () => boolean) => {
  const end = Date.now() + 5000;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("sessions with several locations", () => {
  const t = setup();
  let id = "";

  it("starts the agent with same-computer folders as directories and the other computer's as tools", async () => {
    const s = await t.sessions.create(t.web.id, "claude", [t.docs.id, t.api.id, t.web.id, t.docs.id]);
    id = s.id;
    expect(s.locations).toEqual([t.docs.id, t.api.id]); // the main one and repeats dropped
    const start = t.calls.find((c) => c.method === "agent.start")!;
    expect(start.host).toBe(LOCAL_HOST_ID);
    const locations = start.params.locations as { directories: string[]; remote: { label: string; computer: string; path: string }[]; context: string };
    expect(locations.directories).toEqual([t.docs.path]);
    expect(locations.remote).toEqual([expect.objectContaining({ label: "api", computer: "lab-server", path: t.api.path, remote: true })]);
    expect(locations.context).toContain(`- api: ${t.api.path} on lab-server, another computer.`);
  });

  it("runs the agent's location tools on the computer holding the location", async () => {
    expect(await t.sessions.locationTool(id, "read_file", { location: "api", path: "routes.ts" })).toEqual({ text: "     1\tget('/a')\n     2\t", isError: false });
    expect(t.calls.at(-1)).toMatchObject({ host: t.lab.id, method: "location.tool", params: { root: t.api.path, tool: "read_file" } });
    expect(await t.sessions.locationTool(id, "edit_file", { location: "api", path: "routes.ts", old_string: "/a", new_string: "/b" })).toMatchObject({ isError: false });
    expect(fs.readFileSync(path.join(t.api.path, "routes.ts"), "utf8")).toBe("get('/b')\n");
    // Only the session's locations on other computers, and nothing outside them.
    expect(await t.sessions.locationTool(id, "read_file", { location: "docs", path: "x" })).toMatchObject({ isError: true, text: expect.stringMatching(/isn't one of this session's locations on other computers \(api\)/) });
    expect(await t.sessions.locationTool(id, "read_file", { location: "api", path: "../../web" })).toMatchObject({ isError: true, text: expect.stringMatching(/outside/) });
  });

  it("reads label:path mentions where they are", async () => {
    fs.writeFileSync(path.join(t.docs.path, "guide.md"), "local guide");
    await t.sessions.prompt(id, "compare @api:routes.ts with @docs:guide.md and @plain.ts");
    await until(() => t.calls.some((c) => c.method === "agent.prompt"));
    const prompt = t.calls.find((c) => c.method === "agent.prompt")!.params;
    expect(prompt.files).toEqual([path.join(t.docs.path, "guide.md"), "plain.ts"]);
    expect(prompt.mentions).toEqual([expect.objectContaining({ path: "api:routes.ts", kind: "text", text: "get('/b')\n" })]);
  });

  it("changes locations between turns, restarting the agent so it picks them up", async () => {
    await until(() => t.store.getSession(id)!.status === "idle");
    const s = await t.sessions.setLocations(id, [t.api.id]);
    expect(s).toMatchObject({ locations: [t.api.id], status: "stopped" });
    expect(t.calls.some((c) => c.method === "agent.stop")).toBe(true);
    const notice = t.sessions.transcript(id).at(-1)!.event;
    expect(notice).toEqual({ kind: "notice", message: "Locations: removed docs (this computer). The agent picks them up at your next message." });
  });

  it("refuses locations from other projects, and other computers for ACP agents", async () => {
    await expect(t.sessions.setLocations(id, [t.elsewhere.id])).rejects.toThrow(/isn't in this session's project/);
    const gemini = t.store.createSession({ projectId: t.web.projectId, repoId: t.web.id, agent: "gemini", title: "g" });
    t.store.updateSession(gemini.id, { status: "stopped" });
    await expect(t.sessions.setLocations(gemini.id, [t.api.id])).rejects.toThrow(/need Claude Code/);
    expect((await t.sessions.setLocations(gemini.id, [t.docs.id])).locations).toEqual([t.docs.id]);
  });

  it("drops a removed location from sessions", () => {
    t.store.removeRepo(t.api.id);
    expect(t.store.getSession(id)!.locations).toEqual([]);
  });
});
