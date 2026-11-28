import type { Session } from "./model.ts";
import type { WorkItemLink } from "./trackers.ts";

/** A chat: a session with no project and no location (started from the sidebar's +, in a folder of its own). */
export type ChatSession = Session & { projectId: null; repoId: null };
/** A session in a project, working in one of its locations. */
export type ProjectSession = Session & { projectId: string; repoId: string };

export function isChat(s: Session): s is ChatSession {
  return s.projectId === null;
}

export function isProjectSession(s: Session): s is ProjectSession {
  return s.projectId !== null && s.repoId !== null;
}

/** The completed chats, most recently completed first: they have no project page, so the sidebar lists them. */
export function completedChats(sessions: readonly Session[]): Session[] {
  return groupSessions(sessions.filter(isChat)).completed;
}

/**
 * How a project's sessions are listed: pinned ones first (in the order they were pinned), then the open ones
 * (newest first), then completed ones (most recently completed first). Pure, so every list (sidebar, project
 * page, and later a global pinned section) orders them the same way.
 */
export function groupSessions(sessions: readonly Session[]): { pinned: Session[]; open: Session[]; completed: Session[] } {
  const pinned: Session[] = [];
  const open: Session[] = [];
  const completed: Session[] = [];
  for (const s of sessions) {
    if (s.completedAt) completed.push(s);
    else if (s.pinnedAt) pinned.push(s);
    else open.push(s);
  }
  pinned.sort((a, b) => a.pinnedAt!.localeCompare(b.pinnedAt!));
  open.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  completed.sort((a, b) => b.completedAt!.localeCompare(a.completedAt!));
  return { pinned, open, completed };
}

/**
 * The sidebar's Sessions section: every session that isn't completed, the ones waiting for you (a permission prompt
 * or a question) first, then pinned, then the rest; `groupSessions` order within each.
 */
export function activeSessions(sessions: readonly Session[]): { waiting: Session[]; others: Session[] } {
  const { pinned, open } = groupSessions(sessions);
  const ordered = [...pinned, ...open];
  const waits = (s: Session) => s.status === "awaiting-approval";
  return { waiting: ordered.filter(waits), others: ordered.filter((s) => !waits(s)) };
}

/** The issue a session works on: its main association (each session has at most one). */
export function mainIssueLink(links: readonly WorkItemLink[], sessionId: string): WorkItemLink | undefined {
  return links.find((l) => l.sessionId === sessionId && l.main);
}

/** An issue in the sidebar: its main association's copy of it (ref, title, status) and its active sessions. */
export type ActiveIssue = { itemKey: string; link: WorkItemLink; sessions: Session[]; waiting: boolean };

/**
 * The sidebar's active work: issues with active sessions (grouped by each session's main issue), and the active
 * sessions without an issue (`loose`). Both keep `activeSessions` order, so issues with a session waiting for you
 * come first, and a session is listed once, under its main issue.
 */
export function activeIssues(sessions: readonly Session[], links: readonly WorkItemLink[]): { issues: ActiveIssue[]; loose: Session[] } {
  const { waiting, others } = activeSessions(sessions);
  const issues = new Map<string, ActiveIssue>();
  const loose: Session[] = [];
  for (const s of [...waiting, ...others]) {
    const link = mainIssueLink(links, s.id);
    if (!link) {
      loose.push(s);
      continue;
    }
    const issue = issues.get(link.itemKey) ?? { itemKey: link.itemKey, link, sessions: [], waiting: false };
    issue.sessions.push(s);
    issue.waiting ||= s.status === "awaiting-approval";
    issues.set(link.itemKey, issue);
  }
  return { issues: [...issues.values()], loose };
}
