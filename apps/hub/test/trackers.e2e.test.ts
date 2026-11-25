import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/**
 * Trackers end to end: a real hub with its real GitHub and Plan.io clients, talking to small fake servers that
 * answer like the real APIs (REST, GraphQL for boards, Redmine's JSON API).
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-trackers-"));
const fakeAgent = fileURLToPath(new URL("./fixtures/fake-agent.mjs", import.meta.url));
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let snap: Snapshot | null = null;

// ---- fake GitHub --------------------------------------------------------------
let repoName = "app";
let issue3Title = "Crash on start";
const issue = (n: number, title: string, labels: string[] = [], extra: object = {}) => ({
  number: n, title, state: "open", body: `body ${n}`, html_url: `https://github.com/octo/app/issues/${n}`,
  labels: labels.map((name) => ({ name })), assignee: { login: "octo" }, updated_at: "2026-11-20T00:00:00Z", ...extra,
});
const github = http.createServer((req, res) => {
  const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (req.headers.authorization !== "Bearer good-token") return send(401, { message: "Bad credentials" });
  const url = new URL(req.url ?? "/", "http://x");
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (url.pathname === "/user") return send(200, { login: "octo" });
    if (url.pathname === "/user/repos") return send(200, [{ full_name: "octo/app", name: repoName, owner: { login: "octo" }, html_url: "https://github.com/octo/app", has_issues: true }]);
    if (url.pathname === "/repos/octo/app") return send(200, { full_name: "octo/app", name: repoName, owner: { login: "octo" }, html_url: "https://github.com/octo/app" });
    if (url.pathname === "/repos/octo/app/issues")
      return send(200, [issue(1, "Login fails", ["bug"]), issue(2, "A pull request", [], { pull_request: {} }), issue(3, issue3Title, ["enhancement"])]);
    if (url.pathname === "/repos/octo/app/issues/1") return send(200, issue(1, "Login fails", ["bug"]));
    if (url.pathname.startsWith("/repos/octo/app/issues/")) return send(404, { message: "Not Found" });
    if (url.pathname === "/graphql") {
      const q = (JSON.parse(body) as { query: string }).query;
      if (q.includes("viewer"))
        return send(200, { data: { viewer: { login: "octo", projectsV2: { nodes: [{ id: "PVT_1", title: "Roadmap", number: 3, url: "https://github.com/users/octo/projects/3", closed: false }] }, organizations: { nodes: [] } } } });
      return send(200, {
        data: {
          node: {
            title: "Roadmap", url: "https://github.com/users/octo/projects/3", number: 3, owner: { login: "octo" },
            items: { nodes: [
              { id: "PVTI_a", type: "ISSUE", fieldValueByName: { name: "In progress" }, content: { number: 7, title: "Board issue", url: "u", state: "OPEN", repository: { nameWithOwner: "octo/lib" }, labels: { nodes: [] }, assignees: { nodes: [] } } },
              { id: "PVTI_b", type: "DRAFT_ISSUE", fieldValueByName: null, content: { title: "An idea", body: "" } },
              { id: "PVTI_c", type: "ISSUE", fieldValueByName: { name: "Done" }, content: { number: 8, title: "Old", url: "u", state: "CLOSED", repository: { nameWithOwner: "octo/lib" } } },
            ] },
          },
        },
      });
    }
    send(404, { message: "Not Found" });
  });
});

// ---- fake Plan.io (Redmine) -------------------------------------------------------
const planio = http.createServer((req, res) => {
  const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (req.headers["x-redmine-api-key"] !== "redmine-key") return send(401, {});
  const url = new URL(req.url ?? "/", "http://x");
  const hw = { id: 2, name: "Hardware", identifier: "hardware", parent: { id: 1, name: "Power board" } };
  if (url.pathname === "/users/current.json") return send(200, { user: { login: "me" } });
  if (url.pathname === "/projects.json") return send(200, { projects: [{ id: 1, name: "Power board", identifier: "power" }, hw], total_count: 2 });
  if (url.pathname === "/projects/2.json") return send(200, { project: hw });
  if (url.pathname === "/issues.json") {
    expect(url.searchParams.get("project_id")).toBe("2");
    expect(url.searchParams.get("subproject_id")).toBe("!*");
    const open = url.searchParams.get("status_id") === "open";
    return send(200, {
      issues: open ? [{ id: 501, subject: "Rail droops under load", tracker: { name: "Bug" }, status: { name: "New", is_closed: false }, priority: { name: "High" }, assigned_to: { name: "Sam" }, project: { id: 2 }, updated_on: "2026-11-21T00:00:00Z" }] : [],
      total_count: open ? 1 : 0,
    });
  }
  if (url.pathname === "/issues/501.json") return send(200, { issue: { id: 501, subject: "Rail droops under load", tracker: { name: "Bug" }, status: { name: "New" }, project: { id: 2 } } });
  send(404, {});
});

const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));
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
  githubUrl = `http://127.0.0.1:${await listen(github)}`;
  planioUrl = `http://127.0.0.1:${await listen(planio)}`;
  process.env.PROJAI_AGENT_GEMINI = JSON.stringify([process.execPath, fakeAgent]);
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
});

afterAll(async () => {
  ws?.close();
  await hub?.close();
  github.close();
  planio.close();
  delete process.env.PROJAI_AGENT_GEMINI;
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
    repoName = "app-renamed";
    await client.call("workItems.list", { projectId, refresh: true });
    await until("rename", () => snap?.projects.find((x) => x.id === projectId)?.name === "app-renamed");
  });

  it("finds an issue from a pasted URL or #number", async () => {
    expect((await client.call("workItems.resolve", { projectId, text: "https://github.com/octo/app/issues/1" })).title).toBe("Login fails");
    expect((await client.call("workItems.resolve", { projectId, text: "#1" })).key).toBe(`${trackerId}:1`);
    await expect(client.call("workItems.resolve", { projectId, text: "#99" })).rejects.toThrow(/isn't an issue of octo\/app/);
    await expect(client.call("workItems.resolve", { projectId, text: "hello" })).rejects.toThrow(/Not an issue/);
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
    await until("branch", () => snap?.repoStatuses.find((s) => s.repoId === repoId)?.git);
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
    issue3Title = "Crash on start (renamed)";
    await client.call("workItems.list", { projectId, refresh: true });
    await until("link title", () => snap?.workItemLinks.find((l) => l.id === second.id)?.itemTitle === "Crash on start (renamed)");

    // Removing the main association makes the other one main.
    await client.call("workItems.dissociate", { linkId: second.id });
    await until("main back", () => snap?.workItemLinks.find((l) => l.id === first.id)?.main);
  });

  it("keeps the project's own work items, and captures one from a session", async () => {
    const local = await client.call("workItems.create", { projectId, title: "Write the README", description: null, kind: "task" });
    expect(local).toMatchObject({ trackerId: null, ref: "local", kind: "Task", open: true });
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
    await expect(client.call("workItems.update", { key: `${trackerId}:1`, open: false })).rejects.toThrow(/own work items/);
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
