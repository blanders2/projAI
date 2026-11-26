import { z } from "zod";
import { TrackerAuth } from "./githubAuth.ts";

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
  /** A stored token, or the GitHub CLI's login on the hub computer (asked for each time, never stored). */
  auth: TrackerAuth,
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

/** A status a work item can be moved to on its tracker. GitHub repositories: open / closed. */
export const TrackerStatus = z.object({ id: z.string(), name: z.string(), closed: z.boolean() });
export type TrackerStatus = z.infer<typeof TrackerStatus>;

/**
 * How projAI moves a tracker's items along, set per tracker: which status means "in progress" (suggested when a
 * session starts on an item) and "done" (suggested when you complete it), and how time is logged (Plan.io).
 */
export const TrackerWorkflow = z.object({
  inProgressStatusId: z.string().nullable(),
  doneStatusId: z.string().nullable(),
  /** Plan.io time entry activity; null = the site's default. */
  timeActivityId: z.string().nullable(),
  /** Logged time is rounded up to this many minutes. */
  roundMinutes: z.number().int().min(1).max(240),
});
export type TrackerWorkflow = z.infer<typeof TrackerWorkflow>;

/** A tracker attached to a project. */
export const ProjectTracker = TrackerSource.extend({
  id: z.string(),
  projectId: z.string(),
  accountId: z.string(),
  /** Null until you set it (Settings for the tracker); suggestions use sensible guesses meanwhile. */
  workflow: TrackerWorkflow.nullable(),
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

/** Time spent in a session, from its transcript. */
export interface SessionTime {
  /** The agent working: from each message you send to the end of that turn. */
  agentMs: number;
  /** You reviewing and replying: from a turn's end to your next message, each gap capped (so a break isn't counted). */
  youMs: number;
  /** Both, per calendar day (local date of the hub, YYYY-MM-DD). */
  byDay: Record<string, { agentMs: number; youMs: number }>;
}

/** A gap longer than this between a reply and your next message counts as this much (reading, thinking). */
export const ATTENTION_CAP_MS = 15 * 60_000;

/**
 * Agent and your time in a session, from its events' timestamps: each user message starts a turn that its
 * turn_end (or an error) closes; the time between a turn ending and your next message is yours, capped.
 */
export function sessionTime(events: readonly { ts: string; event: { kind: string } }[], day: (ts: string) => string = (t) => t.slice(0, 10)): SessionTime {
  const out: SessionTime = { agentMs: 0, youMs: 0, byDay: {} };
  const add = (ts: string, k: "agentMs" | "youMs", ms: number) => {
    if (!(ms > 0)) return;
    out[k] += ms;
    const d = (out.byDay[day(ts)] ??= { agentMs: 0, youMs: 0 });
    d[k] += ms;
  };
  let turnStart: number | null = null;
  let lastEnd: number | null = null;
  for (const e of events) {
    const t = Date.parse(e.ts);
    if (!Number.isFinite(t)) continue;
    if (e.event.kind === "user") {
      if (lastEnd !== null) add(e.ts, "youMs", Math.min(t - lastEnd, ATTENTION_CAP_MS));
      turnStart = t;
      lastEnd = null;
    } else if ((e.event.kind === "turn_end" || e.event.kind === "error") && turnStart !== null) {
      add(e.ts, "agentMs", t - turnStart);
      turnStart = null;
      lastEnd = t;
    }
  }
  return out;
}

/** Hours to log for `ms`, rounded up to `roundMinutes` (at least one step when any time was spent). */
export function hoursToLog(ms: number, roundMinutes: number): number {
  if (ms <= 0) return 0;
  const steps = Math.ceil(ms / (roundMinutes * 60_000));
  return Math.round(((steps * roundMinutes) / 60) * 100) / 100;
}

/** The text a session started from a work item begins with (editable before sending). */
/**
 * How a session started from a work item begins: researching, triaging and planning without changing anything
 * (the default), working on it straight away, or waiting for your own first message.
 */
export const WorkItemStart = z.enum(["plan", "work", "none"]);
export type WorkItemStart = z.infer<typeof WorkItemStart>;

/** The first message for a session started from a work item (`none`: no message). */
export function workItemPrompt(
  item: Pick<WorkItem, "ref" | "title" | "kind" | "labels" | "url" | "description" | "repository">,
  start: WorkItemStart = "work",
): string {
  if (start === "none") return "";
  const head = `${item.kind ? `${item.kind}: ` : ""}${item.ref === "local" ? "" : `${item.repository && !item.ref.includes("/") ? `${item.repository}` : ""}${item.ref} `}${item.title}`;
  const what = item.kind?.toLowerCase() === "bug" ? "bug" : "work item";
  const intro =
    start === "plan"
      ? [
          `Before changing anything, research and triage this ${what}, then propose a plan. Don't edit files, run commands that change anything, commit, or post to the tracker until I approve the plan.`,
          "",
          "1. Research: read the item (and its comments, if you can) and the code involved.",
          "2. Triage: is it clear and reproducible? What's affected, the likely cause, how severe it is, and what you'd need to ask me.",
          "3. Plan: the steps, the files you'd change, risks, and how you'd verify it.",
          "",
          "Then stop and wait for my go-ahead.",
        ]
      : [`Please work on this ${what}.`];
  const lines = [...intro, "", head.trim()];
  if (item.labels.length) lines.push(`Labels: ${item.labels.join(", ")}`);
  if (item.url) lines.push(`Link: ${item.url}`);
  if (item.description?.trim()) lines.push("", item.description.trim());
  return lines.join("\n");
}

/**
 * The agent's mode for researching and planning without changes: one named for planning (Claude's "plan"), else a
 * read-only or ask-first one, else none.
 */
export function planningMode(modes: readonly { id: string; name: string }[]): string | null {
  const find = (re: RegExp) => modes.find((m) => re.test(m.id) || re.test(m.name))?.id ?? null;
  return find(/\bplan/i) ?? find(/read[- ]?only|\bask\b/i);
}
