import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { Bot, FolderGit2, Plus, RotateCw, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { AddHostDialog, AddRepoDialog } from "./dialogs.tsx";
import { call, useHub } from "./hub.ts";
import { AgentWorkbench } from "./plugins.tsx";
import { AgentBadge, SessionStatusPill } from "./session/meta.tsx";
import { NewSessionDialog } from "./session/NewSessionDialog.tsx";
import { hostLabel, RepoActions, repoSync, SyncCounts, SyncDot, timeAgo } from "./repo.tsx";
import { attempt, Button, cx, IconButton, MenuButton } from "./ui.tsx";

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

export function ProjectView() {
  const { projectId } = useParams({ from: "/projects/$projectId" });
  const snapshot = useHub((s) => s.snapshot);
  const navigate = useNavigate();
  const [addRepo, setAddRepo] = useState(false);
  const [newSession, setNewSession] = useState(false);
  const project = snapshot?.projects.find((p) => p.id === projectId);
  if (!snapshot) return null;
  if (!project) return <div className="p-6 text-muted">Project not found.</div>;

  const repos = snapshot.repos.filter((r) => r.projectId === projectId);
  const sessions = snapshot.sessions.filter((s) => s.projectId === projectId);

  return (
    <div className="flex h-full flex-col">
      <Header title={project.name}>
        <Button
          variant="ghost"
          onClick={async () => {
            const name = prompt("Rename project", project.name)?.trim();
            if (name && name !== project.name) await attempt(() => call("projects.rename", { projectId, name }));
          }}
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
          title={`Repositories · ${repos.length}`}
          action={
            <Button onClick={() => setAddRepo(true)}>
              <Plus className="size-3.5" /> Add repository
            </Button>
          }
        >
          {repos.length === 0 ? (
            <Empty>Add a git checkout from this computer or any SSH host.</Empty>
          ) : (
            <div className="overflow-hidden rounded-lg border border-line">
              {repos.map((r) => {
                const status = snapshot.repoStatuses.find((s) => s.repoId === r.id);
                const hostState = snapshot.hostStates.find((h) => h.hostId === r.hostId);
                const host = snapshot.hosts.find((h) => h.id === r.hostId);
                const sync = repoSync(status, hostState);
                const g = status?.git;
                return (
                  <div
                    key={r.id}
                    id={`repo-${r.id}`}
                    className="group flex items-center gap-3 border-b border-line bg-panel px-3 py-2.5 last:border-b-0 target:bg-raised"
                  >
                    <SyncDot state={sync.state} detail={sync.detail} />
                    <FolderGit2 className="size-4 shrink-0 text-faint" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{r.name}</span>
                        {g?.branch && <span className="rounded bg-raised px-1.5 font-mono text-[11px] text-muted">{g.branch}</span>}
                        {g?.upstream && <span className="font-mono text-[11px] text-faint">→ {g.upstream}</span>}
                        <SyncCounts status={status} />
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11.5px] text-faint">
                        {hostLabel(host)} · {r.path}
                      </div>
                      {sync.detail && <div className={cx("mt-0.5 text-[11.5px]", sync.state === "error" ? "text-bad" : "text-warn")}>{sync.detail}</div>}
                    </div>
                    <span className="hidden text-[11px] text-faint sm:block" title="Last successful fetch">
                      fetched {timeAgo(g?.fetchedAt)}
                    </span>
                    <RepoActions repo={r} />
                    <IconButton
                      label="Remove from project"
                      onClick={async () => {
                        if (confirm(`Remove ${r.name} from this project? Nothing on disk changes.`))
                          await attempt(() => call("repos.remove", { repoId: r.id }));
                      }}
                    >
                      <Trash2 />
                    </IconButton>
                  </div>
                );
              })}
            </div>
          )}
        </Section>

        <Section
          title={`Sessions · ${sessions.length}`}
          action={
            <Button disabled={repos.length === 0} onClick={() => setNewSession(true)}>
              <Plus className="size-3.5" /> New session
            </Button>
          }
        >
          {sessions.length === 0 ? (
            <Empty>
              <Bot className="mb-1 size-4" />
              {repos.length === 0
                ? "Add a repository, then start Claude Code, OpenCode, Gemini or Grok in it."
                : "Start an agent session in one of this project's repositories."}
            </Empty>
          ) : (
            <div className="overflow-hidden rounded-lg border border-line">
              {sessions.map((s) => (
                <Link
                  key={s.id}
                  to="/sessions/$sessionId"
                  params={{ sessionId: s.id }}
                  className="flex items-center gap-3 border-b border-line bg-panel px-3 py-2.5 last:border-b-0 hover:bg-raised"
                >
                  <AgentBadge agent={s.agent} />
                  <span className="min-w-0 flex-1 truncate font-medium">{s.title}</span>
                  <span className="hidden truncate text-[11.5px] text-faint sm:block">
                    {repos.find((r) => r.id === s.repoId)?.name} · {timeAgo(s.updatedAt)}
                  </span>
                  <SessionStatusPill status={s.status} />
                </Link>
              ))}
            </div>
          )}
        </Section>
      </div>
      </AgentWorkbench>
      <AddRepoDialog projectId={projectId} open={addRepo} onOpenChange={setAddRepo} />
      <NewSessionDialog projectId={projectId} open={newSession} onOpenChange={setNewSession} />
    </div>
  );
}

export function HostsView() {
  const snapshot = useHub((s) => s.snapshot);
  const [addHost, setAddHost] = useState(false);
  if (!snapshot) return null;
  return (
    <div className="flex h-full flex-col">
      <Header title="Hosts">
        <Button onClick={() => setAddHost(true)}>
          <Plus className="size-3.5" /> Add SSH host
        </Button>
      </Header>
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <div className="overflow-hidden rounded-lg border border-line">
          {snapshot.hosts.map((h) => {
            const st = snapshot.hostStates.find((s) => s.hostId === h.id);
            const repoCount = snapshot.repos.filter((r) => r.hostId === h.id).length;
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
                    {st?.hostdVersion ? ` · hostd ${st.hostdVersion}` : ""} · {repoCount} repo(s)
                  </div>
                  {st?.error && <div className="mt-0.5 text-[11.5px] break-words text-bad">{st.error}</div>}
                </div>
                <IconButton label="Reconnect" onClick={() => void attempt(() => call("hosts.connect", { hostId: h.id }))}>
                  <RotateCw />
                </IconButton>
                {h.kind === "ssh" && (
                  <IconButton
                    label="Remove host"
                    onClick={async () => {
                      if (confirm(`Remove host ${h.name}?`)) await attempt(() => call("hosts.remove", { hostId: h.id }));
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

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-lg border border-dashed border-line px-4 py-6 text-center text-[12.5px] text-muted">
      {children}
    </div>
  );
}
