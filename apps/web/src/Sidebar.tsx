import { Link, useParams } from "@tanstack/react-router";
import { Menu } from "@base-ui/react/menu";
import { Check, ChevronRight, CircleDot, Folder, FolderGit2, FolderPlus, House, Layers, MessageCircle, MoreHorizontal, Pencil, Pin, Plus, Server, Settings, Trash2, X } from "lucide-react";
import { createContext, useContext, useState } from "react";
import { activeIssues, completedChats, isChat, isVersioned, type HubSettings, type Project, type ProjectGroup, type Session, type Snapshot } from "@projai/contracts";
import { NewProjectDialog } from "./dialogs.tsx";
import { AgentBadge, SessionStatusIcon } from "./session/meta.tsx";
import { NewChatDialog, NewSessionDialog } from "./session/NewSessionDialog.tsx";
import { SessionMenu } from "./session/SessionMenu.tsx";
import { TrackerIcon } from "./trackers.tsx";
import { SidebarPluginSections } from "./plugins.tsx";
import { call, useHub } from "./hub.ts";
import { RepoActions, repoSync, SyncCounts, SyncDot } from "./repo.tsx";
import { askText, attempt, cx, IconButton } from "./ui.tsx";

export function Sidebar() {
  const snapshot = useHub((s) => s.snapshot);
  const conn = useHub((s) => s.conn);
  const client = useHub((s) => s.client);
  const [newProject, setNewProject] = useState(false);
  const [newChat, setNewChat] = useState(false);
  const [homeSession, setHomeSession] = useState<{ projectId: string; repoId: string } | null>(null);
  const params = useParams({ strict: false });

  /**
   * A session in your home folder on this computer. Sessions belong to a project, so home is a folder location: the
   * one already in a project if there is one, else in a "Home" project made for it (the first time only).
   */
  const openHomeSession = async () => {
    const found = await attempt(async () => {
      const { home } = await call("hosts.listDir", { hostId: "local", path: "~" });
      const repos = useHub.getState().snapshot?.repos ?? [];
      const existing = repos.find((r) => r.hostId === "local" && r.path === home && !r.archived);
      if (existing) return { projectId: existing.projectId, repoId: existing.id };
      const projects = useHub.getState().snapshot?.projects ?? [];
      const project = projects.find((p) => p.name === "Home") ?? (await call("projects.create", { name: "Home" }));
      const repo = await call("repos.add", { projectId: project.id, hostId: "local", path: home, name: "Home", kind: "folder" });
      return { projectId: project.id, repoId: repo.id };
    });
    if (found) setHomeSession(found);
  };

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
            aria-label="New session, chat, project or group"
            title="New session, chat, project or group"
            className="inline-flex size-6 items-center justify-center rounded text-muted hover:bg-line hover:text-fg data-[popup-open]:bg-line [&_svg]:size-3.5"
          >
            <Plus />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner align="end" sideOffset={4} className="no-drag z-50">
              <Menu.Popup className="no-drag w-[220px] rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
                <Menu.Item className={menuItem} onClick={() => void openHomeSession()}>
                  <House /> New session in ~ (home)…
                </Menu.Item>
                <Menu.Item className={menuItem} onClick={() => setNewChat(true)}>
                  <MessageCircle /> New chat…
                </Menu.Item>
                <Menu.Separator className="my-1 h-px bg-line" />
                <Menu.Item className={menuItem} onClick={() => setNewProject(true)}>
                  <FolderPlus /> New project…
                </Menu.Item>
                <Menu.Item className={menuItem} onClick={() => newGroup()}>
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
        {/* Chats have no project: their section is there without projects too. */}
        {snapshot && (snapshot.projects.length > 0 || snapshot.sessions.some(isChat)) && <ActiveWork snapshot={snapshot} />}
        {snapshot && snapshot.projects.length > 0 && <ProjectsSection snapshot={snapshot} />}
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
      <NewChatDialog open={newChat} onOpenChange={setNewChat} />
      {homeSession && (
        <NewSessionDialog
          projectId={homeSession.projectId}
          initialRepoId={homeSession.repoId}
          open
          onOpenChange={(o) => !o && setHomeSession(null)}
        />
      )}
    </aside>
  );
}

const menuItem =
  "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] outline-none data-[highlighted]:bg-raised [&_svg]:size-3.5 [&_svg]:text-muted";

/** Asks for a name and makes a sidebar group, then (optionally) does something with it, e.g. moves a project in. */
function newGroup(then?: (groupId: string) => Promise<unknown>) {
  askText({
    title: "New group",
    label: "Name",
    value: "",
    submitLabel: "Create group",
    onSubmit: async (name) => {
      const g = await call("projectGroups.create", { name });
      if (then) await then(g.id);
    },
  });
}

// ---- the sidebar's two sections: active sessions of every project, then the projects ------------------

type SidebarSection = HubSettings["sidebar"]["collapsed"][number];
const NO_FOLDS: SidebarSection[] = [];

/**
 * Whether a sidebar section is unfolded, and a toggle; kept on the hub like the other folds. An "open:<id>" entry is
 * for a part that is folded until opened: it is in the list while open.
 */
function useSectionFold(id: SidebarSection) {
  const folded = useHub((s) => s.snapshot?.settings.sidebar.collapsed ?? NO_FOLDS);
  const open = id.startsWith("open:") ? folded.includes(id) : !folded.includes(id);
  const toggle = () =>
    void attempt(() => call("settings.update", { sidebar: { collapsed: folded.includes(id) ? folded.filter((x) => x !== id) : [...folded, id] } }));
  return [open, toggle] as const;
}

function SectionHeader({ label, count, open, onToggle, waiting }: { label: string; count: number; open: boolean; onToggle: () => void; waiting?: boolean }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      title={open ? "Fold up" : "Unfold"}
      className="flex h-7 w-full items-center gap-1 rounded-md px-1 text-left hover:bg-raised"
    >
      <ChevronRight className={cx("size-3.5 shrink-0 text-faint transition-transform", open && "rotate-90")} />
      <span className="text-[11px] font-semibold tracking-wider text-faint uppercase">{label}</span>
      <span className="text-[11px] text-faint">{count}</span>
      {waiting && <span title="An agent is waiting for you" className="ml-1 size-1.5 shrink-0 rounded-full bg-warn" />}
    </button>
  );
}

/**
 * Active work, for quick access: the issues that have active (not completed) sessions, each with those sessions under
 * it, then the active sessions without an issue (`activeIssues`: a session is listed under its main issue; ones waiting
 * for you come first; chats are among them). An issue opens its page; a session opens its issue's page with it
 * selected. Completed sessions are on their issue's and project's pages, except chats, which have neither: they are
 * listed at the bottom, folded until opened.
 */
function ActiveWork({ snapshot }: { snapshot: Snapshot }) {
  const [open, toggle] = useSectionFold("sessions");
  const [doneOpen, toggleDone] = useSectionFold("open:completedChats");
  const { issues, loose } = activeIssues(snapshot.sessions, snapshot.workItemLinks);
  const done = completedChats(snapshot.sessions);
  const projectName = (id: string | null) => snapshot.projects.find((p) => p.id === id)?.name ?? "";
  const row = (s: Session, issueKey?: string) => (
    <SessionRow key={s.id} session={s} issueKey={issueKey} project={projectName(s.projectId)} repoName={snapshot.repos.find((r) => r.id === s.repoId)?.name ?? ""} />
  );
  const waiting = issues.some((i) => i.waiting) || loose.some((s) => s.status === "awaiting-approval");
  return (
    <section aria-label="Active issues and sessions" className="mt-1.5">
      <SectionHeader label="Issues" count={issues.length + loose.length} open={open} onToggle={toggle} waiting={!open && waiting} />
      {open && issues.length + loose.length === 0 && (
        <p className="px-2.5 py-1 text-[12px] text-faint">Nothing active. Start a session from a project (+) or an issue, or a chat from the + above.</p>
      )}
      {open &&
        issues.map((i) => (
          <div key={i.itemKey}>
            <Link
              to="/issues/$itemKey"
              params={{ itemKey: i.itemKey }}
              activeOptions={{ includeSearch: false }}
              title={`${i.link.itemRef === "local" ? "" : `${i.link.itemRef} `}${i.link.itemTitle} — ${projectName(i.link.projectId)}`}
              className="flex h-7 items-center gap-2 rounded-md pr-1.5 pl-2 text-[12.5px] text-fg hover:bg-raised [&.active]:bg-raised"
            >
              <CircleDot className="size-3.5 shrink-0 text-faint" />
              {i.link.itemRef !== "local" && <span className="shrink-0 font-mono text-[11px] text-faint">{i.link.itemRef}</span>}
              <span className="min-w-0 flex-1 truncate font-medium">{i.link.itemTitle}</span>
              <span className="max-w-[84px] shrink-0 truncate text-[11px] text-faint">{projectName(i.link.projectId)}</span>
              {i.waiting && <span title="An agent is waiting for you" className="mr-2 size-1.5 shrink-0 rounded-full bg-warn" />}
            </Link>
            <div className="ml-3.5 border-l border-line pl-1">{i.sessions.map((s) => row(s, i.itemKey))}</div>
          </div>
        ))}
      {open && loose.length > 0 && (
        <>
          {issues.length > 0 && <p className="px-2 pt-1.5 text-[11px] text-faint">No issue · {loose.length}</p>}
          {loose.map((s) => row(s))}
        </>
      )}
      {open && done.length > 0 && (
        <>
          <button
            type="button"
            onClick={toggleDone}
            title={doneOpen ? "Fold up" : "Show completed chats"}
            className="flex h-6 w-full items-center gap-1 rounded-md px-2 pt-1 text-left text-[11px] text-faint hover:text-muted"
          >
            <ChevronRight className={cx("size-3 shrink-0 transition-transform", doneOpen && "rotate-90")} />
            Completed chats · {done.length}
          </button>
          {doneOpen && done.map((s) => row(s))}
        </>
      )}
    </section>
  );
}

function ProjectsSection({ snapshot }: { snapshot: Snapshot }) {
  const [open, toggle] = useSectionFold("projects");
  return (
    <section aria-label="Projects" className="mt-2 border-t border-line pt-1.5">
      <SectionHeader label="Projects" count={snapshot.projects.length} open={open} onToggle={toggle} />
      {open && <ProjectTree snapshot={snapshot} />}
    </section>
  );
}

/** Groups first (each can be folded up), then the projects that aren't in one. */
// ---- drag and drop: a project onto a group (or out of groups) -------------------------------

const DRAG_TYPE = "application/x-projai-project";
/** The project being dragged and the drop target under it ("" = no group). */
type Drag = { projectId: string | null; over: string | null; setProject: (id: string | null) => void; setOver: (id: string | null) => void };
const DragContext = createContext<Drag>({ projectId: null, over: null, setProject: () => {}, setOver: () => {} });

/** Drop-target handlers for a group (or "" for no group). */
function useDropTarget(groupId: string) {
  const drag = useContext(DragContext);
  const ours = (e: React.DragEvent) => e.dataTransfer.types.includes(DRAG_TYPE);
  return {
    active: drag.projectId !== null && drag.over === groupId,
    handlers: {
      onDragOver: (e: React.DragEvent) => {
        if (!ours(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (drag.over !== groupId) drag.setOver(groupId);
      },
      onDragLeave: (e: React.DragEvent) => {
        // Only when leaving the target itself, not moving between its children.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && drag.over === groupId) drag.setOver(null);
      },
      onDrop: (e: React.DragEvent) => {
        const projectId = e.dataTransfer.getData(DRAG_TYPE);
        drag.setOver(null);
        drag.setProject(null);
        if (!projectId) return;
        e.preventDefault();
        void attempt(() => call("projects.setGroup", { projectId, groupId: groupId || null }));
      },
    },
  };
}

function ProjectTree({ snapshot }: { snapshot: Snapshot }) {
  const groups = snapshot.projectGroups;
  const grouped = new Set(groups.map((g) => g.id));
  const loose = snapshot.projects.filter((p) => !p.groupId || !grouped.has(p.groupId));
  const [projectId, setProject] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const dragged = snapshot.projects.find((p) => p.id === projectId);
  return (
    <DragContext.Provider value={{ projectId, over, setProject, setOver }}>
      {groups.map((g) => (
        <GroupSection key={g.id} group={g} projects={snapshot.projects.filter((p) => p.groupId === g.id)} snapshot={snapshot} />
      ))}
      {groups.length > 0 && <LooseProjects projects={loose} snapshot={snapshot} showDropStrip={!!dragged?.groupId && grouped.has(dragged.groupId)} />}
      {groups.length === 0 && loose.map((p) => <ProjectItem key={p.id} project={p} snapshot={snapshot} />)}
    </DragContext.Provider>
  );
}

/** Projects without a group; dropping one here takes it out of its group. */
function LooseProjects({ projects, snapshot, showDropStrip }: { projects: Project[]; snapshot: Snapshot; showDropStrip: boolean }) {
  const { active, handlers } = useDropTarget("");
  return (
    <div {...handlers} className={cx("mt-2 rounded-md pb-1", active && "bg-accent/10 ring-1 ring-accent/60")}>
      {(projects.length > 0 || showDropStrip) && <div className="mx-2 border-t border-line" />}
      {showDropStrip && (
        <div className={cx("mx-1.5 mt-1.5 rounded-md border border-dashed px-2 py-1.5 text-[11.5px]", active ? "border-accent text-fg" : "border-line text-faint")}>
          Drop here for no group
        </div>
      )}
      {projects.map((p) => (
        <ProjectItem key={p.id} project={p} snapshot={snapshot} />
      ))}
    </div>
  );
}

function GroupSection({ group, projects, snapshot }: { group: ProjectGroup; projects: Project[]; snapshot: Snapshot }) {
  const open = !group.collapsed;
  // The whole group (header and its projects) takes a dropped project, folded up or not.
  const { active, handlers } = useDropTarget(group.id);
  return (
    <div {...handlers} data-group={group.name} className={cx("mt-2 rounded-md", active && "bg-accent/10 ring-1 ring-accent/60")}>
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
                  onClick={() =>
                    askText({
                      title: "Rename group",
                      label: "Name",
                      value: group.name,
                      submitLabel: "Rename",
                      onSubmit: async (name) => {
                        if (name !== group.name) await call("projectGroups.rename", { groupId: group.id, name });
                      },
                    })
                  }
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
              onClick={() => newGroup((groupId) => call("projects.setGroup", { projectId: project.id, groupId }))}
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
  const drag = useContext(DragContext);
  const [newSession, setNewSession] = useState(false);
  const params = useParams({ strict: false });
  // Repository instances first, then folders.
  const repos = snapshot.repos.filter((r) => r.projectId === project.id && !r.archived).sort((a, b) => Number(!isVersioned(a)) - Number(!isVersioned(b)));
  const active = params.projectId === project.id;
  // Tracker projects carry their tracker's icon.
  const tracker = snapshot.projectTrackers.find((t) => t.id === project.nameTrackerId);

  return (
    <div className="mt-1">
      <div
        // Drag a project onto a group to move it there.
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_TYPE, project.id);
          e.dataTransfer.effectAllowed = "move";
          drag.setProject(project.id);
        }}
        onDragEnd={() => {
          drag.setProject(null);
          drag.setOver(null);
        }}
        data-project={project.name}
        className={cx(
          "group flex h-8 items-center gap-1 rounded-md pr-1 pl-1 hover:bg-raised",
          active && "bg-raised",
          drag.projectId === project.id && "opacity-50",
        )}
      >
        <IconButton label={open ? "Collapse" : "Expand"} onClick={() => setOpen(!open)} className="size-5">
          <ChevronRight className={cx("transition-transform", open && "rotate-90")} />
        </IconButton>
        <Link
          to="/projects/$projectId"
          params={{ projectId: project.id }}
          // The row is dragged, not the link (which would drag its URL).
          draggable={false}
          className="flex min-w-0 flex-1 items-center gap-2 font-medium"
        >
          {tracker && <TrackerIcon kind={tracker.kind} className="text-faint" />}
          <span className="truncate">{project.name}</span>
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
        </div>
      )}
    </div>
  );
}

/** A session in the sidebar. Under an issue (`issueKey`), it opens the issue's page with the session selected. */
function SessionRow({ session: s, project, repoName, issueKey }: { session: Session; project: string; repoName: string; issueKey?: string }) {
  const cls = cx(
    "flex h-7 items-center gap-2 rounded-md pr-1.5 pl-2 text-[12.5px] hover:bg-raised hover:text-fg [&.active]:bg-raised [&.active]:text-fg",
    s.completedAt ? "text-faint" : "text-muted",
  );
  const body = (
    <>
      <AgentBadge agent={s.agent} className={s.completedAt ? "opacity-60" : undefined} />
      <span className={cx("min-w-0 flex-1 truncate", s.completedAt && "line-through decoration-faint/60")}>{s.title}</span>
      {!issueKey && <span className="max-w-[84px] shrink-0 truncate text-[11px] text-faint group-hover/session:invisible">{project}</span>}
      {s.pinnedAt && <Pin aria-label="Pinned" className="size-3 shrink-0 text-faint group-hover/session:invisible" />}
      <span className="flex w-6 shrink-0 justify-center group-hover/session:invisible">
        <SessionStatusIcon status={s.status} />
      </span>
    </>
  );
  // A chat's row has no project name.
  const title = isChat(s) ? `${s.title} — chat` : `${s.title} — ${project} · ${repoName}`;
  return (
    <div className="group/session relative">
      {issueKey ? (
        <Link to="/issues/$itemKey" params={{ itemKey: issueKey }} search={{ session: s.id }} title={title} className={cls}>
          {body}
        </Link>
      ) : (
        <Link to="/sessions/$sessionId" params={{ sessionId: s.id }} title={title} className={cls}>
          {body}
        </Link>
      )}
      {/* Outside the link, so the menu and its rename dialog don't navigate. */}
      <SessionMenu session={s} className="invisible absolute top-0.5 right-1 group-hover/session:visible data-[popup-open]:visible" />
    </div>
  );
}
