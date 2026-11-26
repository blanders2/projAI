import type { Session, Snapshot } from "@projai/contracts";
import { Boxes, Bot, ChevronRight, ExternalLink, Folder, FolderGit2, FolderTree, Link2, MapPin, Monitor, Server, Star, X, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { call, useHub } from "../hub.ts";
import { hostLabel, RepoActions, repoSync, SyncCounts, SyncDot, timeAgo } from "../repo.tsx";
import { AssociateItemDialog, LinkChips, TrackerIcon, useSessionLinks } from "../trackers.tsx";
import { attempt, cx, IconButton } from "../ui.tsx";
import { agentLabel } from "./meta.tsx";
import type { SessionLocationView } from "./locations.tsx";

/**
 * The session window's Details panel (left of the transcript): where the session is and what it's about, in
 * sections that fold up. Add a section to DETAIL_SECTIONS for new features; its open/folded state is kept on the hub
 * (`HubSettings.sessionPanel`), like the panel itself.
 */

type Ctx = { session: Session; snapshot: Snapshot; locations: SessionLocationView[]; onEditLocations: () => void };
type DetailSection = { id: string; title: string; icon: LucideIcon; render: (ctx: Ctx) => ReactNode | null };

const label = "text-[11px] text-faint";
const value = "min-w-0 break-words text-[12.5px]";

const DETAIL_SECTIONS: DetailSection[] = [
  { id: "project", title: "Project", icon: Boxes, render: (c) => <ProjectSection {...c} /> },
  { id: "location", title: "Runs in", icon: MapPin, render: (c) => <MainLocationSection {...c} /> },
  { id: "locations", title: "Other locations", icon: FolderTree, render: (c) => <OtherLocationsSection {...c} /> },
  { id: "work-items", title: "Work items", icon: Star, render: (c) => <WorkItemsSection {...c} /> },
  // Only for sessions in a work-item workspace (a section returns null to be left out).
  { id: "workspace", title: "Workspace", icon: FolderTree, render: (c) => (workspaceOf(c) ? <WorkspaceSection {...c} /> : null) },
  { id: "session", title: "Session", icon: Bot, render: (c) => <SessionSection {...c} /> },
];

/** Toggles for the panel (the session header's button) and its sections, stored on the hub. */
export function useSessionPanel() {
  const panel = useHub((s) => s.snapshot?.settings.sessionPanel);
  const save = (next: { open: boolean; collapsed: string[] }) => void attempt(() => call("settings.update", { sessionPanel: next }));
  const state = panel ?? { open: true, collapsed: [] };
  return {
    open: state.open,
    setOpen: (open: boolean) => save({ ...state, open }),
    folded: (id: string) => state.collapsed.includes(id),
    toggle: (id: string) => save({ ...state, collapsed: state.collapsed.includes(id) ? state.collapsed.filter((x) => x !== id) : [...state.collapsed, id] }),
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
        <aside className="hidden w-[272px] shrink-0 overflow-y-auto border-r border-line bg-panel md:block" aria-label="Session details">
          {body}
        </aside>
      )}
      {phoneOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={onPhoneClose} />
          <aside className="absolute inset-y-0 left-0 w-[86vw] max-w-[320px] overflow-y-auto border-r border-line bg-panel" aria-label="Session details">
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

function ProjectSection({ session, snapshot }: Ctx) {
  const project = snapshot.projects.find((p) => p.id === session.projectId);
  if (!project) return <p className={label}>This session's project was removed.</p>;
  const trackers = snapshot.projectTrackers.filter((t) => t.projectId === project.id);
  const group = snapshot.projectGroups.find((g) => g.id === project.groupId);
  return (
    <>
      <Link to="/projects/$projectId" params={{ projectId: project.id }} className="inline-flex items-center gap-1.5 text-[13px] font-medium hover:underline">
        {project.name}
      </Link>
      {group && <Row k="Group">{group.name}</Row>}
      {trackers.map((t) => (
        <a key={t.id} href={t.url} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1.5 text-[12px] text-muted hover:text-fg">
          <TrackerIcon kind={t.kind} />
          <span className="truncate">{t.identifier}</span>
          <ExternalLink className="size-3 shrink-0" />
        </a>
      ))}
    </>
  );
}

function LocationLines({ loc, snapshot, actions }: { loc: SessionLocationView; snapshot: Snapshot; actions: boolean }) {
  const status = snapshot.repoStatuses.find((s) => s.repoId === loc.repo.id);
  const hostState = snapshot.hostStates.find((h) => h.hostId === loc.repo.hostId);
  const sync = repoSync(status, hostState);
  const HostIcon = loc.host?.kind === "ssh" ? Server : Monitor;
  const g = status?.git;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium">
        {loc.repo.kind === "folder" ? <Folder className="size-3.5 shrink-0 text-faint" /> : <FolderGit2 className="size-3.5 shrink-0 text-faint" />}
        <span className="truncate">{loc.repo.name}</span>
        <span className="text-[11px] font-normal text-faint">{loc.repo.kind === "folder" ? "folder" : "repository"}</span>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted">
        <HostIcon className="size-3.5 shrink-0 text-faint" />
        {hostLabel(loc.host)}
        {hostState && hostState.state !== "connected" && <span className="text-warn">({hostState.state})</span>}
      </div>
      <div className="font-mono text-[11px] break-all text-faint">{loc.repo.path}</div>
      {loc.repo.kind === "git" && (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <SyncDot state={sync.state} detail={sync.detail} />
          {g?.branch && <span className="max-w-full truncate rounded bg-raised px-1.5 font-mono text-[11px] text-muted">{g.branch}</span>}
          <SyncCounts status={status} />
          {g?.head && <span className="font-mono text-[11px] text-faint">{g.head.slice(0, 7)}</span>}
        </div>
      )}
      {sync.detail && <p className={cx("text-[11px]", sync.state === "error" ? "text-bad" : "text-warn")}>{sync.detail}</p>}
      {actions && <RepoActions repo={loc.repo} className="-ml-1" />}
    </div>
  );
}

function MainLocationSection({ snapshot, locations }: Ctx) {
  const main = locations.find((l) => l.main);
  if (!main) return <p className={label}>This session's location was removed.</p>;
  return <LocationLines loc={main} snapshot={snapshot} actions />;
}

function OtherLocationsSection({ snapshot, locations, onEditLocations }: Ctx) {
  const others = locations.filter((l) => !l.main);
  return (
    <>
      {others.length === 0 && <p className={label}>Only its main location.</p>}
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

function WorkItemsSection({ session, snapshot }: Ctx) {
  const links = useSessionLinks(session.id);
  const [associating, setAssociating] = useState(false);
  return (
    <>
      {links.length === 0 ? <p className={label}>Not associated with a work item.</p> : <LinkChips links={links} snapshot={snapshot} show="items" />}
      <button type="button" onClick={() => setAssociating(true)} className="inline-flex items-center gap-1 self-start text-[12px] text-accent hover:underline">
        <Link2 className="size-3" /> Associate…
      </button>
      {associating && <AssociateItemDialog projectId={session.projectId} target={{ sessionId: session.id }} open onOpenChange={setAssociating} />}
    </>
  );
}

const workspaceOf = ({ session, snapshot }: Ctx) =>
  snapshot.workspaces.find((w) => w.status === "active" && (w.repoIds.includes(session.repoId) || session.locations.some((l) => w.repoIds.includes(l))));

function WorkspaceSection(ctx: Ctx) {
  const ws = workspaceOf(ctx);
  if (!ws) return null;
  return (
    <>
      <Row k="For">
        {ws.itemRef === "local" ? "" : `${ws.itemRef} `}
        {ws.itemTitle}
      </Row>
      <Row k="Branch">
        <span className="font-mono text-[11.5px]">{ws.branch}</span>
      </Row>
      <Row k="Folder">
        <span className="font-mono text-[11px] break-all text-faint">{ws.path}</span>
      </Row>
    </>
  );
}

function SessionSection({ session }: Ctx) {
  return (
    <>
      <Row k="Agent">
        {agentLabel(session.agent)}
        {session.agentInfo ? <span className="text-faint"> · {session.agentInfo}</span> : null}
      </Row>
      {session.controls?.model && (
        <Row k="Model">{session.controls.models.find((m) => m.id === session.controls!.model)?.name ?? session.controls.model}</Row>
      )}
      <Row k="Started">{timeAgo(session.createdAt)}</Row>
      <Row k="Last activity">{timeAgo(session.updatedAt)}</Row>
    </>
  );
}
