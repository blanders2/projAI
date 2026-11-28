import { isVersioned, shortRevision, VCS_INFO, type Session, type Snapshot } from "@projai/contracts";
import { Boxes, FolderTree, Bot, ChevronRight, ExternalLink, Folder, FolderGit2, GitBranch, GitCompare, Link2, Monitor, RefreshCw, Server, Star, X, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { call, useHub } from "../hub.ts";
import { hostLabel, RepoActions, repoSync, SyncCounts, SyncDot, timeAgo, VcsLogo } from "../repo.tsx";
import { AssociateItemDialog, LinkChips, TrackerIcon, useSessionLinks } from "../trackers.tsx";
import { attempt, cx, IconButton } from "../ui.tsx";
import { agentLabel } from "./meta.tsx";
import { removeWorktree, SessionLogLine } from "../worktrees.tsx";
import type { SessionLocationView } from "./locations.tsx";

/**
 * The session window's Details panel (right of the transcript): where the session is and what it's about, in
 * sections that fold up. Add a section to DETAIL_SECTIONS for new features; its open/folded state is kept on the hub
 * (`HubSettings.sessionPanel`), like the panel itself.
 */

type Ctx = { session: Session; snapshot: Snapshot; locations: SessionLocationView[]; onEditLocations: () => void };
type DetailSection = { id: string; title: string; icon: LucideIcon; render: (ctx: Ctx) => ReactNode | null };

const label = "text-[11px] text-faint";
const value = "min-w-0 break-words text-[12.5px]";

const DETAIL_SECTIONS: DetailSection[] = [
  // The project, where the session runs and its work items: what it is and where, at a glance.
  { id: "project", title: "Project", icon: Boxes, render: (c) => <ProjectSection {...c} /> },
  { id: "locations", title: "Other locations", icon: FolderTree, render: (c) => <OtherLocationsSection {...c} /> },
  // A checkout: what changed since the session started, to open in your diff tool.
  { id: "changes", title: "Changes", icon: GitCompare, render: (c) => (mainRepo(c) && isVersioned(mainRepo(c)!) ? <ChangesSection {...c} /> : null) },
  // Only for sessions in a worktree (a section returns null to be left out).
  { id: "worktree", title: "Worktree", icon: GitBranch, render: (c) => (mainRepo(c)?.worktreeOf ? <WorktreeSection {...c} /> : null) },
  { id: "session", title: "Session", icon: Bot, render: (c) => <SessionSection {...c} /> },
];

/** Sections that are folded until you open them (rarely needed). */
const STARTS_FOLDED = new Set(["session"]);

/** Toggles for the panel (the session header's button) and its sections, stored on the hub. */
export function useSessionPanel() {
  const panel = useHub((s) => s.snapshot?.settings.sessionPanel);
  const save = (next: { open: boolean; collapsed: string[] }) => void attempt(() => call("settings.update", { sessionPanel: next }));
  const state = panel ?? { open: true, collapsed: [] };
  return {
    open: state.open,
    setOpen: (open: boolean) => save({ ...state, open }),
    // Sections in STARTS_FOLDED are folded until opened: the list holds "open:<id>" for them instead of "<id>".
    folded: (id: string) => (STARTS_FOLDED.has(id) ? !state.collapsed.includes(`open:${id}`) : state.collapsed.includes(id)),
    toggle: (id: string) => {
      const key = STARTS_FOLDED.has(id) ? `open:${id}` : id;
      save({ ...state, collapsed: state.collapsed.includes(key) ? state.collapsed.filter((x) => x !== key) : [...state.collapsed, key] });
    },
  };
}

/**
 * Wide screens: a column beside the transcript while open. Phones: a drawer over it, opened from the header
 * (`phoneOpen`), so the transcript keeps the width.
 */
export function DetailsPanel({ session, locations, onEditLocations, phoneOpen, onPhoneClose }: Omit<Ctx, "snapshot"> & { phoneOpen: boolean; onPhoneClose: () => void }) {
  const snapshot = useHub((s) => s.snapshot);
  const panel = useSessionPanel();
  if (!snapshot) return null;
  const ctx: Ctx = { session, snapshot, locations, onEditLocations };
  const body = (
    <div className="flex flex-col">
      {DETAIL_SECTIONS.map((sec) => {
        const content = sec.render(ctx);
        if (content === null) return null;
        const folded = panel.folded(sec.id);
        return (
          <section key={sec.id} className="border-b border-line">
            <button
              type="button"
              onClick={() => panel.toggle(sec.id)}
              className="flex h-8 w-full items-center gap-1.5 px-3 text-left text-[11px] font-semibold tracking-wide text-faint uppercase hover:text-muted"
            >
              <ChevronRight className={cx("size-3 transition-transform", !folded && "rotate-90")} />
              <sec.icon className="size-3.5" />
              {sec.title}
            </button>
            {!folded && <div className="flex flex-col gap-2 px-3 pb-3">{content}</div>}
          </section>
        );
      })}
    </div>
  );
  return (
    <>
      {panel.open && (
        <aside className="hidden w-[272px] shrink-0 overflow-y-auto border-l border-line bg-panel md:block" aria-label="Session details">
          {body}
        </aside>
      )}
      {phoneOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={onPhoneClose} />
          <aside className="absolute inset-y-0 right-0 w-[86vw] max-w-[320px] overflow-y-auto border-l border-line bg-panel" aria-label="Session details">
            <div className="flex h-11 items-center justify-between border-b border-line px-3">
              <span className="text-[13px] font-semibold">Details</span>
              <IconButton label="Close" onClick={onPhoneClose}>
                <X />
              </IconButton>
            </div>
            {body}
          </aside>
        </div>
      )}
    </>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className={label}>{k}</span>
      <div className={value}>{children}</div>
    </div>
  );
}

/** A labelled part of a section (the Project section's "Work items"). */
function Part({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) {
  return (
    <div className="mt-1 flex flex-col gap-2 border-t border-line/60 pt-2.5">
      <span className="inline-flex items-center gap-1.5 text-[11px] text-faint">
        <Icon className="size-3" />
        {title}
      </span>
      {children}
    </div>
  );
}

function ProjectSection(ctx: Ctx) {
  return (
    <>
      <ProjectLines {...ctx} />
      <MainLocationSection {...ctx} />
      <Part title="Work items" icon={Star}>
        <WorkItemsSection {...ctx} />
      </Part>
    </>
  );
}

function ProjectLines({ session, snapshot }: Ctx) {
  const project = snapshot.projects.find((p) => p.id === session.projectId);
  if (!project) return <p className={label}>This session's project was removed.</p>;
  const trackers = snapshot.projectTrackers.filter((t) => t.projectId === project.id);
  const group = snapshot.projectGroups.find((g) => g.id === project.groupId);
  const repo = snapshot.repos.find((r) => r.id === session.repoId);
  return (
    <>
      <Link to="/projects/$projectId" params={{ projectId: project.id }} className="inline-flex items-center gap-1.5 text-[13px] font-medium hover:underline">
        {project.name}
      </Link>
      {group && <Row k="Group">{group.name}</Row>}
      {trackers.map((t, i) => (
        <div key={t.id} className="flex min-w-0 items-center gap-1.5">
          <a href={t.url} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1.5 text-[12px] text-muted hover:text-fg">
            <TrackerIcon kind={t.kind} />
            <span className="truncate">{t.identifier}</span>
            <ExternalLink className="size-3 shrink-0" />
          </a>
          {/* The first tracker line also says what the session's checkout is (it replaces the location's name line). */}
          {i === 0 && repo && isVersioned(repo) && <VcsLogo vcs={repo.kind} />}
        </div>
      ))}
    </>
  );
}

function LocationLines({ loc, snapshot, actions, hideName = false }: { loc: SessionLocationView; snapshot: Snapshot; actions: boolean; hideName?: boolean }) {
  const status = snapshot.repoStatuses.find((s) => s.repoId === loc.repo.id);
  const hostState = snapshot.hostStates.find((h) => h.hostId === loc.repo.hostId);
  const sync = repoSync(status, hostState);
  const HostIcon = loc.host?.kind === "ssh" ? Server : Monitor;
  const g = status?.vcs;
  return (
    <div className="flex flex-col gap-1.5">
      {!hideName && (
        <div className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium">
          {loc.repo.kind === "folder" ? <Folder className="size-3.5 shrink-0 text-faint" /> : <FolderGit2 className="size-3.5 shrink-0 text-faint" />}
          <span className="truncate">{loc.repo.name}</span>
          {isVersioned(loc.repo) ? <VcsLogo vcs={loc.repo.kind} /> : <span className="text-[11px] font-normal text-faint">folder</span>}
        </div>
      )}
      <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted">
        <HostIcon className="size-3.5 shrink-0 text-faint" />
        {hostLabel(loc.host)}
        {hostState && hostState.state !== "connected" && <span className="text-warn">({hostState.state})</span>}
      </div>
      <div className="flex min-w-0 items-start gap-1.5 text-faint">
        <Folder className="mt-px size-3.5 shrink-0" />
        <span className="min-w-0 font-mono text-[11px] break-all">{loc.repo.path}</span>
      </div>
      {isVersioned(loc.repo) && (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <SyncDot state={sync.state} detail={sync.detail} />
          {g?.branch && <span className="max-w-full truncate rounded bg-raised px-1.5 font-mono text-[11px] text-muted">{g.branch}</span>}
          <SyncCounts status={status} />
          {g?.revision && <span className="font-mono text-[11px] text-faint" title={`${VCS_INFO[g.vcs].revision} ${g.revision}`}>{shortRevision(g.revision)}</span>}
        </div>
      )}
      {sync.detail && <p className={cx("text-[11px]", sync.state === "error" ? "text-bad" : "text-warn")}>{sync.detail}</p>}
      {actions && <RepoActions repo={loc.repo} className="-ml-1" />}
    </div>
  );
}

function MainLocationSection({ session, snapshot, locations }: Ctx) {
  const main = locations.find((l) => l.main);
  if (!main) return <p className={label}>This session's location was removed.</p>;
  // With a tracker, its line (with the version-control logo) names the repository already.
  const hasTracker = snapshot.projectTrackers.some((t) => t.projectId === session.projectId);
  return <LocationLines loc={main} snapshot={snapshot} actions hideName={hasTracker && isVersioned(main.repo)} />;
}

function OtherLocationsSection({ snapshot, locations, onEditLocations }: Ctx) {
  const others = locations.filter((l) => !l.main);
  return (
    <>
      {others.map((l) => (
        <div key={l.repo.id} className="flex flex-col gap-0.5 rounded-md border border-line p-2">
          <LocationLines loc={l} snapshot={snapshot} actions={false} />
          <span className="text-[11px] text-faint">
            {l.remote ? "Another computer: through projAI's tools" : "Extra working directory"} · mention as @{l.label}:path
          </span>
        </div>
      ))}
      <button type="button" onClick={onEditLocations} className="self-start text-[12px] text-accent hover:underline">
        {others.length ? "Change locations…" : "Add locations…"}
      </button>
    </>
  );
}

const mainRepo = ({ session, snapshot }: Ctx) => snapshot.repos.find((r) => r.id === session.repoId);

const STATUS: Record<string, { label: string; cls: string }> = {
  M: { label: "M", cls: "text-warn" },
  A: { label: "A", cls: "text-ok" },
  "?": { label: "U", cls: "text-ok" },
  D: { label: "D", cls: "text-bad" },
  R: { label: "R", cls: "text-accent" },
};

/** Files changed since the session started (or the last commit), each openable in your diff tool. */
function ChangesSection({ session }: Ctx) {
  type Changes = Awaited<ReturnType<typeof load>>;
  const load = () => call("compare.changes", { sessionId: session.id });
  const [changes, setChanges] = useState<Changes | null>(null);
  const [loading, setLoading] = useState(false);
  const local = useHub((s) => s.client?.remote === false);
  const refresh = () => {
    setLoading(true);
    void load()
      .then(setChanges)
      .catch((e: Error) => setChanges({ base: null, baseLabel: "", files: [], error: e.message }))
      .finally(() => setLoading(false));
  };
  // Look again when the agent finishes a turn (it may have changed files).
  useEffect(refresh, [session.id, session.status === "idle" || session.status === "stopped"]);
  const open = (file: string | null) => void attempt(() => call("compare.session", { sessionId: session.id, file }), (r) => `Opened: ${r.command}`);
  return (
    <>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-[11px] text-faint">{changes?.baseLabel ?? "…"}</span>
        <IconButton label="Look again" onClick={refresh} disabled={loading}>
          <RefreshCw className={cx(loading && "animate-spin")} />
        </IconButton>
      </div>
      {changes?.error && <p className="text-[11.5px] break-words text-warn">{changes.error}</p>}
      {changes && !changes.error && changes.files.length === 0 && <p className={label}>No changes.</p>}
      {changes && changes.files.length > 0 && (
        <ul className="flex flex-col">
          {changes.files.map((f) => (
            <li key={f.path} className="group/chg flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 hover:bg-raised">
              <span className={cx("w-3 shrink-0 text-center font-mono text-[11px]", STATUS[f.status]?.cls ?? "text-muted")} title={f.status}>
                {STATUS[f.status]?.label ?? f.status}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]" title={f.path}>
                {f.path}
              </span>
              {local && (
                <button type="button" onClick={() => open(f.path)} className="shrink-0 text-[11px] text-accent opacity-0 group-hover/chg:opacity-100 hover:underline max-md:opacity-100">
                  Compare
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {local && changes && changes.files.length > 0 && (
        <button type="button" onClick={() => open(null)} className="inline-flex items-center gap-1 self-start text-[12px] text-accent hover:underline">
          <GitCompare className="size-3" /> Compare all in your diff tool
        </button>
      )}
    </>
  );
}

function WorkItemsSection({ session, snapshot }: Ctx) {
  const links = useSessionLinks(session.id);
  const [associating, setAssociating] = useState(false);
  return (
    <>
      {links.length > 0 && <LinkChips links={links} snapshot={snapshot} show="items" />}
      {links.length > 0 && <SessionLogLine sessionId={session.id} />}
      <button type="button" onClick={() => setAssociating(true)} className="inline-flex items-center gap-1 self-start text-[12px] text-accent hover:underline">
        <Link2 className="size-3" /> Associate…
      </button>
      {associating && <AssociateItemDialog projectId={session.projectId} target={{ sessionId: session.id }} open onOpenChange={setAssociating} />}
    </>
  );
}

function WorktreeSection(ctx: Ctx) {
  const repo = mainRepo(ctx);
  if (!repo?.worktreeOf) return null;
  const parent = ctx.snapshot.repos.find((r) => r.id === repo.worktreeOf);
  const branch = ctx.snapshot.repoStatuses.find((s) => s.repoId === repo.id)?.vcs?.branch;
  return (
    <>
      {branch && (
        <Row k="Branch">
          <span className="font-mono text-[11.5px]">{branch}</span>
        </Row>
      )}
      <Row k="Made from">
        {parent ? (
          <>
            {parent.name} <span className="font-mono text-[11px] break-all text-faint">{parent.path}</span>
          </>
        ) : (
          "an instance no longer in the project"
        )}
      </Row>
      <button type="button" onClick={() => void removeWorktree(repo)} className="self-start text-[12px] text-accent hover:underline">
        Remove this worktree…
      </button>
      <p className="text-[11px] text-faint">Its branch stays. The session is completed first (and its log saved if it has a work item).</p>
    </>
  );
}

function SessionSection({ session }: Ctx) {
  return (
    <>
      <Row k="Agent">{agentLabel(session.agent)}</Row>
      {session.agentSessionId && (
        <Row k="Its session">
          <span className="font-mono text-[11px] break-all text-faint" title="The agent's own session id (e.g. for claude --resume)">
            {session.agentSessionId}
          </span>
        </Row>
      )}
      {session.agentCwd && (
        <Row k="Works in">
          <span className="font-mono text-[11px] break-all text-faint">{session.agentCwd}</span>
        </Row>
      )}
      <Row k="Started">{timeAgo(session.createdAt)}</Row>
      <Row k="Last activity">{timeAgo(session.updatedAt)}</Row>
    </>
  );
}
