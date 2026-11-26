import { Link, useParams } from "@tanstack/react-router";
import { Menu } from "@base-ui/react/menu";
import { Check, ChevronRight, Folder, FolderGit2, FolderPlus, Layers, MoreHorizontal, Pencil, Pin, Plus, Server, Settings, Trash2, X } from "lucide-react";
import { useState } from "react";
import { groupSessions, type Project, type ProjectGroup, type Session, type Snapshot } from "@projai/contracts";
import { NewProjectDialog } from "./dialogs.tsx";
import { AgentBadge, SessionStatusIcon } from "./session/meta.tsx";
import { NewSessionDialog } from "./session/NewSessionDialog.tsx";
import { SessionMenu } from "./session/SessionMenu.tsx";
import { TrackerIcon } from "./trackers.tsx";
import { SidebarPluginSections } from "./plugins.tsx";
import { call, useHub } from "./hub.ts";
import { RepoActions, repoSync, SyncCounts, SyncDot } from "./repo.tsx";
import { attempt, cx, IconButton } from "./ui.tsx";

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
        <Menu.Root>
          <Menu.Trigger
            aria-label="New project or group"
            title="New project or group"
            className="inline-flex size-6 items-center justify-center rounded text-muted hover:bg-line hover:text-fg data-[popup-open]:bg-line [&_svg]:size-3.5"
          >
            <Plus />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner align="end" sideOffset={4} className="no-drag z-50">
              <Menu.Popup className="no-drag w-[200px] rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
                <Menu.Item className={menuItem} onClick={() => setNewProject(true)}>
                  <FolderPlus /> New project…
                </Menu.Item>
                <Menu.Item className={menuItem} onClick={() => void newGroup()}>
                  <Layers /> New group…
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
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
        {snapshot && <ProjectTree snapshot={snapshot} />}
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

const menuItem =
  "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] outline-none data-[highlighted]:bg-raised [&_svg]:size-3.5 [&_svg]:text-muted";

/** Asks for a name and makes a sidebar group; returns its id. */
async function newGroup(): Promise<string | null> {
  const name = prompt("Name of the new group")?.trim();
  if (!name) return null;
  const g = await attempt(() => call("projectGroups.create", { name }));
  return g ? g.id : null;
}

/** Whether any of these projects has a session waiting for you (an approval or a question). */
const needsYou = (snapshot: Snapshot, projectIds: string[]) =>
  snapshot.sessions.some((s) => projectIds.includes(s.projectId) && s.status === "awaiting-approval");

/** Groups first (each can be folded up), then the projects that aren't in one. */
function ProjectTree({ snapshot }: { snapshot: Snapshot }) {
  const groups = snapshot.projectGroups;
  const grouped = new Set(groups.map((g) => g.id));
  const loose = snapshot.projects.filter((p) => !p.groupId || !grouped.has(p.groupId));
  return (
    <>
      {groups.map((g) => (
        <GroupSection key={g.id} group={g} projects={snapshot.projects.filter((p) => p.groupId === g.id)} snapshot={snapshot} />
      ))}
      {groups.length > 0 && loose.length > 0 && <div className="mx-2 mt-2 border-t border-line" />}
      {loose.map((p) => (
        <ProjectItem key={p.id} project={p} snapshot={snapshot} />
      ))}
    </>
  );
}

function GroupSection({ group, projects, snapshot }: { group: ProjectGroup; projects: Project[]; snapshot: Snapshot }) {
  const open = !group.collapsed;
  const waiting = !open && needsYou(snapshot, projects.map((p) => p.id));
  return (
    <div className="mt-2">
      <div className="group/grp flex h-7 items-center gap-1 rounded-md pr-1 pl-1 hover:bg-raised">
        <button
          type="button"
          onClick={() => void attempt(() => call("projectGroups.setCollapsed", { groupId: group.id, collapsed: open }))}
          className="flex min-w-0 flex-1 items-center gap-1 text-left"
          title={open ? "Fold up" : "Unfold"}
        >
          <ChevronRight className={cx("size-3.5 shrink-0 text-faint transition-transform", open && "rotate-90")} />
          <span className="truncate text-[11.5px] font-semibold tracking-wide text-muted uppercase">{group.name}</span>
          <span className="shrink-0 text-[11px] text-faint">{projects.length}</span>
          {waiting && <span title="An agent is waiting for you" className="ml-1 size-1.5 shrink-0 rounded-full bg-warn" />}
        </button>
        <Menu.Root>
          <Menu.Trigger
            aria-label="Group options"
            className="invisible inline-flex size-5 items-center justify-center rounded text-muted max-md:visible group-hover/grp:visible hover:bg-line hover:text-fg data-[popup-open]:visible data-[popup-open]:bg-line [&_svg]:size-3.5"
          >
            <MoreHorizontal />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner align="end" sideOffset={4} className="no-drag z-50">
              <Menu.Popup className="no-drag w-[200px] rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
                <Menu.Item
                  className={menuItem}
                  onClick={() => {
                    const name = prompt("Rename group", group.name)?.trim();
                    if (name && name !== group.name) void attempt(() => call("projectGroups.rename", { groupId: group.id, name }));
                  }}
                >
                  <Pencil /> Rename…
                </Menu.Item>
                <Menu.Item
                  className={menuItem}
                  onClick={() => {
                    if (confirm(`Delete the group "${group.name}"? Its projects stay, without a group.`))
                      void attempt(() => call("projectGroups.remove", { groupId: group.id }));
                  }}
                >
                  <Trash2 /> Delete group
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </div>
      {open && (
        <div className="pl-2">
          {projects.length === 0 && <p className="px-2 py-1 text-[11.5px] text-faint">No projects. Move one here from its ⋯ menu.</p>}
          {projects.map((p) => (
            <ProjectItem key={p.id} project={p} snapshot={snapshot} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Move a project between groups. */
function ProjectMenu({ project, groups }: { project: Project; groups: ProjectGroup[] }) {
  const move = (groupId: string | null) => void attempt(() => call("projects.setGroup", { projectId: project.id, groupId }));
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label="Project options"
        className="invisible inline-flex size-5 items-center justify-center rounded text-muted max-md:visible group-hover:visible hover:bg-line hover:text-fg data-[popup-open]:visible data-[popup-open]:bg-line [&_svg]:size-3.5"
      >
        <MoreHorizontal />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={4} className="no-drag z-50">
          <Menu.Popup className="no-drag w-[220px] rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
            <div className="px-2.5 pt-1 pb-0.5 text-[11px] text-faint">Move to group</div>
            {groups.map((g) => (
              <Menu.Item key={g.id} className={menuItem} disabled={project.groupId === g.id} onClick={() => move(g.id)}>
                {project.groupId === g.id ? <Check /> : <Layers />} {g.name}
              </Menu.Item>
            ))}
            <Menu.Item
              className={menuItem}
              onClick={async () => {
                const id = await newGroup();
                if (id) move(id);
              }}
            >
              <Plus /> New group…
            </Menu.Item>
            {project.groupId && (
              <>
                <Menu.Separator className="my-1 h-px bg-line" />
                <Menu.Item className={menuItem} onClick={() => move(null)}>
                  <X /> Take out of its group
                </Menu.Item>
              </>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function ProjectItem({ project, snapshot }: { project: Project; snapshot: Snapshot }) {
  // Folded up or not is kept on the hub, so it's the same on every device.
  const open = !project.collapsed;
  const setOpen = (o: boolean) => void attempt(() => call("projects.setCollapsed", { projectId: project.id, collapsed: !o }));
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
          {!open && needsYou(snapshot, [project.id]) && <span title="An agent is waiting for you" className="size-1.5 shrink-0 rounded-full bg-warn" />}
        </Link>
        <ProjectMenu project={project} groups={snapshot.projectGroups} />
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
