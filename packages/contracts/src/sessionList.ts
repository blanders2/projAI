import type { Session } from "./model.ts";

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
