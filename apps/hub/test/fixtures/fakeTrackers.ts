import http from "node:http";

/**
 * Small fake GitHub and Plan.io servers that answer like the real APIs for what projAI uses: REST (issues,
 * comments, state), GraphQL for Projects boards (items, Status field, status changes), and Redmine's JSON API
 * (projects, issues, statuses, notes, time entries). They record writes so tests can check them.
 */
export interface FakeTrackers {
  githubUrl: string;
  planioUrl: string;
  state: {
    repoName: string;
    issue3Title: string;
    issue1State: "open" | "closed";
    boardItemStatus: Record<string, string>;
    githubComments: { issue: string; body: string }[];
    planioNotes: { issue: string; notes: string }[];
    planioStatus: Record<string, number>;
    timeEntries: Record<string, unknown>[];
  };
  close(): void;
}

const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));

export async function startFakeTrackers(): Promise<FakeTrackers> {
  const state: FakeTrackers["state"] = {
    repoName: "app",
    issue3Title: "Crash on start",
    issue1State: "open",
    boardItemStatus: { PVTI_a: "In progress" },
    githubComments: [],
    planioNotes: [],
    planioStatus: { "501": 1 },
    timeEntries: [],
  };
  const issue = (n: number, title: string, labels: string[] = [], extra: object = {}) => ({
    number: n, title, state: "open", body: `body ${n}`, html_url: `https://github.com/octo/app/issues/${n}`,
    labels: labels.map((name) => ({ name })), assignee: { login: "octo" }, updated_at: "2026-11-20T00:00:00Z", ...extra,
  });
  const boardOptions = [{ id: "opt-todo", name: "Todo" }, { id: "opt-prog", name: "In progress" }, { id: "opt-done", name: "Done" }];

  const github = http.createServer((req, res) => {
    const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.headers.authorization !== "Bearer good-token") return send(401, { message: "Bad credentials" });
    const url = new URL(req.url ?? "/", "http://x");
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const json = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      const issue1 = () => issue(1, "Login fails", ["bug"], { state: state.issue1State });
      if (url.pathname === "/user") return send(200, { login: "octo" });
      if (url.pathname === "/user/repos") return send(200, [{ full_name: "octo/app", name: state.repoName, owner: { login: "octo" }, html_url: "https://github.com/octo/app", has_issues: true }]);
      if (url.pathname === "/repos/octo/app") return send(200, { full_name: "octo/app", name: state.repoName, owner: { login: "octo" }, html_url: "https://github.com/octo/app" });
      if (url.pathname === "/repos/octo/app/issues")
        return send(200, [issue1(), issue(2, "A pull request", [], { pull_request: {} }), issue(3, state.issue3Title, ["enhancement"])].filter((i) => url.searchParams.get("state") === "all" || i.state === "open"));
      const comment = /^\/repos\/(.+\/.+)\/issues\/(\d+)\/comments$/.exec(url.pathname);
      if (comment && req.method === "POST") {
        state.githubComments.push({ issue: `${comment[1]}#${comment[2]}`, body: String(json.body) });
        return send(201, { id: 1 });
      }
      if (url.pathname === "/repos/octo/app/issues/1") {
        if (req.method === "PATCH") state.issue1State = json.state === "closed" ? "closed" : "open";
        return send(200, issue1());
      }
      if (url.pathname.startsWith("/repos/octo/app/issues/")) return send(404, { message: "Not Found" });
      if (url.pathname === "/graphql") {
        const { query, variables } = json as { query: string; variables: Record<string, string> };
        if (query.includes("viewer"))
          return send(200, { data: { viewer: { login: "octo", projectsV2: { nodes: [{ id: "PVT_1", title: "Roadmap", number: 3, url: "https://github.com/users/octo/projects/3", closed: false }] }, organizations: { nodes: [] } } } });
        if (query.includes("field(name:")) return send(200, { data: { node: { field: { id: "fld-status", options: boardOptions } } } });
        if (query.includes("updateProjectV2ItemFieldValue")) {
          state.boardItemStatus[variables.i!] = boardOptions.find((o) => o.id === variables.o)!.name;
          return send(200, { data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: variables.i } } } });
        }
        return send(200, {
          data: {
            node: {
              title: "Roadmap", url: "https://github.com/users/octo/projects/3", number: 3, owner: { login: "octo" },
              items: { nodes: [
                { id: "PVTI_a", type: "ISSUE", fieldValueByName: { name: state.boardItemStatus.PVTI_a }, content: { number: 7, title: "Board issue", url: "u", state: "OPEN", repository: { nameWithOwner: "octo/lib" }, labels: { nodes: [] }, assignees: { nodes: [] } } },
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

  const planioStatuses = [{ id: 1, name: "New", is_closed: false }, { id: 2, name: "In Progress", is_closed: false }, { id: 3, name: "Resolved", is_closed: false }, { id: 5, name: "Closed", is_closed: true }];
  const planio = http.createServer((req, res) => {
    const send = (status: number, body?: unknown) =>
      body === undefined ? res.writeHead(status).end() : res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.headers["x-redmine-api-key"] !== "redmine-key") return send(401, {});
    const url = new URL(req.url ?? "/", "http://x");
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const json = body ? (JSON.parse(body) as Record<string, Record<string, unknown>>) : {};
      const hw = { id: 2, name: "Hardware", identifier: "hardware", parent: { id: 1, name: "Power board" } };
      const st = () => planioStatuses.find((s) => s.id === state.planioStatus["501"])!;
      const issue501 = () => ({ id: 501, subject: "Rail droops under load", tracker: { name: "Bug" }, status: { name: st().name, is_closed: st().is_closed }, priority: { name: "High" }, assigned_to: { name: "Sam" }, project: { id: 2 }, updated_on: "2026-11-21T00:00:00Z" });
      if (url.pathname === "/users/current.json") return send(200, { user: { login: "me" } });
      if (url.pathname === "/projects.json") return send(200, { projects: [{ id: 1, name: "Power board", identifier: "power" }, hw], total_count: 2 });
      if (url.pathname === "/projects/2.json") return send(200, { project: hw });
      if (url.pathname === "/issue_statuses.json") return send(200, { issue_statuses: planioStatuses });
      if (url.pathname === "/enumerations/time_entry_activities.json")
        return send(200, { time_entry_activities: [{ id: 8, name: "Design", is_default: false }, { id: 9, name: "Development", is_default: true }] });
      if (url.pathname === "/issues.json") {
        if (url.searchParams.get("project_id") !== "2" || url.searchParams.get("subproject_id") !== "!*") return send(400, {});
        const open = url.searchParams.get("status_id") === "open";
        const list = [issue501()].filter((i) => (open ? !i.status.is_closed : i.status.is_closed));
        return send(200, { issues: list, total_count: list.length });
      }
      if (url.pathname === "/issues/501.json") {
        if (req.method === "PUT") {
          const i = json.issue ?? {};
          if (typeof i.notes === "string") state.planioNotes.push({ issue: "501", notes: i.notes });
          if (typeof i.status_id === "number") state.planioStatus["501"] = i.status_id;
          return send(204);
        }
        return send(200, { issue: issue501() });
      }
      if (url.pathname === "/time_entries.json" && req.method === "POST") {
        state.timeEntries.push(json.time_entry!);
        return send(201, { time_entry: { id: state.timeEntries.length } });
      }
      send(404, {});
    });
  });

  const gp = await listen(github);
  const pp = await listen(planio);
  return {
    githubUrl: `http://127.0.0.1:${gp}`,
    planioUrl: `http://127.0.0.1:${pp}`,
    state,
    close: () => {
      github.close();
      planio.close();
    },
  };
}
