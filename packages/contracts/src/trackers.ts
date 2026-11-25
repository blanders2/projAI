import { z } from "zod";

/**
 * Trackers: GitHub (a repository's issues, or a Projects board) and Plan.io (a project's issues), attached to
 * projAI projects. Read-only for now (roadmap 11). Accounts hold the credentials, which stay on the hub.
 */

export const TrackerKind = z.enum(["github", "planio"]);
export type TrackerKind = z.infer<typeof TrackerKind>;

/** A connected tracker account. The token / API key is stored on the hub and never sent to clients. */
export const TrackerAccount = z.object({
  id: z.string(),
  kind: TrackerKind,
  /** e.g. "GitHub (octocat)" or "Plan.io (acme)" */
  name: z.string(),
  /** GitHub: API base (https://api.github.com, or GitHub Enterprise's). Plan.io: the site, e.g. https://acme.plan.io */
  baseUrl: z.string(),
  /** Who the credentials belong to, as the tracker reported it. */
  login: z.string().nullable(),
  createdAt: z.string(),
});
export type TrackerAccount = z.infer<typeof TrackerAccount>;

export const TrackerSourceKind = z.enum(["github-repo", "github-board", "planio-project"]);
export type TrackerSourceKind = z.infer<typeof TrackerSourceKind>;

/** Something a project can be attached to, as listed by an account's picker. */
export const TrackerSource = z.object({
  kind: TrackerSourceKind,
  /** github-repo: "owner/repo"; github-board: the board's node id; planio-project: the numeric project id. */
  ref: z.string(),
  name: z.string(),
  /** Plan.io: parent project's name; GitHub board: its owner. */
  parentName: z.string().nullable(),
  /** Shown next to the name: `owner/repo`, the board's "owner #3", or the Plan.io identifier. */
  identifier: z.string(),
  url: z.string(),
});
export type TrackerSource = z.infer<typeof TrackerSource>;

/** A tracker attached to a project. */
export const ProjectTracker = TrackerSource.extend({
  id: z.string(),
  projectId: z.string(),
  accountId: z.string(),
  createdAt: z.string(),
});
export type ProjectTracker = z.infer<typeof ProjectTracker>;

/**
 * A bug, feature request or task: from a tracker (`trackerId` set) or the project's own (`trackerId` null).
 * `key` is stable and unique across trackers: `<trackerId>:<id>` or `local:<uuid>`.
 */
export const WorkItem = z.object({
  key: z.string(),
  projectId: z.string(),
  trackerId: z.string().nullable(),
  /** How people refer to it: "#123", "owner/repo#123", "draft", "local". */
  ref: z.string(),
  title: z.string(),
  /** Bug, Feature, Task (Plan.io tracker, a local item's kind, or null). */
  kind: z.string().nullable(),
  status: z.string(),
  open: z.boolean(),
  labels: z.array(z.string()),
  assignee: z.string().nullable(),
  url: z.string().nullable(),
  /** Board items: the repository the issue belongs to. */
  repository: z.string().nullable(),
  description: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type WorkItem = z.infer<typeof WorkItem>;

export const LocalItemKind = z.enum(["bug", "feature", "task"]);
export type LocalItemKind = z.infer<typeof LocalItemKind>;

/**
 * A session or repository instance associated with a work item. Keeps a copy of the item's ref, title, status and
 * link, refreshed whenever the item is listed, so chips render without asking the tracker.
 */
export const WorkItemLink = z.object({
  id: z.string(),
  projectId: z.string(),
  itemKey: z.string(),
  itemRef: z.string(),
  itemTitle: z.string(),
  itemStatus: z.string(),
  itemOpen: z.boolean(),
  itemUrl: z.string().nullable(),
  sessionId: z.string().nullable(),
  repoId: z.string().nullable(),
  /** Sessions: the main work item, which time and status changes go to later. One per session. */
  main: z.boolean(),
  note: z.string().nullable(),
  /** Repository instances: the branch checked out when it was associated. */
  branchAtLink: z.string().nullable(),
  createdAt: z.string(),
});
export type WorkItemLink = z.infer<typeof WorkItemLink>;

/**
 * Finds the work item a pasted reference means, among a project's trackers: a GitHub issue URL, a Plan.io issue
 * URL, `#123`, `owner/repo#123`. Returns the tracker and the issue number, or null.
 */
export function parseItemReference(
  text: string,
  trackers: readonly Pick<ProjectTracker, "id" | "kind" | "ref" | "url">[],
): { trackerId: string; number: number } | null {
  const t = text.trim();
  const gh = /github\.com\/([^/\s]+\/[^/\s#?]+)\/(?:issues|pull)\/(\d+)/i.exec(t) ?? /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(t);
  if (gh) {
    const repo = gh[1]!.toLowerCase();
    const tr = trackers.find((x) => x.kind === "github-repo" && x.ref.toLowerCase() === repo) ?? trackers.find((x) => x.kind === "github-board");
    return tr ? { trackerId: tr.id, number: Number(gh[2]) } : null;
  }
  const planio = /^(https?:\/\/[^/\s]+)\/issues\/(\d+)/i.exec(t);
  if (planio) {
    const origin = planio[1]!.toLowerCase();
    const tr = trackers.find((x) => x.kind === "planio-project" && x.url.toLowerCase().startsWith(origin));
    return tr ? { trackerId: tr.id, number: Number(planio[2]) } : null;
  }
  const bare = /^#?(\d+)$/.exec(t);
  if (bare) {
    // A bare number only makes sense with one numbered tracker.
    const numbered = trackers.filter((x) => x.kind !== "github-board");
    return numbered.length === 1 ? { trackerId: numbered[0]!.id, number: Number(bare[1]) } : null;
  }
  return null;
}
