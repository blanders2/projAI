import { Link, useParams } from "@tanstack/react-router";
import { ChevronRight, FolderGit2, Plus, Server, Smartphone } from "lucide-react";
import { useState } from "react";
import type { Project, Snapshot } from "@projai/contracts";
import { NewProjectDialog } from "./dialogs.tsx";
import { NotificationsControl } from "./NotificationsControl.tsx";
import { AgentBadge, SessionStatusIcon } from "./session/meta.tsx";
import { NewSessionDialog } from "./session/NewSessionDialog.tsx";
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
        <NotificationsControl />
        <Link
          to="/hosts"
          className="flex h-8 items-center gap-2 rounded-md px-2 text-muted hover:bg-raised hover:text-fg [&.active]:bg-raised [&.active]:text-fg"
        >
          <Server className="size-3.5" />
          <span className="flex-1">Hosts</span>
          <span className="font-mono text-[11px] text-faint">
            {connected}/{total}
          </span>
        </Link>
        {client && !client.remote && (
          <Link
            to="/remote"
            className="flex h-8 items-center gap-2 rounded-md px-2 text-muted hover:bg-raised hover:text-fg [&.active]:bg-raised [&.active]:text-fg"
          >
            <Smartphone className="size-3.5" />
            <span className="flex-1">Remote access</span>
          </Link>
        )}
        {client?.remote && <p className="px-2 py-1 text-[11px] text-faint">Connected as {client.deviceName}</p>}
      </div>
      <NewProjectDialog open={newProject} onOpenChange={setNewProject} />
    </aside>
  );
}

function ProjectGroup({ project, snapshot }: { project: Project; snapshot: Snapshot }) {
  const [open, setOpen] = useState(true);
  const [newSession, setNewSession] = useState(false);
  const params = useParams({ strict: false });
  const repos = snapshot.repos.filter((r) => r.projectId === project.id);
  const sessions = snapshot.sessions.filter((s) => s.projectId === project.id);
  const active = params.projectId === project.id;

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
          {repos.length === 0 && <p className="px-2 py-1.5 text-[12px] text-faint">No repositories</p>}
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
                <SyncDot state={sync.state} detail={sync.detail} />
                <FolderGit2 className="size-3.5 shrink-0 text-faint" />
                <span className="min-w-0 truncate">{r.name}</span>
                {host?.kind === "ssh" && <span className="shrink-0 truncate text-[11px] text-faint">{host.name}</span>}
                <span className="ml-auto flex items-center group-hover/repo:hidden">
                  <SyncCounts status={status} />
                </span>
                <RepoActions repo={r} className="ml-auto hidden group-hover/repo:flex" />
              </Link>
            );
          })}

          {sessions.length > 0 && <div className="mx-2 my-1 border-t border-line" />}
          {sessions.map((s) => (
            <Link
              key={s.id}
              to="/sessions/$sessionId"
              params={{ sessionId: s.id }}
              title={`${s.title} — ${snapshot.repos.find((r) => r.id === s.repoId)?.name ?? ""}`}
              className="flex h-7 items-center gap-2 rounded-md px-2 text-[12.5px] text-muted hover:bg-raised hover:text-fg [&.active]:bg-raised [&.active]:text-fg"
            >
              <AgentBadge agent={s.agent} />
              <span className="min-w-0 flex-1 truncate">{s.title}</span>
              <SessionStatusIcon status={s.status} />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
