import type { ProjectTracker, TrackerKind, TrackerSource, TrackerStatus, WorkItem } from "@projai/contracts";

/**
 * Read-only clients for GitHub (REST for repositories and issues, GraphQL for Projects boards) and Plan.io
 * (Redmine's REST API). They run on the hub, which holds the credentials.
 */

type Obj = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const clip = (s: string | null, n: number) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s);
const MAX_PAGES = 5;

export interface TrackerClient {
  /** Checks the credentials; returns who they belong to and a name for the account. */
  verify(): Promise<{ login: string; name: string }>;
  catalog(): Promise<TrackerSource[]>;
  /** The tracker's current name and identifiers (it may have been renamed), plus its work items. */
  items(t: ProjectTracker, includeClosed: boolean): Promise<{ source: TrackerSource; items: WorkItem[] }>;
  /** One item by its number (GitHub issue number / Plan.io issue id), or null if it isn't this tracker's. */
  item(t: ProjectTracker, number: number): Promise<WorkItem | null>;

  // Writes (roadmap 12). Each changes the tracker, so callers ask you first.
  statuses(t: ProjectTracker): Promise<TrackerStatus[]>;
  /** Plan.io time entry activities; GitHub has none. */
  activities(t: ProjectTracker): Promise<{ id: string; name: string; isDefault: boolean }[]>;
  comment(t: ProjectTracker, item: WorkItem, body: string): Promise<void>;
  setStatus(t: ProjectTracker, item: WorkItem, statusId: string): Promise<void>;
  /** Plan.io only. */
  logTime(t: ProjectTracker, item: WorkItem, e: { hours: number; spentOn: string; comment: string; activityId: string | null }): Promise<void>;
  readonly canLogTime: boolean;
}

/** The tracker's own id for an item: the part of its key after the tracker id. */
export const itemIdOf = (item: WorkItem) => item.key.slice(item.key.indexOf(":") + 1);

export class TrackerHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request(url: string, init: RequestInit, label: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw new Error(`Could not reach ${label} (${new URL(url).host}): ${err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : String(err)}`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let detail = "";
    try {
      const j = JSON.parse(body) as Obj;
      detail = str(j.message) ?? (Array.isArray(j.errors) ? (j.errors as unknown[]).map(String).join("; ") : "");
    } catch {
      /* not JSON */
    }
    const what =
      res.status === 401
        ? `${label} rejected the credentials (401)`
        : res.status === 403
          ? `${label} refused access (403)`
          : res.status === 404
            ? `${label} has nothing at that address, or the credentials can't see it (404)`
            : `${label} answered ${res.status}`;
    throw new TrackerHttpError(detail ? `${what}: ${detail}` : what, res.status);
  }
  // Some writes answer 204 / an empty body (Redmine's PUT).
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// ---- GitHub ---------------------------------------------------------------------

/** "https://github.example.com" (Enterprise) -> its API at /api/v3; api.github.com stays as is. */
export function githubApiBase(input: string | null): string {
  const u = (input?.trim() || "https://api.github.com").replace(/\/+$/, "");
  if (/^https?:\/\/api\.github\.com$/i.test(u) || /\/api\/v3$/i.test(u) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(u)) return u;
  if (/^https?:\/\/(www\.)?github\.com$/i.test(u)) return "https://api.github.com";
  return `${u}/api/v3`;
}
const githubGraphql = (api: string) => (/\/api\/v3$/i.test(api) ? api.replace(/\/api\/v3$/i, "/api/graphql") : `${api}/graphql`);

function kindFromLabels(labels: string[]): string | null {
  const l = labels.map((x) => x.toLowerCase());
  if (l.some((x) => x === "bug" || x.includes("bug"))) return "Bug";
  if (l.some((x) => x === "enhancement" || x.includes("feature"))) return "Feature";
  return null;
}

/** A stored token, or a way to get one when needed (the GitHub CLI's login). */
export type TokenSource = string | (() => Promise<string>);

export class GitHubClient implements TrackerClient {
  constructor(
    private api: string,
    private token: TokenSource,
  ) {}

  private async headers() {
    const token = typeof this.token === "string" ? this.token : await this.token();
    return {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "projAI",
    };
  }
  readonly canLogTime = false;

  private async get<T>(path: string): Promise<T> {
    return request(`${this.api}${path}`, { headers: await this.headers() }, "GitHub") as Promise<T>;
  }
  private async send<T>(method: string, path: string, body: unknown): Promise<T> {
    return request(
      `${this.api}${path}`,
      { method, headers: { ...(await this.headers()), "content-type": "application/json" }, body: JSON.stringify(body) },
      "GitHub",
    ) as Promise<T>;
  }

  /** The repository issue behind an item (board items name their repository in the ref). */
  private issueOf(t: ProjectTracker, item: WorkItem): { repo: string; number: string } {
    if (t.kind === "github-repo") return { repo: t.ref, number: itemIdOf(item) };
    const m = /^(.+\/.+)#(\d+)$/.exec(item.ref);
    if (!m) throw new Error("Draft items on a board aren't issues yet: convert it to an issue on GitHub first");
    return { repo: m[1]!, number: m[2]! };
  }

  private boardField: { id: string; options: TrackerStatus[] } | null = null;
  private async statusField(t: ProjectTracker) {
    if (this.boardField) return this.boardField;
    const d = await this.graphql<{ node: { field: { id: string; options: { id: string; name: string }[] } | null } | null }>(
      `query($id: ID!) { node(id: $id) { ... on ProjectV2 { field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name } } } } } }`,
      { id: t.ref },
    );
    const f = d.node?.field;
    if (!f) throw new Error("This board has no Status field");
    this.boardField = { id: f.id, options: f.options.map((o) => ({ id: o.id, name: o.name, closed: /^(done|closed|complete)/i.test(o.name) })) };
    return this.boardField;
  }

  async statuses(t: ProjectTracker): Promise<TrackerStatus[]> {
    if (t.kind === "github-board") return (await this.statusField(t)).options;
    return [
      { id: "open", name: "Open", closed: false },
      { id: "closed", name: "Closed", closed: true },
    ];
  }
  async activities() {
    return [];
  }
  async comment(t: ProjectTracker, item: WorkItem, body: string) {
    const { repo, number } = this.issueOf(t, item);
    await this.send("POST", `/repos/${repo}/issues/${number}/comments`, { body });
  }
  async setStatus(t: ProjectTracker, item: WorkItem, statusId: string) {
    if (t.kind === "github-board") {
      const field = await this.statusField(t);
      await this.graphql(
        `mutation($p: ID!, $i: ID!, $f: ID!, $o: String!) { updateProjectV2ItemFieldValue(input: { projectId: $p, itemId: $i, fieldId: $f, value: { singleSelectOptionId: $o } }) { projectV2Item { id } } }`,
        { p: t.ref, i: itemIdOf(item), f: field.id, o: statusId },
      );
      return;
    }
    const { repo, number } = this.issueOf(t, item);
    await this.send("PATCH", `/repos/${repo}/issues/${number}`, statusId === "closed" ? { state: "closed", state_reason: "completed" } : { state: "open" });
  }
  async logTime(): Promise<void> {
    throw new Error("GitHub has no time tracking");
  }
  private async graphql<T>(query: string, variables: Obj = {}): Promise<T> {
    const r = (await request(
      githubGraphql(this.api),
      { method: "POST", headers: { ...(await this.headers()), "content-type": "application/json" }, body: JSON.stringify({ query, variables }) },
      "GitHub",
    )) as { data?: T; errors?: { message: string }[] };
    if (r.errors?.length) throw new Error(`GitHub: ${r.errors.map((e) => e.message).join("; ")}`);
    return r.data as T;
  }

  async verify() {
    const u = await this.get<Obj>("/user");
    const login = str(u.login) ?? "unknown";
    const host = new URL(this.api).host;
    return { login, name: host === "api.github.com" ? `GitHub (${login})` : `GitHub ${host} (${login})` };
  }

  private repoSource(r: Obj): TrackerSource {
    const full = str(r.full_name) ?? "";
    return { kind: "github-repo", ref: full, name: str(r.name) ?? full, parentName: str((r.owner as Obj | undefined)?.login), identifier: full, url: str(r.html_url) ?? "" };
  }

  async catalog(): Promise<TrackerSource[]> {
    const repos: TrackerSource[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const list = await this.get<Obj[]>(`/user/repos?per_page=100&sort=updated&page=${page}`);
      repos.push(...list.filter((r) => r.has_issues !== false).map((r) => this.repoSource(r)));
      if (list.length < 100) break;
    }
    // Boards need a token that can read projects; without it, repositories still list.
    const boards = await this.boards().catch(() => [] as TrackerSource[]);
    return [...repos, ...boards];
  }

  private async boards(): Promise<TrackerSource[]> {
    const fields = "nodes { id title number url closed }";
    const d = await this.graphql<{
      viewer: { login: string; projectsV2: { nodes: Obj[] }; organizations: { nodes: { login: string; projectsV2: { nodes: Obj[] } }[] } };
    }>(`query { viewer { login projectsV2(first: 50) { ${fields} } organizations(first: 30) { nodes { login projectsV2(first: 50) { ${fields} } } } } }`);
    const owners = [{ login: d.viewer.login, nodes: d.viewer.projectsV2.nodes }, ...d.viewer.organizations.nodes.map((o) => ({ login: o.login, nodes: o.projectsV2.nodes }))];
    return owners.flatMap((o) =>
      o.nodes
        .filter((n) => n && n.closed !== true)
        .map((n) => ({
          kind: "github-board" as const,
          ref: String(n.id),
          name: str(n.title) ?? "Untitled board",
          parentName: o.login,
          identifier: `${o.login} #${String(n.number)}`,
          url: str(n.url) ?? "",
        })),
    );
  }

  private issueItem(t: ProjectTracker, i: Obj): WorkItem {
    const labels = (Array.isArray(i.labels) ? (i.labels as Obj[]) : []).map((l) => str(l.name) ?? "").filter(Boolean);
    const open = i.state === "open";
    return {
      key: `${t.id}:${String(i.number)}`,
      projectId: t.projectId,
      trackerId: t.id,
      ref: `#${String(i.number)}`,
      title: str(i.title) ?? "",
      kind: kindFromLabels(labels),
      status: open ? "Open" : "Closed",
      open,
      labels,
      assignee: str((i.assignee as Obj | null)?.login),
      url: str(i.html_url),
      repository: null,
      description: clip(str(i.body), 4000),
      updatedAt: str(i.updated_at),
    };
  }

  async items(t: ProjectTracker, includeClosed: boolean) {
    if (t.kind === "github-board") return this.boardItems(t, includeClosed);
    const repo = await this.get<Obj>(`/repos/${t.ref}`);
    const items: WorkItem[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const list = await this.get<Obj[]>(`/repos/${t.ref}/issues?state=${includeClosed ? "all" : "open"}&per_page=100&page=${page}`);
      // The issues endpoint includes pull requests; those aren't work items.
      items.push(...list.filter((i) => !i.pull_request).map((i) => this.issueItem(t, i)));
      if (list.length < 100) break;
    }
    return { source: this.repoSource(repo), items };
  }

  async item(t: ProjectTracker, number: number) {
    if (t.kind === "github-board") {
      const { items } = await this.boardItems(t, true);
      return items.find((i) => i.ref.endsWith(`#${number}`)) ?? null;
    }
    const i = await this.get<Obj>(`/repos/${t.ref}/issues/${number}`).catch((e: unknown) => {
      if (e instanceof TrackerHttpError && e.status === 404) return null;
      throw e;
    });
    return i && !i.pull_request ? this.issueItem(t, i) : null;
  }

  private async boardItems(t: ProjectTracker, includeClosed: boolean) {
    const content = `
      ... on Issue { number title url state body updatedAt repository { nameWithOwner } labels(first: 10) { nodes { name } } assignees(first: 1) { nodes { login } } }
      ... on PullRequest { number title url state updatedAt repository { nameWithOwner } }
      ... on DraftIssue { title body updatedAt }`;
    const d = await this.graphql<{ node: { title: string; url: string; number: number; owner: { login: string }; items: { nodes: Obj[] } } | null }>(
      `query($id: ID!) { node(id: $id) { ... on ProjectV2 { title url number owner { ... on User { login } ... on Organization { login } }
        items(first: 100) { nodes { id type fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } } content { ${content} } } } } } }`,
      { id: t.ref },
    );
    if (!d.node) throw new Error("GitHub: that Projects board no longer exists, or the token can't read it");
    const items: WorkItem[] = [];
    for (const n of d.node.items.nodes) {
      const c = (n.content ?? {}) as Obj;
      if (n.type === "PULL_REQUEST") continue;
      const draft = n.type === "DRAFT_ISSUE";
      const open = draft || c.state === "OPEN";
      if (!open && !includeClosed) continue;
      const labels = ((c.labels as { nodes?: Obj[] } | undefined)?.nodes ?? []).map((l) => str(l.name) ?? "").filter(Boolean);
      const repo = str((c.repository as Obj | undefined)?.nameWithOwner);
      items.push({
        key: `${t.id}:${String(n.id)}`,
        projectId: t.projectId,
        trackerId: t.id,
        ref: draft ? "draft" : `${repo ?? ""}#${String(c.number)}`,
        title: str(c.title) ?? "",
        kind: kindFromLabels(labels),
        status: str((n.fieldValueByName as Obj | null)?.name) ?? (open ? "No status" : "Closed"),
        open,
        labels,
        assignee: str(((c.assignees as { nodes?: Obj[] } | undefined)?.nodes ?? [])[0]?.login),
        url: str(c.url),
        repository: repo,
        description: clip(str(c.body), 4000),
        updatedAt: str(c.updatedAt),
      });
    }
    const owner = d.node.owner?.login ?? t.parentName ?? "";
    return {
      source: { kind: "github-board" as const, ref: t.ref, name: d.node.title, parentName: owner || null, identifier: `${owner} #${d.node.number}`, url: d.node.url },
      items,
    };
  }
}

// ---- Plan.io (Redmine) ----------------------------------------------------------------

export function planioBase(input: string | null): string {
  const u = (input ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]+/i.test(u)) throw new Error("Enter your Plan.io address, e.g. https://yourcompany.plan.io");
  return u;
}

export class PlanioClient implements TrackerClient {
  constructor(
    private base: string,
    private key: string,
  ) {}

  readonly canLogTime = true;

  private get<T>(path: string): Promise<T> {
    return request(`${this.base}${path}`, { headers: { "x-redmine-api-key": this.key, accept: "application/json" } }, "Plan.io") as Promise<T>;
  }
  private send<T>(method: string, path: string, body: unknown): Promise<T> {
    return request(
      `${this.base}${path}`,
      { method, headers: { "x-redmine-api-key": this.key, accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(body) },
      "Plan.io",
    ) as Promise<T>;
  }

  async statuses(): Promise<TrackerStatus[]> {
    const r = await this.get<{ issue_statuses: Obj[] }>("/issue_statuses.json");
    return r.issue_statuses.map((s) => ({ id: String(s.id), name: str(s.name) ?? String(s.id), closed: s.is_closed === true }));
  }
  async activities() {
    const r = await this.get<{ time_entry_activities: Obj[] }>("/enumerations/time_entry_activities.json");
    return r.time_entry_activities.map((a) => ({ id: String(a.id), name: str(a.name) ?? String(a.id), isDefault: a.is_default === true }));
  }
  async comment(_t: ProjectTracker, item: WorkItem, body: string) {
    await this.send("PUT", `/issues/${itemIdOf(item)}.json`, { issue: { notes: body } });
  }
  async setStatus(_t: ProjectTracker, item: WorkItem, statusId: string) {
    await this.send("PUT", `/issues/${itemIdOf(item)}.json`, { issue: { status_id: Number(statusId) } });
  }
  async logTime(_t: ProjectTracker, item: WorkItem, e: { hours: number; spentOn: string; comment: string; activityId: string | null }) {
    await this.send("POST", "/time_entries.json", {
      time_entry: { issue_id: Number(itemIdOf(item)), hours: e.hours, spent_on: e.spentOn, comments: e.comment.slice(0, 1000), ...(e.activityId ? { activity_id: Number(e.activityId) } : {}) },
    });
  }

  async verify() {
    const r = await this.get<{ user: Obj }>("/users/current.json");
    const login = str(r.user.login) ?? "unknown";
    return { login, name: `Plan.io ${new URL(this.base).host} (${login})` };
  }

  private source(p: Obj): TrackerSource {
    const identifier = str(p.identifier) ?? String(p.id);
    return {
      kind: "planio-project",
      ref: String(p.id),
      name: str(p.name) ?? identifier,
      parentName: str((p.parent as Obj | undefined)?.name),
      identifier,
      url: `${this.base}/projects/${identifier}`,
    };
  }

  async catalog(): Promise<TrackerSource[]> {
    const out: TrackerSource[] = [];
    for (let offset = 0, page = 0; page < MAX_PAGES * 2; page++, offset += 100) {
      const r = await this.get<{ projects: Obj[]; total_count?: number }>(`/projects.json?limit=100&offset=${offset}`);
      out.push(...r.projects.map((p) => this.source(p)));
      if (r.projects.length < 100 || (r.total_count !== undefined && offset + 100 >= r.total_count)) break;
    }
    return out;
  }

  private issueItem(t: ProjectTracker, i: Obj, open: boolean): WorkItem {
    const status = i.status as Obj | undefined;
    const isOpen = typeof status?.is_closed === "boolean" ? !status.is_closed : open;
    return {
      key: `${t.id}:${String(i.id)}`,
      projectId: t.projectId,
      trackerId: t.id,
      ref: `#${String(i.id)}`,
      title: str(i.subject) ?? "",
      kind: str((i.tracker as Obj | undefined)?.name),
      status: str(status?.name) ?? (isOpen ? "Open" : "Closed"),
      open: isOpen,
      labels: [str((i.priority as Obj | undefined)?.name), str((i.category as Obj | undefined)?.name)].filter((x): x is string => !!x),
      assignee: str((i.assigned_to as Obj | undefined)?.name),
      url: `${this.base}/issues/${String(i.id)}`,
      repository: null,
      description: clip(str(i.description), 4000),
      updatedAt: str(i.updated_on),
    };
  }

  private async issues(t: ProjectTracker, statusId: "open" | "closed"): Promise<WorkItem[]> {
    const out: WorkItem[] = [];
    for (let offset = 0, page = 0; page < MAX_PAGES; page++, offset += 100) {
      // Subprojects are projAI projects of their own, so their issues are left out here.
      const r = await this.get<{ issues: Obj[]; total_count?: number }>(
        `/issues.json?project_id=${encodeURIComponent(t.ref)}&subproject_id=!*&status_id=${statusId}&sort=updated_on:desc&limit=100&offset=${offset}`,
      );
      out.push(...r.issues.map((i) => this.issueItem(t, i, statusId === "open")));
      if (r.issues.length < 100 || (r.total_count !== undefined && offset + 100 >= r.total_count)) break;
    }
    return out;
  }

  async items(t: ProjectTracker, includeClosed: boolean) {
    const project = await this.get<{ project: Obj }>(`/projects/${encodeURIComponent(t.ref)}.json`);
    const items = [...(await this.issues(t, "open")), ...(includeClosed ? await this.issues(t, "closed") : [])];
    return { source: this.source(project.project), items };
  }

  async item(t: ProjectTracker, number: number) {
    const r = await this.get<{ issue: Obj }>(`/issues/${number}.json`).catch((e: unknown) => {
      if (e instanceof TrackerHttpError && e.status === 404) return null;
      throw e;
    });
    if (!r) return null;
    // It has to belong to this project.
    if (String((r.issue.project as Obj | undefined)?.id) !== t.ref) return null;
    return this.issueItem(t, r.issue, true);
  }
}

export function trackerClient(kind: TrackerKind, baseUrl: string, secret: TokenSource): TrackerClient {
  if (kind === "github") return new GitHubClient(baseUrl, secret);
  if (typeof secret !== "string") throw new Error("Plan.io needs an API key");
  return new PlanioClient(baseUrl, secret);
}
