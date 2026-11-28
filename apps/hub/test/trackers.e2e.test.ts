import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";
import { startFakeTrackers, type FakeTrackers } from "./fixtures/fakeTrackers.ts";

/**
 * Trackers end to end: a real hub with its real GitHub and Plan.io clients, talking to small fake servers that
 * answer like the real APIs (REST, GraphQL for boards, Redmine's JSON API).
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-trackers-"));
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let snap: Snapshot | null = null;

let fakes: FakeTrackers;
let githubUrl = "";
let planioUrl = "";
let repoId = "";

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
  fakes = await startFakeTrackers();
  githubUrl = fakes.githubUrl;
  planioUrl = fakes.planioUrl;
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
  fakes.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("trackers", () => {
  let ghAccount = "";
  let projectId = "";
  let trackerId = "";

  it("connects a GitHub account after checking the token, and never sends the token to clients", async () => {
    await expect(client.call("trackers.addAccount", { kind: "github", baseUrl: githubUrl, token: "bad" })).rejects.toThrow(/rejected the credentials \(401\)/);
    const a = await client.call("trackers.addAccount", { kind: "github", baseUrl: githubUrl, token: "good-token" });
    expect(a).toMatchObject({ kind: "github", login: "octo", baseUrl: githubUrl });
    ghAccount = a.id;
    const s = await client.call("state.snapshot", {});
    expect(s.trackerAccounts.map((x) => x.id)).toEqual([a.id]);
    expect(JSON.stringify(s)).not.toContain("good-token");
  });

  it("lists repositories and Projects boards to pick from", async () => {
    const { sources } = await client.call("trackers.catalog", { accountId: ghAccount });
    expect(sources).toEqual([
      { kind: "github-repo", ref: "octo/app", name: "app", parentName: "octo", identifier: "octo/app", url: "https://github.com/octo/app" },
      { kind: "github-board", ref: "PVT_1", name: "Roadmap", parentName: "octo", identifier: "octo #3", url: "https://github.com/users/octo/projects/3" },
    ]);
    expect((await client.call("trackers.catalog", { accountId: ghAccount, query: "road" })).sources.map((x) => x.name)).toEqual(["Roadmap"]);
  });

  it("creates a tracker project named after (and following) the repository, with its open issues", async () => {
    const { sources } = await client.call("trackers.catalog", { accountId: ghAccount });
    const p = await client.call("projects.createFromTracker", { accountId: ghAccount, source: sources[0]! });
    projectId = p.id;
    expect(p.name).toBe("app");
    trackerId = p.nameTrackerId!;
    await expect(client.call("projects.rename", { projectId, name: "Mine" })).rejects.toThrow(/rename it on the tracker/);

    const { items, errors } = await client.call("workItems.list", { projectId });
    expect(errors).toEqual([]);
    expect(items.map((i) => [i.ref, i.title, i.kind, i.status])).toEqual([
      ["#1", "Login fails", "Bug", "Open"],
      ["#3", "Crash on start", "Feature", "Open"],
    ]); // pull requests aren't work items

    // Renamed on GitHub: the project follows on the next listing.
    fakes.state.repoName = "app-renamed";
    await client.call("workItems.list", { projectId, refresh: true });
    await until("rename", () => snap?.projects.find((x) => x.id === projectId)?.name === "app-renamed");
  });

  it("finds an issue from a pasted URL or #number", async () => {
    expect((await client.call("workItems.resolve", { projectId, text: "https://github.com/octo/app/issues/1" })).title).toBe("Login fails");
    expect((await client.call("workItems.resolve", { projectId, text: "#1" })).key).toBe(`${trackerId}:1`);
    await expect(client.call("workItems.resolve", { projectId, text: "#99" })).rejects.toThrow(/isn't an issue of octo\/app/);
    await expect(client.call("workItems.resolve", { projectId, text: "hello" })).rejects.toThrow(/Not an issue/);
  });

  it("gets one issue for its page: current from the tracker, or why not", async () => {
    expect(await client.call("workItems.get", { key: `${trackerId}:1` })).toMatchObject({ item: { title: "Login fails", ref: "#1" }, error: null });
    expect((await client.call("workItems.get", { key: `${trackerId}:99` })).item).toBeNull();
    expect(await client.call("workItems.get", { key: "gone:1" })).toEqual({ item: null, error: "This issue's tracker is no longer linked to the project" });
  });

  it("lists a Projects board's items across repositories, with the board's status", async () => {
    const { sources } = await client.call("trackers.catalog", { accountId: ghAccount });
    const board = await client.call("trackers.link", { projectId, accountId: ghAccount, source: sources[1]!, adoptName: false });
    const items = (await client.call("workItems.list", { projectId })).items.filter((i) => i.trackerId === board.id);
    expect(items.map((i) => [i.ref, i.title, i.status, i.repository])).toEqual([
      ["octo/lib#7", "Board issue", "In progress", "octo/lib"],
      ["draft", "An idea", "No status", null],
    ]);
    expect((await client.call("workItems.list", { projectId, includeClosed: true, refresh: true })).items.some((i) => i.title === "Old")).toBe(true);
    await client.call("trackers.unlink", { trackerId: board.id });
  });

  it("connects Plan.io: subprojects are their own projects, shown with their parent", async () => {
    const a = await client.call("trackers.addAccount", { kind: "planio", baseUrl: `${planioUrl}/`, token: "redmine-key" });
    expect(a).toMatchObject({ kind: "planio", login: "me", baseUrl: planioUrl });
    const { sources } = await client.call("trackers.catalog", { accountId: a.id });
    const hw = sources.find((x) => x.name === "Hardware")!;
    expect(hw).toMatchObject({ kind: "planio-project", ref: "2", parentName: "Power board", identifier: "hardware", url: `${planioUrl}/projects/hardware` });
    // Attached to a custom project, keeping its own name.
    const custom = await client.call("projects.create", { name: "Bench" });
    await client.call("trackers.link", { projectId: custom.id, accountId: a.id, source: hw, adoptName: false });
    const { items } = await client.call("workItems.list", { projectId: custom.id });
    expect(items).toEqual([
      expect.objectContaining({ ref: "#501", title: "Rail droops under load", kind: "Bug", status: "New", assignee: "Sam", labels: ["High"], url: `${planioUrl}/issues/501` }),
    ]);
    expect((await client.call("workItems.resolve", { projectId: custom.id, text: `${planioUrl}/issues/501` })).ref).toBe("#501");
    expect(await until("project", () => snap?.projects.find((x) => x.id === custom.id))).toMatchObject({ name: "Bench", nameTrackerId: null });
  });

  it("associates sessions and repository instances with work items, both ways", async () => {
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    repoId = (await client.call("repos.add", { projectId, hostId: "local", path: repo, name: null })).id;
    await until("branch", () => snap?.repoStatuses.find((s) => s.repoId === repoId)?.vcs);
    const session = await client.call("sessions.create", { repoId, agent: "gemini" });
    const { items } = await client.call("workItems.list", { projectId });
    const [bug, feature] = items;

    const first = await client.call("workItems.associate", { item: bug!, sessionId: session.id, repoId: null, note: null });
    const second = await client.call("workItems.associate", { item: feature!, sessionId: session.id, repoId: null, note: null });
    expect([first.main, second.main]).toEqual([true, false]); // the first is the session's main work item
    expect((await client.call("workItems.associate", { item: bug!, sessionId: session.id, repoId: null, note: null })).id).toBe(first.id); // no duplicates
    await client.call("workItems.setMain", { linkId: second.id });
    await until("main moved", () => snap?.workItemLinks.find((l) => l.id === second.id)?.main);

    const onRepo = await client.call("workItems.associate", { item: bug!, sessionId: null, repoId, note: "reproduces here" });
    expect(onRepo).toMatchObject({ note: "reproduces here", branchAtLink: "main", sessionId: null });

    // A forged item from another project's tracker is refused.
    await expect(client.call("workItems.associate", { item: { ...bug!, projectId: "nope" }, sessionId: session.id, repoId: null, note: null })).rejects.toThrow();

    // The copies on associations follow the tracker.
    fakes.state.issue3Title = "Crash on start (renamed)";
    await client.call("workItems.list", { projectId, refresh: true });
    await until("link title", () => snap?.workItemLinks.find((l) => l.id === second.id)?.itemTitle === "Crash on start (renamed)");

    // Removing the main association makes the other one main.
    await client.call("workItems.dissociate", { linkId: second.id });
    await until("main back", () => snap?.workItemLinks.find((l) => l.id === first.id)?.main);
  });

  it("keeps the project's own work items, and captures one from a session", async () => {
    const local = await client.call("workItems.create", { projectId, title: "Write the README", description: null, kind: "task" });
    expect(local).toMatchObject({ trackerId: null, ref: "local", kind: "Task", open: true });
    expect((await client.call("workItems.get", { key: local.key })).item).toEqual(local);
    const closed = await client.call("workItems.update", { key: local.key, open: false });
    expect(closed.status).toBe("Closed");
    expect((await client.call("workItems.list", { projectId })).items.some((i) => i.key === local.key)).toBe(false);
    expect((await client.call("workItems.list", { projectId, includeClosed: true })).items.some((i) => i.key === local.key)).toBe(true);

    const session = snap!.sessions.find((s) => s.projectId === projectId)!;
    const { item, link } = await client.call("workItems.captureFromSession", { sessionId: session.id, title: "Spinner never stops", description: "seen in the session", kind: "bug" });
    expect(item).toMatchObject({ kind: "Bug", title: "Spinner never stops" });
    expect(link).toMatchObject({ sessionId: session.id, itemKey: item.key });
    await client.call("workItems.remove", { key: item.key });
    await until("link gone", () => !snap?.workItemLinks.some((l) => l.id === link.id));
    await expect(client.call("workItems.update", { key: `${trackerId}:1`, open: false })).rejects.toThrow(/own issues/);
  });

  it("unlinking the naming tracker leaves a custom project; removing a session drops its associations", async () => {
    const session = snap!.sessions.find((s) => s.projectId === projectId)!;
    await client.call("sessions.remove", { sessionId: session.id });
    await until("session links gone", () => !snap?.workItemLinks.some((l) => l.sessionId === session.id));
    await client.call("trackers.unlink", { trackerId });
    await until("custom", () => snap?.projects.find((x) => x.id === projectId)?.nameTrackerId === null);
    expect(snap!.projects.find((x) => x.id === projectId)!.name).toBe("app-renamed");
    await client.call("trackers.removeAccount", { accountId: ghAccount });
    await until("account gone", () => !snap?.trackerAccounts.some((a) => a.id === ghAccount));
  });
});
