import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type Snapshot, type WireMessage, type WorkItem } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";
import { Store } from "../src/store.ts";
import { TrackerService } from "../src/trackerService.ts";
import { startFakeTrackers, type FakeTrackers } from "./fixtures/fakeTrackers.ts";
import { runTurn, useFakeClaude } from "./fixtures/nativeSessions.ts";

/**
 * Work items drive sessions (roadmap 12): reports back to the trackers (comment, status, time), workflow
 * suggestions, time from transcripts, and the agents' work-item tools, against fake GitHub / Plan.io servers.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-workitems-"));
let restore: () => void = () => {};
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let snap: Snapshot | null = null;
let fakes: FakeTrackers;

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
  restore = useFakeClaude(tmp);
  process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude-config");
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
  await client.call("integration.install", { hostId: "local" });
});

afterAll(async () => {
  ws?.close();
  await hub?.close();
  fakes.close();
  restore();
  delete process.env.CLAUDE_CONFIG_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("reporting back to trackers", () => {
  let projectId = "";
  let sessionId = "";
  let ghItem: WorkItem;
  let pioItem: WorkItem;
  let pioTracker = "";

  it("sets up a project with GitHub and Plan.io trackers and a session that worked on a bug", async () => {
    const gh = await client.call("trackers.addAccount", { kind: "github", baseUrl: fakes.githubUrl, token: "good-token" });
    const pio = await client.call("trackers.addAccount", { kind: "planio", baseUrl: fakes.planioUrl, token: "redmine-key" });
    const repoSrc = (await client.call("trackers.catalog", { accountId: gh.id })).sources[0]!;
    const project = await client.call("projects.createFromTracker", { accountId: gh.id, source: repoSrc });
    projectId = project.id;
    const hw = (await client.call("trackers.catalog", { accountId: pio.id })).sources.find((s) => s.name === "Hardware")!;
    pioTracker = (await client.call("trackers.link", { projectId, accountId: pio.id, source: hw, adoptName: false })).id;
    const items = (await client.call("workItems.list", { projectId })).items;
    ghItem = items.find((i) => i.ref === "#1" && i.trackerId === project.nameTrackerId)!;
    pioItem = items.find((i) => i.trackerId === pioTracker)!;

    const repo = path.join(tmp, "repo");
    fs.mkdirSync(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    const repoId = (await client.call("repos.add", { projectId, hostId: "local", path: repo, name: null })).id;
    sessionId = (await client.call("sessions.create", { repoId, agent: "claude" })).id;
    await client.call("workItems.associate", { item: ghItem, sessionId, repoId: null, note: null });
    await runTurn(client, sessionId, "fix it", () => snap?.sessions ?? []);
    // What Claude said, in its own session file (where projAI reads the agent's last reply from).
    const agentId = snap!.sessions.find((s) => s.id === sessionId)!.agentSessionId!;
    const real = fs.realpathSync(repo);
    const dir = path.join(process.env.CLAUDE_CONFIG_DIR!, "projects", real.replace(/[^a-zA-Z0-9]/g, "-"));
    fs.mkdirSync(dir, { recursive: true });
    const base = { isSidechain: false, sessionId: agentId, cwd: real, userType: "external", entrypoint: "cli", version: "2.1.332" };
    const lines = [
      { ...base, parentUuid: null, type: "user", uuid: "00000000-0000-4000-8000-000000000001", timestamp: "2026-11-24T10:00:00.000Z", message: { role: "user", content: "fix it" } },
      { ...base, parentUuid: "00000000-0000-4000-8000-000000000001", type: "assistant", uuid: "00000000-0000-4000-8000-000000000002", timestamp: "2026-11-24T10:00:05.000Z",
        message: { id: "m1", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: "Hello world" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } },
    ];
    fs.writeFileSync(path.join(dir, `${agentId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  });

  it("knows each tracker's statuses and guesses a workflow until you set one", async () => {
    const g = await client.call("trackers.statuses", { trackerId: ghItem.trackerId! });
    expect(g.statuses.map((s) => s.id)).toEqual(["open", "closed"]);
    expect(g).toMatchObject({ saved: false, workflow: { inProgressStatusId: null, doneStatusId: "closed" }, activities: [] });
    const p = await client.call("trackers.statuses", { trackerId: pioTracker });
    expect(p.workflow).toEqual({ inProgressStatusId: "2", doneStatusId: "3", timeActivityId: "9", roundMinutes: 15 });
    expect(p.activities).toEqual([
      { id: "8", name: "Design" },
      { id: "9", name: "Development" },
    ]);
    const saved = await client.call("trackers.setWorkflow", { trackerId: pioTracker, workflow: { ...p.workflow, timeActivityId: "8", roundMinutes: 30 } });
    expect(saved.workflow).toMatchObject({ timeActivityId: "8", roundMinutes: 30 });
  });

  it("drafts a report from the session: the agent's last reply, the time not logged yet, the suggested status", async () => {
    const d = await client.call("workItems.reportDraft", { item: ghItem, sessionId, completing: true });
    expect(d).toMatchObject({ summary: "Hello world", suggestedStatusId: "closed", canLogTime: false });
    expect(d.unloggedMs).toBeGreaterThan(0);
    expect(d.suggestedHours).toBe(0.25); // a short session rounds up to one 15-minute step
    expect((await client.call("workItems.reportDraft", { item: ghItem, sessionId, completing: false })).suggestedStatusId).toBeNull();
  });

  it("posts a comment and closes a GitHub issue; time is refused there (no time tracking)", async () => {
    const r = await client.call("workItems.report", { item: ghItem, sessionId, comment: "Fixed the login timeout.", statusId: "closed", hours: 1 });
    expect(r.done).toEqual(["Comment posted", "Status changed"]);
    expect(r.errors).toEqual(["1 h logged: GitHub has no time tracking: put the time in the comment instead"]);
    expect(fakes.state.githubComments).toEqual([{ issue: "octo/app#1", body: "Fixed the login timeout." }]);
    expect(fakes.state.issue1State).toBe("closed");
    // The association's copy follows.
    await until("closed chip", () => snap?.workItemLinks.find((l) => l.itemKey === ghItem.key)?.itemOpen === false);
  });

  it("moves a Plan.io issue, adds a note and logs time with the chosen activity", async () => {
    const link = await client.call("workItems.associate", { item: pioItem, sessionId, repoId: null, note: null });
    await client.call("workItems.setMain", { linkId: link.id });
    const r = await client.call("workItems.report", { item: pioItem, sessionId, comment: "Rail fixed with a bigger cap.\nDetails…", statusId: "3", hours: 0.5, activityId: "8", spentOn: "2026-11-24" });
    expect(r).toEqual({ done: ["Comment posted", "Status changed", "0.5 h logged"], errors: [] });
    expect(fakes.state.planioNotes).toEqual([{ issue: "501", notes: "Rail fixed with a bigger cap.\nDetails…" }]);
    expect(fakes.state.planioStatus["501"]).toBe(3);
    expect(fakes.state.timeEntries).toEqual([{ issue_id: 501, hours: 0.5, spent_on: "2026-11-24", comments: "Rail fixed with a bigger cap.", activity_id: 8 }]);
    const time = await client.call("workItems.time", { projectId, itemKey: pioItem.key });
    expect(time.loggedHours).toBe(0.5);
    expect(time.sessions).toEqual([expect.objectContaining({ sessionId, loggedHours: 0.5 })]);
    expect(time.byDay.length).toBe(1);
  });

  it("changes a board item's Status field", async () => {
    const board = (await client.call("trackers.catalog", { accountId: snap!.trackerAccounts[0]!.id })).sources.find((s) => s.kind === "github-board")!;
    const t = await client.call("trackers.link", { projectId, accountId: snap!.trackerAccounts[0]!.id, source: board, adoptName: false });
    const st = await client.call("trackers.statuses", { trackerId: t.id });
    expect(st.workflow).toMatchObject({ inProgressStatusId: "opt-prog", doneStatusId: "opt-done" });
    const item = (await client.call("workItems.list", { projectId })).items.find((i) => i.ref === "octo/lib#7")!;
    const r = await client.call("workItems.report", { item, sessionId: null, comment: null, statusId: "opt-done", hours: null });
    expect(r.errors).toEqual([]);
    expect(fakes.state.boardItemStatus.PVTI_a).toBe("Done");
    const draft = (await client.call("workItems.list", { projectId, refresh: true })).items.find((i) => i.ref === "draft")!;
    expect((await client.call("workItems.report", { item: draft, sessionId: null, comment: "hi", statusId: null, hours: null })).errors[0]).toMatch(/Draft items/);
  });

  it("keeps notes and time for the project's own items in projAI", async () => {
    const own = await client.call("workItems.create", { projectId, title: "Tidy the docs", description: null, kind: "task" });
    const r = await client.call("workItems.report", { item: own, sessionId: null, comment: "Done the intro.", statusId: "closed", hours: 0.25 });
    expect(r.errors).toEqual([]);
    // Wait for the snapshot with the change (pushes are debounced).
    const after = await until("the closed item", () => snap?.localWorkItems.find((i) => i.key === own.key && !i.open));
    expect(after!.description).toMatch(/Done the intro\.$/);
    expect((await client.call("workItems.time", { projectId, itemKey: own.key })).loggedHours).toBe(0.25);
  });
});

describe("the agents' work-item tools", () => {
  it("read, comment, move and log time on the session's main work item only", async () => {
    const f = await startFakeTrackers();
    const store = new Store(":memory:");
    const svc = new TrackerService(store, () => {}, () => {}, () => null);
    const acct = await svc.addAccount("planio", f.planioUrl, "redmine-key");
    const project = store.createProject("Bench");
    const hw = (await svc.catalog(acct.id)).find((s) => s.name === "Hardware")!;
    svc.link(project.id, acct.id, hw, false);
    const repo = store.addRepo({ projectId: project.id, hostId: "local", path: "/tmp/x", name: "x", kind: "folder" });
    const session = store.createSession({ projectId: project.id, repoId: repo.id, agent: "claude", title: "Rail" });
    expect((await svc.tool(session.id, "read_work_item", {})).text).toMatch(/no work item/);

    const item = (await svc.list(project.id)).items[0]!;
    svc.associate(item, { sessionId: session.id, repoId: null }, null);
    const read = await svc.tool(session.id, "read_work_item", {});
    expect(read.isError).toBe(false);
    expect(read.text).toContain("Rail droops under load (hardware #501)");
    expect(read.text).toContain("Statuses it can move to: New, In Progress, Resolved, Closed");

    expect(await svc.tool(session.id, "comment_on_work_item", { body: "Looking at the regulator." })).toEqual({ text: "Comment posted on hardware #501.", isError: false });
    expect(f.state.planioNotes.at(-1)).toEqual({ issue: "501", notes: "Looking at the regulator." });
    expect((await svc.tool(session.id, "set_work_item_status", { status: "nope" })).text).toMatch(/Choose one of: New, In Progress/);
    expect(await svc.tool(session.id, "set_work_item_status", { status: "in progress" })).toEqual({ text: 'hardware #501 is now "In Progress".', isError: false });
    expect(f.state.planioStatus["501"]).toBe(2);
    expect((await svc.tool(session.id, "log_time_on_work_item", { hours: 0.75, comment: "Measured the rail" })).isError).toBe(false);
    expect(f.state.timeEntries.at(-1)).toMatchObject({ issue_id: 501, hours: 0.75, comments: "Measured the rail" });
    expect((await svc.tool(session.id, "log_time_on_work_item", { hours: 99 })).isError).toBe(true);
    store.close();
    f.close();
  });
});
