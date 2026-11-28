import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { launchArgs, type AgentKind, type Host } from "@projai/contracts";
import { runLocationTool } from "../../hostd/src/locationFiles.ts";
import type { HostManager } from "../src/hostManager.ts";
import { SessionManager } from "../src/sessions.ts";
import { LOCAL_HOST_ID, Store } from "../src/store.ts";

/**
 * Sessions across several locations (roadmap 14), hub side: what the agent is started with and told, and its location
 * tools. "lab-server" is a temp folder served by hostd's real location functions behind a stand-in connection (the
 * container has no ssh); the terminal is a recorder.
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
  const elsewhere = store.addRepo({ projectId: other.id, hostId: LOCAL_HOST_ID, path: path.join(tmp, "x"), name: "x", kind: "folder" });
  const calls: { host: string; method: string; params: Record<string, unknown> }[] = [];
  const handlers: Record<string, (p: never) => unknown> = {
    "native.prepare": (p: { agent: AgentKind; cwd: string; sessionId: string | null; resume: boolean; addDirs: string[]; rules: string | null }) => ({
      argv: launchArgs(p.agent, [p.agent], p),
    }),
    "location.tool": (p: { root: string; tool: never; input: never }) => runLocationTool(p.root, p.tool, p.input),
  };
  const hosts = {
    peer: async (host: string) => ({
      call: async (method: string, params: Record<string, unknown>) => {
        calls.push({ host, method, params });
        return handlers[method]!(params as never);
      },
    }),
  } as unknown as HostManager;
  const opened: { argv: string[]; cwd: string; host: Host }[] = [];
  const launcher = {
    openUrl: async (url: string) => url,
    openInTerminal: async (argv: string[], cwd: string, host: Host) => (opened.push({ argv, cwd, host }), argv.join(" ")),
  };
  const sessions = new SessionManager(store, hosts, () => {}, () => {}, () => {}, () => {}, launcher, () => null, async () => [
    { name: "pdf", description: "Fill PDF forms" },
  ]);
  return { store, sessions, calls, opened, lab, web, docs, api, elsewhere };
}

describe("sessions with several locations", () => {
  const t = setup();
  let id = "";
  let agentId = "";

  it("opens the agent with same-computer locations as extra folders", async () => {
    const s = t.sessions.create(t.web.id, "claude", [t.docs.id, t.api.id, t.web.id, t.docs.id]);
    id = s.id;
    expect(s.locations).toEqual([t.docs.id, t.api.id]); // the main one and repeats dropped
    await t.sessions.open(id, "terminal");
    agentId = t.store.getSession(id)!.agentSessionId!;
    expect(t.opened.at(-1)).toMatchObject({ argv: ["claude", "--session-id", agentId, "--add-dir", t.docs.path], cwd: t.web.path });
    expect(t.store.getSession(id)!.status).toBe("starting");
  });

  it("tells Claude about all of them when the session starts, and that the other computer's are reached by tool", () => {
    const context = t.sessions.context(LOCAL_HOST_ID, agentId, t.web.path)!;
    expect(context).toContain(`- api: ${t.api.path} on lab-server, another computer.`);
    expect(context).toContain(t.docs.path);
    expect(context).toMatch(/projai MCP tools/);
    // An unknown Claude session in that folder is a new session of the project, not this one.
    expect(t.store.listSessions()).toHaveLength(1);
  });

  it("gives Grok the locations and the shared skills as rules", async () => {
    const g = t.sessions.create(t.web.id, "grok", [t.api.id]);
    await t.sessions.open(g.id);
    const argv = t.opened.at(-1)!.argv;
    expect(argv.slice(0, 5)).toEqual(["grok", "--cwd", t.web.path, "--session-id", t.store.getSession(g.id)!.agentSessionId]);
    const rules = argv[argv.indexOf("--rules") + 1]!;
    expect(rules).toContain(`api: ${t.api.path} on lab-server`);
    expect(rules).toContain("~/.projai/claude-plugin/skills/pdf/SKILL.md");
    await t.sessions.remove(g.id);
  });

  it("runs the location tools of the session working in a folder on the computer holding the location", async () => {
    expect(await t.sessions.locationTool(LOCAL_HOST_ID, t.web.path, "read_file", { location: "api", path: "routes.ts" })).toEqual({
      text: "     1\tget('/a')\n     2\t",
      isError: false,
    });
    expect(t.calls.at(-1)).toMatchObject({ host: t.lab.id, method: "location.tool", params: { root: t.api.path, tool: "read_file" } });
    expect(await t.sessions.locationTool(LOCAL_HOST_ID, path.join(t.web.path, "src"), "edit_file", { location: "api", path: "routes.ts", old_string: "/a", new_string: "/b" })).toMatchObject({ isError: false });
    expect(fs.readFileSync(path.join(t.api.path, "routes.ts"), "utf8")).toBe("get('/b')\n");
    // Only the session's locations, and nothing outside them.
    expect(await t.sessions.locationTool(LOCAL_HOST_ID, t.web.path, "read_file", { location: "nope", path: "x" })).toMatchObject({
      isError: true,
      text: expect.stringMatching(/isn't one of this session's other locations \(docs, api\)/),
    });
    expect(await t.sessions.locationTool(LOCAL_HOST_ID, t.web.path, "read_file", { location: "api", path: "../../web" })).toMatchObject({ isError: true, text: expect.stringMatching(/outside/) });
    expect(await t.sessions.locationTool(LOCAL_HOST_ID, tmp, "read_file", { location: "api", path: "routes.ts" })).toMatchObject({ isError: true });
  });

  it("changes locations (for the next time it opens), refusing other projects'", () => {
    expect(t.sessions.setLocations(id, [t.api.id]).locations).toEqual([t.api.id]);
    expect(() => t.sessions.setLocations(id, [t.elsewhere.id])).toThrow(/isn't in this session's project/);
  });

  it("drops a removed location from sessions", () => {
    t.store.removeRepo(t.api.id);
    expect(t.store.getSession(id)!.locations).toEqual([]);
  });
});
