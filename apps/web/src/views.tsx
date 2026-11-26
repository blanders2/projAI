import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { compareInstances, groupRepositories, groupSessions, type GitSshCheck, type Repo, type RepositoryGroup, type Session, type Snapshot, type WorkItemLink, shortRevision, VCS_INFO } from "@projai/contracts";
import { Bot, ExternalLink, Folder, FolderGit2, GitCompare, KeyRound, Link2, Monitor, Star, Pin, Plus, RotateCw, Server, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { AddHostDialog, AddRepoDialog } from "./dialogs.tsx";
import { call, useHub } from "./hub.ts";
import { AgentWorkbench } from "./plugins.tsx";
import { AgentBadge, SessionStatusPill } from "./session/meta.tsx";
import { NewSessionDialog } from "./session/NewSessionDialog.tsx";
import { SessionMenu } from "./session/SessionMenu.tsx";
import { AssociateItemDialog, LinkChips, TrackerIcon, WorkItemsSection } from "./trackers.tsx";
import { FilesSection } from "./artifacts.tsx";
import { removeWorktree } from "./worktrees.tsx";
import { hostLabel, RepoActions, repoSync, SyncCounts, SyncDot, timeAgo } from "./repo.tsx";
import { askText, attempt, Button, cx, Field, FormDialog, IconButton, Input, MenuButton, toast } from "./ui.tsx";

function Header({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <header className="titlebar titlebar-trailing flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line px-5">
      <div className="flex min-w-0 items-center gap-2">
        <MenuButton />
        <h1 className="truncate text-[14px] font-semibold">{title}</h1>
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </header>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-6 first:mt-0">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[11.5px] font-semibold tracking-wide text-faint uppercase">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function HomeView() {
  const conn = useHub((s) => s.conn);
  return (
    <div className="flex h-full flex-col">
      <Header title="projAI" />
      <div className="flex flex-1 items-center justify-center text-muted">
        {conn === "open" ? "Pick a project in the sidebar, or create one with +." : "Connecting to the projAI hub…"}
      </div>
    </div>
  );
}

/** Completed sessions shown on a project page before "Show … older". */
const COMPLETED_SHOWN = 10;

export function ProjectView() {
  const { projectId } = useParams({ from: "/projects/$projectId" });
  const snapshot = useHub((s) => s.snapshot);
  const navigate = useNavigate();
  const [addRepo, setAddRepo] = useState(false);
  const [addFolder, setAddFolder] = useState(false);
  const [newSession, setNewSession] = useState(false);
  const [allCompleted, setAllCompleted] = useState(false);
  const project = snapshot?.projects.find((p) => p.id === projectId);
  if (!snapshot) return null;
  if (!project) return <div className="p-6 text-muted">Project not found.</div>;

  const repos = snapshot.repos.filter((r) => r.projectId === projectId);
  // Removed worktrees stay for their sessions' sake, but aren't listed.
  const active = repos.filter((r) => !r.archived);
  const groups = groupRepositories(active);
  const nameTracker = snapshot.projectTrackers.find((t) => t.id === project.nameTrackerId) ?? null;
  const folders = active.filter((r) => r.kind === "folder");
  const sessions = snapshot.sessions.filter((s) => s.projectId === projectId);
  const grouped = groupSessions(sessions);
  const sessionRow = (s: Session) => {
    const repo = repos.find((r) => r.id === s.repoId);
    const host = snapshot.hosts.find((h) => h.id === repo?.hostId);
    const hostState = snapshot.hostStates.find((h) => h.hostId === repo?.hostId);
    const HostIcon = host?.kind === "ssh" ? Server : Monitor;
    const offline = host?.kind === "ssh" && hostState?.state !== "connected";
    return (
      <div key={s.id} className="group/session flex items-center border-b border-line bg-panel last:border-b-0 hover:bg-raised">
        <Link to="/sessions/$sessionId" params={{ sessionId: s.id }} className="flex min-w-0 flex-1 items-center gap-3 py-2 pl-3">
          <AgentBadge agent={s.agent} className={s.completedAt ? "opacity-60" : undefined} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cx("min-w-0 truncate font-medium", s.completedAt && "text-muted")}>{s.title}</span>
              {s.pinnedAt && <Pin aria-label="Pinned" className="size-3 shrink-0 text-faint" />}
            </span>
            {/* Where it runs: the computer first, then the repository instance on it. */}
            <span className="flex min-w-0 items-center gap-1 text-[11.5px] text-faint">
              <span
                className={cx("inline-flex min-w-0 shrink-0 items-center gap-1", offline ? "text-warn" : "text-muted")}
                title={offline ? `${hostLabel(host)} is not connected` : `Runs on ${hostLabel(host)}`}
              >
                <HostIcon className="size-3 shrink-0" />
                <span className="max-w-[160px] truncate">{hostLabel(host)}</span>
              </span>
              <span className="min-w-0 truncate">
                · {repo?.name ?? "removed repository"}
                {/* Other locations it also works in, with their computer when it's another one. */}
                {s.locations.map((id) => {
                  const r = repos.find((x) => x.id === id);
                  if (!r) return null;
                  const h = r.hostId === repo?.hostId ? null : snapshot.hosts.find((x) => x.id === r.hostId);
                  return <span key={id}> + {r.name}{h ? ` (${hostLabel(h)})` : ""}</span>;
                })}{" "}
                · {timeAgo(s.completedAt ?? s.updatedAt)}
              </span>
            </span>
            <SessionItemTags links={snapshot.workItemLinks.filter((l) => l.sessionId === s.id)} />
          </span>
          {s.completedAt ? (
            <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-raised px-2 text-[11px] font-medium text-muted">Completed</span>
          ) : (
            <SessionStatusPill status={s.status} />
          )}
        </Link>
        <SessionMenu session={s} className="mx-2" />
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col">
      <Header
        title={
          <span className="flex min-w-0 items-center gap-2">
            {nameTracker && <TrackerIcon kind={nameTracker.kind} className="text-muted" />}
            <span className="truncate">{project.name}</span>
            {nameTracker && (
              <span className="hidden truncate font-mono text-[11.5px] font-normal text-faint sm:inline" title="Named after this tracker project">
                {nameTracker.parentName && nameTracker.kind === "planio-project" ? `${nameTracker.parentName} · ` : ""}
                {nameTracker.identifier}
              </span>
            )}
          </span>
        }
      >
        {/* The tracker projects this project is attached to, on GitHub or Plan.io. */}
        {snapshot.projectTrackers
          .filter((t) => t.projectId === projectId)
          .map((t) => (
            <a
              key={t.id}
              href={t.url}
              target="_blank"
              rel="noreferrer"
              title={`Open ${t.name} on ${t.kind === "planio-project" ? "Plan.io" : "GitHub"}`}
              className="no-drag inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted hover:bg-raised hover:text-fg"
            >
              <TrackerIcon kind={t.kind} />
              <span className="hidden max-w-[160px] truncate lg:inline">{t.kind === "planio-project" ? "Plan.io" : "GitHub"}</span>
              <ExternalLink className="size-3" />
            </a>
          ))}
        <Button
          variant="ghost"
          disabled={!!nameTracker}
          title={nameTracker ? "Named after its tracker: rename it there, and projAI follows" : undefined}
          onClick={() =>
            askText({
              title: "Rename project",
              label: "Name",
              value: project.name,
              submitLabel: "Rename",
              onSubmit: async (name) => {
                if (name !== project.name) await call("projects.rename", { projectId, name });
              },
            })
          }
        >
          Rename
        </Button>
        <Button
          variant="danger"
          onClick={async () => {
            if (!confirm(`Remove project "${project.name}"? Repositories on disk are not touched.`)) return;
            const ok = await attempt(() => call("projects.remove", { projectId }));
            if (ok) await navigate({ to: "/" });
          }}
        >
          <Trash2 className="size-3.5" /> Remove
        </Button>
      </Header>

      {/* Stand-in for the agent window until sessions land; plugins can add panels either side. */}
      <AgentWorkbench scope={{ project, repo: null, session: null }}>
      <div className="p-5">
        <Section
          title={`Repositories · ${groups.length}`}
          action={
            <span className="flex items-center gap-2">
              {/* With no folders yet, their section is just this button. */}
              {folders.length === 0 && (
                <Button variant="ghost" onClick={() => setAddFolder(true)}>
                  <Plus className="size-3.5" /> Add folder
                </Button>
              )}
              <Button onClick={() => setAddRepo(true)}>
                <Plus className="size-3.5" /> Add instance
              </Button>
            </span>
          }
        >
          {groups.length === 0 ? (
            <Empty>Add a git checkout from this computer or any other computer you've added.</Empty>
          ) : (
            <div className="flex flex-col gap-3">
              {groups.map((g) => (
                <RepositoryCard key={g.key} group={g} snapshot={snapshot} />
              ))}
            </div>
          )}
        </Section>

        {folders.length > 0 && (
          <Section
            title={`Folders · ${folders.length}`}
            action={
              <Button onClick={() => setAddFolder(true)}>
                <Plus className="size-3.5" /> Add folder
              </Button>
            }
          >
            <div className="overflow-hidden rounded-lg border border-line">
              {folders.map((f) => (
                <FolderRow key={f.id} folder={f} snapshot={snapshot} />
              ))}
            </div>
          </Section>
        )}

        <FilesSection projectId={projectId} snapshot={snapshot} />

        <WorkItemsSection projectId={projectId} snapshot={snapshot} />

        <Section
          title={`Sessions · ${grouped.pinned.length + grouped.open.length}`}
          action={
            <Button disabled={active.length === 0} onClick={() => setNewSession(true)}>
              <Plus className="size-3.5" /> New session
            </Button>
          }
        >
          {sessions.length === 0 ? (
            <Empty>
              <Bot className="mb-1 size-4" />
              {repos.length === 0
                ? "Add a repository instance or a folder, then start Claude Code, OpenCode, Gemini or Grok in it."
                : "Start an agent session in one of this project's repositories or folders."}
            </Empty>
          ) : (
            <div className="flex flex-col gap-3">
              {grouped.pinned.length + grouped.open.length > 0 && (
                <div className="overflow-hidden rounded-lg border border-line">
                  {grouped.pinned.map(sessionRow)}
                  {grouped.open.map(sessionRow)}
                </div>
              )}
              {grouped.completed.length > 0 && (
                <div className="flex flex-col gap-2">
                  <h3 className="text-[12px] font-medium text-faint">Completed · {grouped.completed.length}</h3>
                  {/* Latest first; a long history shows its most recent ones until you ask for the rest. */}
                  <div className="overflow-hidden rounded-lg border border-line">
                    {(allCompleted ? grouped.completed : grouped.completed.slice(0, COMPLETED_SHOWN)).map(sessionRow)}
                  </div>
                  {grouped.completed.length > COMPLETED_SHOWN && (
                    <button type="button" onClick={() => setAllCompleted(!allCompleted)} className="self-start text-[12px] text-faint hover:text-muted">
                      {allCompleted ? "Show fewer" : `Show ${grouped.completed.length - COMPLETED_SHOWN} older`}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </Section>
      </div>
      </AgentWorkbench>
      <AddRepoDialog projectId={projectId} open={addRepo} onOpenChange={setAddRepo} />
      <AddRepoDialog projectId={projectId} open={addFolder} onOpenChange={setAddFolder} kind="folder" />
      <NewSessionDialog projectId={projectId} open={newSession} onOpenChange={setNewSession} />
    </div>
  );
}

/** A repository, with a compact line per instance below it (where it is, its branch, and what you can do there). */
function RepositoryCard({ group, snapshot }: { group: RepositoryGroup; snapshot: Snapshot }) {
  const cmp = compareInstances(group.instances, snapshot.repoStatuses, snapshot.hosts);
  return (
    <div className="overflow-hidden rounded-lg border border-line">
      <div className="flex min-w-0 items-center gap-2 border-b border-line bg-raised/40 px-3 py-1.5">
        <FolderGit2 className="size-4 shrink-0 text-faint" />
        <span className="shrink-0 font-medium">{group.name}</span>
        <span className="min-w-0 truncate font-mono text-[11px] text-faint" title={group.remoteUrl ?? undefined}>
          {group.remoteUrl ?? "no remote"}
        </span>
        {cmp.kind !== "single" && (
          <span
            className={cx(
              "ml-auto hidden shrink-0 truncate text-[11.5px] sm:block",
              cmp.kind === "in-sync" ? "text-ok" : cmp.kind === "differ" ? "text-warn" : "text-faint",
            )}
            title={cmp.text}
          >
            {cmp.text}
          </span>
        )}
        {group.instances.length > 1 && <CompareInstancesButton group={group} snapshot={snapshot} />}
      </div>
      {group.instances.map((r) => (
        <InstanceRow key={r.id} repo={r} groupName={group.name} snapshot={snapshot} />
      ))}
    </div>
  );
}

/** Two instances of a repository (whole, or one file in both) in your diff tool, on this computer. */
function CompareInstancesButton({ group, snapshot }: { group: RepositoryGroup; snapshot: Snapshot }) {
  const local = useHub((s) => s.client?.remote === false);
  const [open, setOpen] = useState(false);
  const [left, setLeft] = useState(group.instances[0]!.id);
  const [right, setRight] = useState(group.instances[1]!.id);
  const [file, setFile] = useState("");
  if (!local) return null;
  const name = (id: string) => {
    const r = group.instances.find((x) => x.id === id)!;
    const branch = snapshot.repoStatuses.find((s) => s.repoId === id)?.vcs?.branch;
    return `${hostLabel(snapshot.hosts.find((h) => h.id === r.hostId))}${r.name !== group.name ? ` · ${r.name}` : ""}${branch ? ` (${branch})` : ""}`;
  };
  const select = "h-8 w-full rounded-md border border-line bg-bg px-2 text-[13px] text-fg outline-none focus:border-accent";
  return (
    <>
      {/* Right of the comparison text (with two or more instances there always is one; on phones it's hidden). */}
      <IconButton label="Compare instances in your diff tool" className="ml-auto shrink-0 sm:ml-0" onClick={() => setOpen(true)}>
        <GitCompare />
      </IconButton>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={`Compare ${group.name}`}
        description="Opens both in your diff tool (Settings → General). Instances on other computers are copied here first; changes to those copies aren't sent back."
        submitLabel="Compare"
        onSubmit={async () => {
          const r = await call("compare.instances", { leftRepoId: left, rightRepoId: right, file: file.trim() || null });
          toast(`Opened: ${r.command}`);
        }}
      >
        {(
          [
            ["Left", left, setLeft],
            ["Right", right, setRight],
          ] as const
        ).map(([label, value, set]) => (
          <Field key={label} label={label}>
            <select value={value} onChange={(e) => set(e.target.value)} className={select}>
              {group.instances.map((r) => (
                <option key={r.id} value={r.id}>
                  {name(r.id)}
                </option>
              ))}
            </select>
          </Field>
        ))}
        <Field label="File (optional)" hint="A path inside the repository; leave empty to compare the whole folders.">
          <Input value={file} onChange={(e) => setFile(e.target.value)} placeholder="src/main.c" className="font-mono" />
        </Field>
      </FormDialog>
    </>
  );
}
/** Work items a repository instance or folder is associated with. */
function LocationItems({ repo, snapshot }: { repo: Repo; snapshot: Snapshot }) {
  const links = snapshot.workItemLinks.filter((l) => l.repoId === repo.id);
  return links.length ? <LinkChips links={links} snapshot={snapshot} show="items" /> : null;
}

function AssociateButton({ repo }: { repo: Repo }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton label="Associate with a work item" onClick={() => setOpen(true)}>
        <Link2 />
      </IconButton>
      {open && <AssociateItemDialog projectId={repo.projectId} target={{ repoId: repo.id }} open onOpenChange={setOpen} />}
    </>
  );
}

/** A session's work items on its row (plain text: the row itself is a link). */
function SessionItemTags({ links }: { links: WorkItemLink[] }) {
  if (!links.length) return null;
  const main = links.find((l) => l.main) ?? links[0]!;
  return (
    <span className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-faint">
      <Star className="size-3 shrink-0 fill-current text-warn" />
      <span className="truncate">
        {main.itemRef === "local" ? "" : `${main.itemRef} `}
        {main.itemTitle}
      </span>
      {links.length > 1 && <span className="shrink-0">+{links.length - 1}</span>}
    </span>
  );
}

/** A folder in the project: its name, computer and path, with open and remove. */
function FolderRow({ folder: f, snapshot }: { folder: Repo; snapshot: Snapshot }) {
  const host = snapshot.hosts.find((h) => h.id === f.hostId);
  const hostState = snapshot.hostStates.find((h) => h.hostId === f.hostId);
  const offline = host?.kind === "ssh" && hostState?.state !== "connected";
  const HostIcon = host?.kind === "ssh" ? Server : Monitor;
  return (
    <div id={`repo-${f.id}`} className="flex items-center gap-3 border-b border-line bg-panel px-3 py-2.5 last:border-b-0 target:bg-raised">
      <Folder className="size-4 shrink-0 text-faint" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2">
          <span className="font-medium">{f.name}</span>
          <span className={cx("inline-flex items-center gap-1 text-[12px]", offline ? "text-warn" : "text-muted")}>
            <HostIcon className="size-3 shrink-0" />
            {hostLabel(host)}
            {offline ? " (not connected)" : ""}
          </span>
        </div>
        <div className="mt-0.5 truncate font-mono text-[11.5px] text-faint">{f.path}</div>
        <LocationItems repo={f} snapshot={snapshot} />
      </div>
      <AssociateButton repo={f} />
      <RepoActions repo={f} />
      <IconButton
        label="Remove from project"
        onClick={async () => {
          if (confirm(`Remove the folder ${f.name} from this project? Nothing on disk changes.`)) await attempt(() => call("repos.remove", { repoId: f.id }));
        }}
      >
        <Trash2 />
      </IconButton>
    </div>
  );
}

/** One repository instance on one line: computer, branch and sync state, path, and its buttons. */
function InstanceRow({ repo: r, groupName, snapshot }: { repo: Repo; groupName: string; snapshot: Snapshot }) {
  const status = snapshot.repoStatuses.find((s) => s.repoId === r.id);
  const hostState = snapshot.hostStates.find((h) => h.hostId === r.hostId);
  const host = snapshot.hosts.find((h) => h.id === r.hostId);
  const sync = repoSync(status, hostState);
  const g = status?.vcs;
  const HostIcon = host?.kind === "ssh" ? Server : Monitor;
  const links = snapshot.workItemLinks.filter((l) => l.repoId === r.id);
  const parent = r.worktreeOf ? snapshot.repos.find((x) => x.id === r.worktreeOf) : null;
  return (
    <div id={`repo-${r.id}`} className="group border-b border-line bg-panel px-3 py-1 last:border-b-0 target:bg-raised">
      <div className="flex min-w-0 items-center gap-2">
        <SyncDot state={sync.state} detail={sync.detail} />
        <span className="inline-flex shrink-0 items-center gap-1 text-[12.5px] font-medium">
          <HostIcon className="size-3.5 shrink-0 text-faint" />
          {hostLabel(host)}
        </span>
        {r.name !== groupName && <span className="shrink-0 text-[12px] text-muted">{r.name}</span>}
        {g?.branch && (
          <span className="max-w-[180px] min-w-0 shrink truncate rounded bg-raised px-1.5 font-mono text-[11px] text-muted" title={g.upstream ? `${g.branch} → ${g.upstream}` : g.branch}>
            {g.branch}
          </span>
        )}
        <SyncCounts status={status} />
        {r.worktreeOf && (
          <span className="hidden shrink-0 rounded border border-line px-1.5 text-[10.5px] text-faint sm:inline" title={`A ${VCS_INFO[g?.vcs ?? "git"].name} ${VCS_INFO[g?.vcs ?? "git"].checkout} of ${parent?.path ?? "another instance"}`}>
            worktree
          </span>
        )}
        {links.length > 0 && (
          <span className="hidden shrink-0 text-[11px] text-faint sm:inline" title={links.map((l) => `${l.itemRef} ${l.itemTitle}`).join("\n")}>
            <Star className="mr-0.5 inline size-3 fill-current text-warn" />
            {links[0]!.itemRef === "local" ? links[0]!.itemTitle.slice(0, 24) : links[0]!.itemRef}
            {links.length > 1 ? ` +${links.length - 1}` : ""}
          </span>
        )}
        <span
          className="hidden min-w-0 flex-1 truncate font-mono text-[11px] text-faint sm:block"
          title={`${r.path}${g?.revision ? `\n${VCS_INFO[g.vcs].revision} ${shortRevision(g.revision)}` : ""}\nfetched ${timeAgo(g?.fetchedAt)}`}
        >
          {r.path}
        </span>
        <span className="ml-auto flex shrink-0 items-center">
          <AssociateButton repo={r} />
          <RepoActions repo={r} />
          {r.worktreeOf ? (
            <IconButton label="Remove this worktree (its branch stays)" onClick={() => void removeWorktree(r)}>
              <Trash2 />
            </IconButton>
          ) : (
          <IconButton
            label="Remove from project"
            onClick={async () => {
              if (confirm(`Remove the ${hostLabel(host)} instance of ${groupName} from this project? Nothing on disk changes.`))
                await attempt(() => call("repos.remove", { repoId: r.id }));
            }}
          >
            <Trash2 />
          </IconButton>
          )}
        </span>
      </div>
      {sync.detail && <div className={cx("pb-0.5 pl-4 text-[11px] break-words", sync.state === "error" ? "text-bad" : "text-warn")}>{sync.detail}</div>}
    </div>
  );
}

/** The computers projAI reaches: this one and SSH computers, with their connection state. */
export function ComputersSettings() {
  const snapshot = useHub((s) => s.snapshot);
  const [addHost, setAddHost] = useState(false);
  if (!snapshot) return null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12.5px] text-muted">Projects can hold repository instances on any of these.</p>
        <Button onClick={() => setAddHost(true)}>
          <Plus className="size-3.5" /> Add computer (SSH)
        </Button>
      </div>
      <div>
        <div className="overflow-hidden rounded-lg border border-line">
          {snapshot.hosts.map((h) => {
            const st = snapshot.hostStates.find((s) => s.hostId === h.id);
            const repoCount = snapshot.repos.filter((r) => r.hostId === h.id && !r.archived).length;
            const state = st?.state ?? "disconnected";
            return (
              <div key={h.id} className="flex items-center gap-3 border-b border-line bg-panel px-3 py-2.5 last:border-b-0">
                <span
                  className={cx(
                    "size-2 shrink-0 rounded-full",
                    state === "connected" ? "bg-ok" : state === "connecting" ? "bg-warn animate-pulse" : state === "error" ? "bg-bad" : "bg-line",
                  )}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{hostLabel(h)}</span>
                    {h.sshTarget && <span className="font-mono text-[11.5px] text-muted">{h.sshTarget}</span>}
                    {h.platform && <span className="rounded bg-raised px-1.5 text-[11px] text-muted">{h.platform}</span>}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-faint">
                    {state}
                    {st?.hostdVersion ? ` · hostd ${st.hostdVersion}` : ""} · {repoCount} repository instance{repoCount === 1 ? "" : "s"}
                  </div>
                  {st?.error && <div className="mt-0.5 text-[11.5px] break-words text-bad">{st.error}</div>}
                  {state === "connected" && <GitSshCheckRow hostId={h.id} />}
                </div>
                <IconButton label="Reconnect" onClick={() => void attempt(() => call("hosts.connect", { hostId: h.id }))}>
                  <RotateCw />
                </IconButton>
                {h.kind === "ssh" && (
                  <IconButton
                    label="Remove computer"
                    onClick={async () => {
                      if (confirm(`Remove the computer ${h.name} from projAI? Nothing on it changes.`)) await attempt(() => call("hosts.remove", { hostId: h.id }));
                    }}
                  >
                    <Trash2 />
                  </IconButton>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <AddHostDialog open={addHost} onOpenChange={setAddHost} />
    </div>
  );
}

/** Whether GitHub accepts this computer's SSH key (what git uses to fetch and push over SSH). */
function GitSshCheckRow({ hostId }: { hostId: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<GitSshCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(await call("hosts.checkGitSsh", { hostId }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };
  return (
    <div className="mt-1.5 text-[11.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <KeyRound className="size-3.5 text-faint" />
        {result ? (
          <span className={result.ok ? "text-ok" : "text-warn"}>{result.message}</span>
        ) : (
          <span className="text-faint">GitHub over SSH: not checked</span>
        )}
        <button type="button" disabled={busy} onClick={() => void check()} className="text-accent hover:underline disabled:opacity-50">
          {busy ? "Checking…" : result ? "Check again" : "Check"}
        </button>
      </div>
      {error && <div className="mt-0.5 break-words text-bad">{error}</div>}
      {result?.hint && <div className="mt-0.5 break-words text-muted">{result.hint}</div>}
      {result && result.httpsInstances.length > 0 && (
        <div className="mt-1 text-muted">
          {result.httpsInstances.length === 1 ? "This instance fetches" : "These instances fetch"} from {result.server} over HTTPS, so git uses its
          credential helper there, not the SSH key. To switch one, run this in it (use the remote's name if it isn't origin):
          {result.httpsInstances.map((i) => (
            <div key={i.repoId} className="mt-0.5 font-mono break-all text-faint">
              {i.name}: git remote set-url origin {i.sshUrl}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-lg border border-dashed border-line px-4 py-6 text-center text-[12.5px] text-muted">
      {children}
    </div>
  );
}
