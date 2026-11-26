import { Link, useParams } from "@tanstack/react-router";
import { ChevronRight, Folder, FolderGit2, Pin, Plus, Server, Settings } from "lucide-react";
import { useState } from "react";
import { groupSessions, type Project, type Session, type Snapshot } from "@projai/contracts";
import { NewProjectDialog } from "./dialogs.tsx";
import { AgentBadge, SessionStatusIcon } from "./session/meta.tsx";
import { NewSessionDialog } from "./session/NewSessionDialog.tsx";
import { SessionMenu } from "./session/SessionMenu.tsx";
import { TrackerIcon } from "./trackers.tsx";
import { SidebarPluginSections } from "./plugins.tsx";
import { useHub } from "./hub.ts";
import { RepoActions, repoSync, SyncCounts, SyncDot } from "./repo.tsx";
import { cx, IconButton } from "./ui.tsx";

export function Sidebar() {
  const snapshot = useHub((s) => s.snapshot);
  const conn = useHub((s) => s.conn);
  const client = useHub((s) => s.client);
  const [newProject, setNewProject] = useState(false);
  const params = useParams({ strict: false });

  const connected = snapshot?.hostStates.filter((h) => h.state === "connected").length ?? 0;
  const total = snapshot?.hosts.length ?? 0;

  return (
    <aside className="flex h-full w-[280px] shrink-0 flex-col border-r border-line bg-panel">
      <div className="titlebar titlebar-leading flex h-11 shrink-0 items-center justify-between px-3">
        <div className="flex items-center gap-2">
          <span className="text-[14px] font-semibold tracking-tight">projAI</span>
          <span
            title={conn === "open" ? "Connected to hub" : conn === "connecting" ? "Connecting to hub…" : "Hub unreachable, retrying"}
            className={cx("size-1.5 rounded-full", conn === "open" ? "bg-ok" : conn === "connecting" ? "bg-warn animate-pulse" : "bg-bad")}
          />
        </div>
        <IconButton label="New project" onClick={() => setNewProject(true)}>
          <Plus />
        </IconButton>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {snapshot?.projects.length === 0 && (
          <button
            type="button"
            onClick={() => setNewProject(true)}
            className="mx-1.5 mt-2 w-[calc(100%-12px)] rounded-lg border border-dashed border-line px-3 py-4 text-left text-[12.5px] text-muted hover:border-faint hover:text-fg"
          >
            Create your first project
          </button>
        )}
        {snapshot?.projects.map((p) => <ProjectGroup key={p.id} project={p} snapshot={snapshot} />)}
      </nav>

      <SidebarPluginSections scope={{ project: snapshot?.projects.find((p) => p.id === params.projectId) ?? null, repo: null, session: null }} />

      <div className="flex flex-col gap-0.5 border-t border-line p-1.5">
        {client?.remote && <p className="px-2 py-1 text-[11px] text-faint">Connected as {client.deviceName}</p>}
        <div className="flex items-center gap-0.5">
          <Link
            to="/settings/$section"
            params={{ section: "general" }}
            className={cx(
              "flex h-8 flex-1 items-center gap-2 rounded-md px-2 text-muted hover:bg-raised hover:text-fg",
              params.section && "bg-raised text-fg",
            )}
          >
            <Settings className="size-3.5" />
            <span className="flex-1">Settings</span>
          </Link>
          <Link
            to="/settings/$section"
            params={{ section: "computers" }}
            title={`${connected} of ${total} computers connected`}
            className="flex h-8 items-center gap-1.5 rounded-md px-2 text-faint hover:bg-raised hover:text-fg"
          >
            <Server className="size-3.5" />
            <span className={cx("font-mono text-[11px]", connected < total && "text-warn")}>
              {connected}/{total}
            </span>
          </Link>
        </div>
      </div>
      <NewProjectDialog open={newProject} onOpenChange={setNewProject} />
    </aside>
  );
}

function ProjectGroup({ project, snapshot }: { project: Project; snapshot: Snapshot }) {
  const [open, setOpen] = useState(true);
  const [newSession, setNewSession] = useState(false);
  const params = useParams({ strict: false });
  // Repository instances first, then folders.
  const repos = snapshot.repos.filter((r) => r.projectId === project.id && !r.archived).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "git" ? -1 : 1));
  // Sessions belong to their project: each list only ever shows that project's sessions.
  const { pinned, open: openSessions, completed } = groupSessions(snapshot.sessions.filter((s) => s.projectId === project.id));
  const [showCompleted, setShowCompleted] = useState(false);
  const active = params.projectId === project.id;
  // Tracker projects carry their tracker's icon.
  const tracker = snapshot.projectTrackers.find((t) => t.id === project.nameTrackerId);
  const row = (s: Session) => <SessionRow key={s.id} session={s} repoName={snapshot.repos.find((r) => r.id === s.repoId)?.name ?? ""} />;

  return (
    <div className="mt-1">
      <div
        className={cx(
          "group flex h-8 items-center gap-1 rounded-md pr-1 pl-1 hover:bg-raised",
          active && "bg-raised",
        )}
      >
        <IconButton label={open ? "Collapse" : "Expand"} onClick={() => setOpen(!open)} className="size-5">
          <ChevronRight className={cx("transition-transform", open && "rotate-90")} />
        </IconButton>
        <Link
          to="/projects/$projectId"
          params={{ projectId: project.id }}
          className="flex min-w-0 flex-1 items-center gap-2 font-medium"
        >
          {tracker && <TrackerIcon kind={tracker.kind} className="text-faint" />}
          <span className="truncate">{project.name}</span>
        </Link>
        <IconButton
          label="New agent session"
          className="invisible size-5 group-hover:visible"
          disabled={repos.length === 0}
          onClick={() => setNewSession(true)}
        >
          <Plus />
        </IconButton>
      </div>
      <NewSessionDialog projectId={project.id} open={newSession} onOpenChange={setNewSession} />

      {open && (
        <div className="ml-3 border-l border-line pl-1.5">
          {repos.length === 0 && <p className="px-2 py-1.5 text-[12px] text-faint">No repositories or folders</p>}
          {repos.map((r) => {
            const status = snapshot.repoStatuses.find((s) => s.repoId === r.id);
            const hostState = snapshot.hostStates.find((h) => h.hostId === r.hostId);
            const sync = repoSync(status, hostState);
            const host = snapshot.hosts.find((h) => h.id === r.hostId);
            return (
              <Link
                key={r.id}
                to="/projects/$projectId"
                params={{ projectId: project.id }}
                hash={`repo-${r.id}`}
                className="group/repo flex h-7 items-center gap-2 rounded-md px-2 text-[12.5px] hover:bg-raised"
              >
                {r.kind === "folder" ? (
                  <>
                    <span className="size-2 shrink-0" />
                    <Folder className="size-3.5 shrink-0 text-faint" />
                  </>
                ) : (
                  <>
                    <SyncDot state={sync.state} detail={sync.detail} />
                    <FolderGit2 className="size-3.5 shrink-0 text-faint" />
                  </>
                )}
                <span className="min-w-0 truncate">{r.name}</span>
                {host?.kind === "ssh" && <span className="shrink-0 truncate text-[11px] text-faint">{host.name}</span>}
                <span className="ml-auto flex items-center group-hover/repo:hidden">
                  <SyncCounts status={status} />
                </span>
                <RepoActions repo={r} className="ml-auto hidden group-hover/repo:flex" />
              </Link>
            );
          })}

          {pinned.length + openSessions.length + completed.length > 0 && <div className="mx-2 my-1 border-t border-line" />}
          {pinned.map(row)}
          {openSessions.map(row)}
          {completed.length > 0 && (
            <button
              type="button"
              onClick={() => setShowCompleted(!showCompleted)}
              className="flex h-7 w-full items-center gap-1 rounded-md px-2 text-[11.5px] text-faint hover:bg-raised hover:text-muted"
            >
              <ChevronRight className={cx("size-3 transition-transform", showCompleted && "rotate-90")} />
              Completed · {completed.length}
            </button>
          )}
          {showCompleted && completed.map(row)}
        </div>
      )}
    </div>
  );
}

function SessionRow({ session: s, repoName }: { session: Session; repoName: string }) {
  return (
    <div className="group/session relative">
      <Link
        to="/sessions/$sessionId"
        params={{ sessionId: s.id }}
        title={`${s.title} — ${repoName}`}
        className={cx(
          "flex h-7 items-center gap-2 rounded-md pr-1.5 pl-2 text-[12.5px] hover:bg-raised hover:text-fg [&.active]:bg-raised [&.active]:text-fg",
          s.completedAt ? "text-faint" : "text-muted",
        )}
      >
        <AgentBadge agent={s.agent} className={s.completedAt ? "opacity-60" : undefined} />
        <span className={cx("min-w-0 flex-1 truncate", s.completedAt && "line-through decoration-faint/60")}>{s.title}</span>
        {s.pinnedAt && <Pin aria-label="Pinned" className="size-3 shrink-0 text-faint group-hover/session:invisible" />}
        <span className="flex w-6 shrink-0 justify-center group-hover/session:invisible">
          <SessionStatusIcon status={s.status} />
        </span>
      </Link>
      {/* Outside the link, so the menu and its rename dialog don't navigate. */}
      <SessionMenu session={s} className="invisible absolute top-0.5 right-1 group-hover/session:visible data-[popup-open]:visible" />
    </div>
  );
}
