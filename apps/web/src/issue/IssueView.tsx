import { groupSessions, type Session, type Snapshot, type WorkItem } from "@projai/contracts";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { CircleCheck, Clock, ExternalLink, FolderTree, Loader2, PanelRightClose, PanelRightOpen, Play, Server, Monitor, Star } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { call, useHub } from "../hub.ts";
import { clearSessionNotifications } from "../notifications.ts";
import { hostLabel, timeAgo } from "../repo.tsx";
import { DetailsPanel, useSessionPanel } from "../session/DetailsPanel.tsx";
import { AgentBadge, SessionStatusPill } from "../session/meta.tsx";
import { NewSessionDialog } from "../session/NewSessionDialog.tsx";
import { openTarget } from "../session/open.ts";
import { OpenButton, Where } from "../session/SessionView.tsx";
import { SessionMenu } from "../session/SessionMenu.tsx";
import { fmtHours, IssueActionsMenu, itemFromLink, KindIcon, LinkChips, TrackerIcon } from "../trackers.tsx";
import { cx, IconButton, MenuButton } from "../ui.tsx";
import { CreateWorktreesDialog, itemWorktrees, removeWorktree } from "../worktrees.tsx";

/**
 * An issue's page: the issue itself (from its tracker, or the project's own), its sessions with one selected, the
 * time spent and its worktrees. Clicking a session anywhere opens its main issue's page with it selected
 * (`/issues/<key>?session=<id>`); the selected session's Open button and status are in its row, and its Details panel
 * (where it runs, changes, worktree) is on the right, as on the session page.
 */
export function IssueView() {
  const { itemKey } = useParams({ from: "/issues/$itemKey" });
  const { session: wanted } = useSearch({ from: "/issues/$itemKey" });
  const navigate = useNavigate();
  const snapshot = useHub((s) => s.snapshot);
  const remote = useHub((s) => s.client?.remote ?? false);
  const { item, error, loading } = useIssue(itemKey);
  const panel = useSessionPanel();
  const [phoneDetails, setPhoneDetails] = useState(false);

  const links = snapshot?.workItemLinks.filter((l) => l.itemKey === itemKey) ?? [];
  const sessionIds = new Set(links.filter((l) => l.sessionId).map((l) => l.sessionId!));
  const { pinned, open, completed } = groupSessions(snapshot?.sessions.filter((s) => sessionIds.has(s.id)) ?? []);
  const all = [...pinned, ...open, ...completed];
  const selected = all.find((s) => s.id === wanted) ?? all[0];
  const time = useIssueTime(item, all);

  // Looking at a session answers its notification.
  useEffect(() => {
    if (selected) void clearSessionNotifications(selected.id);
  }, [selected?.id, selected?.status]);

  if (!snapshot) return null;
  if (!item) {
    return loading ? (
      <p className="flex items-center gap-2 p-6 text-muted">
        <Loader2 className="size-4 animate-spin" /> Loading the issue…
      </p>
    ) : (
      <div className="p-6 text-muted">{error ?? "Issue not found."}</div>
    );
  }
  const project = snapshot.projects.find((p) => p.id === item.projectId);
  const tracker = snapshot.projectTrackers.find((t) => t.id === item.trackerId);
  const select = (s: Session) => void navigate({ to: "/issues/$itemKey", params: { itemKey }, search: { session: s.id }, replace: true });
  const mainSelected = selected && links.some((l) => l.sessionId === selected.id && l.main);

  return (
    <div className="flex h-full flex-col">
      <header className="titlebar titlebar-trailing flex h-11 shrink-0 items-center gap-2.5 border-b border-line px-5">
        <MenuButton />
        <KindIcon kind={item.kind} />
        {item.ref !== "local" && <span className="shrink-0 font-mono text-[12px] text-faint">{item.ref}</span>}
        <h1 className={cx("min-w-0 truncate text-[14px] font-semibold", !item.open && "text-muted line-through")} title={item.title}>
          {item.title}
        </h1>
        <span className="hidden h-5 shrink-0 items-center rounded-full bg-raised px-2 text-[11px] font-medium text-muted sm:inline-flex">{item.status}</span>
        <span className="ml-auto" />
        {item.url && (
          <a href={item.url} target="_blank" rel="noreferrer" title="Open on the tracker" className="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-fg">
            <ExternalLink className="size-3.5" />
          </a>
        )}
        <IssueActionsMenu item={item} snapshot={snapshot} sessionId={mainSelected ? selected.id : null} className="size-7" />
        {selected && (
          <>
            <IconButton label={panel.open ? "Hide session details" : "Show session details"} className="hidden md:inline-flex" onClick={() => panel.setOpen(!panel.open)}>
              {panel.open ? <PanelRightClose /> : <PanelRightOpen />}
            </IconButton>
            <IconButton label="Session details" className="md:hidden" onClick={() => setPhoneDetails(true)}>
              <PanelRightOpen />
            </IconButton>
          </>
        )}
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-[820px] flex-col gap-6 px-5 py-6">
            <section className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-faint">
                {project && (
                  <Link to="/projects/$projectId" params={{ projectId: project.id }} className="font-medium text-muted hover:text-fg hover:underline">
                    {project.name}
                  </Link>
                )}
                <span className="inline-flex items-center gap-1.5">
                  {tracker ? (
                    <>
                      <TrackerIcon kind={tracker.kind} /> {tracker.identifier}
                    </>
                  ) : (
                    "project's own"
                  )}
                </span>
                {item.kind && <span>{item.kind}</span>}
                {item.repository && <span className="font-mono">{item.repository}</span>}
                {item.assignee && <span>@{item.assignee}</span>}
                {item.labels.map((l) => (
                  <span key={l} className="rounded bg-raised px-1.5 text-muted">
                    {l}
                  </span>
                ))}
                {item.updatedAt && <span>updated {timeAgo(item.updatedAt)}</span>}
              </div>
              {error && <p className="text-[12px] text-warn">Couldn't load it from the tracker ({error}); showing the copy projAI keeps.</p>}
              {item.description?.trim() ? (
                <div className="max-h-[360px] overflow-y-auto rounded-lg border border-line bg-panel px-4 py-3 text-[13px] break-words whitespace-pre-wrap">{item.description.trim()}</div>
              ) : (
                !error && <p className="text-[12.5px] text-faint">No description.</p>
              )}
            </section>

            <SessionsSection item={item} snapshot={snapshot} sessions={all} completedFrom={pinned.length + open.length} selected={selected} onSelect={select} time={time} remote={remote} />
            <TimeSection time={time} />
            <WorktreesSection item={item} snapshot={snapshot} />
          </div>
        </div>
        {selected && <DetailsPanel session={selected} phoneOpen={phoneDetails} onPhoneClose={() => setPhoneDetails(false)} />}
      </div>
    </div>
  );
}

/** The issue: the project's own from the snapshot (live), a tracker's fetched now, else the copy its associations keep. */
function useIssue(itemKey: string): { item: WorkItem | null; error: string | null; loading: boolean } {
  const conn = useHub((s) => s.conn);
  const local = useHub((s) => s.snapshot?.localWorkItems.find((i) => i.key === itemKey));
  const link = useHub((s) => s.snapshot?.workItemLinks.find((l) => l.itemKey === itemKey));
  const [fetched, setFetched] = useState<{ key: string; item: WorkItem | null; error: string | null } | null>(null);
  useEffect(() => {
    if (local || conn !== "open") return;
    let live = true;
    void call("workItems.get", { key: itemKey })
      .then((r) => live && setFetched({ key: itemKey, ...r }))
      .catch((e: Error) => live && setFetched({ key: itemKey, item: null, error: e.message }));
    return () => {
      live = false;
    };
  }, [itemKey, conn, !!local]);
  if (local) return { item: local, error: null, loading: false };
  const mine = fetched?.key === itemKey ? fetched : null;
  return { item: mine?.item ?? (link ? itemFromLink(link) : null), error: mine?.error ?? null, loading: !mine };
}

type ItemTime = Awaited<ReturnType<typeof loadTime>>;
const loadTime = (item: WorkItem) => call("workItems.time", { projectId: item.projectId, itemKey: item.key });

/** Time on the issue (sessions that have it as main issue), looked at again when a session finishes a turn. */
function useIssueTime(item: WorkItem | null, sessions: Session[]): ItemTime | null {
  const [time, setTime] = useState<ItemTime | null>(null);
  const stamp = sessions.map((s) => `${s.id}:${s.status}`).join();
  useEffect(() => {
    if (!item) return;
    void loadTime(item)
      .then(setTime)
      .catch(() => setTime(null));
  }, [item?.key, stamp]);
  return time;
}

function SectionTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <h2 className="text-[11.5px] font-semibold tracking-wide text-faint uppercase">{title}</h2>
      <span className="ml-auto flex items-center gap-3">{children}</span>
    </div>
  );
}

function SessionsSection({
  item,
  snapshot,
  sessions,
  completedFrom,
  selected,
  onSelect,
  time,
  remote,
}: {
  item: WorkItem;
  snapshot: Snapshot;
  sessions: Session[];
  completedFrom: number;
  selected: Session | undefined;
  onSelect: (s: Session) => void;
  time: ItemTime | null;
  remote: boolean;
}) {
  const [starting, setStarting] = useState(false);
  return (
    <section>
      <SectionTitle title={`Sessions · ${sessions.length}`}>
        <button type="button" onClick={() => setStarting(true)} className="inline-flex items-center gap-1 text-[12px] text-accent hover:underline">
          <Play className="size-3" /> Start a session…
        </button>
      </SectionTitle>
      {sessions.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-4 text-center text-[12.5px] text-muted">No sessions on this issue yet.</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {sessions.map((s, i) => (
            <div key={s.id}>
              {i === completedFrom && <p className="mt-2 mb-1 text-[11px] text-faint">Completed</p>}
              <SessionCard
                session={s}
                snapshot={snapshot}
                main={snapshot.workItemLinks.some((l) => l.sessionId === s.id && l.itemKey === item.key && l.main)}
                ms={time?.sessions.find((t) => t.sessionId === s.id)}
                selected={s.id === selected?.id}
                onSelect={() => onSelect(s)}
                remote={remote}
              />
            </div>
          ))}
        </div>
      )}
      {starting && <NewSessionDialog projectId={item.projectId} fromItem={item} open onOpenChange={() => setStarting(false)} />}
    </section>
  );
}

/** A session of the issue: one line, and when selected, what it is doing and its Open button. */
function SessionCard({
  session: s,
  snapshot,
  main,
  ms,
  selected,
  onSelect,
  remote,
}: {
  session: Session;
  snapshot: Snapshot;
  main: boolean;
  ms: { agentMs: number; youMs: number } | undefined;
  selected: boolean;
  onSelect: () => void;
  remote: boolean;
}) {
  const repo = snapshot.repos.find((r) => r.id === s.repoId);
  const host = snapshot.hosts.find((h) => h.id === repo?.hostId);
  const HostIcon = host?.kind === "ssh" ? Server : Monitor;
  const target = openTarget(s, host, snapshot.settings.claudeOpenIn);
  const mainLink = !main ? snapshot.workItemLinks.find((l) => l.sessionId === s.id && l.main) : undefined;
  return (
    <div className={cx("rounded-lg border bg-panel", selected ? "border-accent/60" : "border-line")}>
      <div className="flex items-center gap-2 px-3 py-2">
        <button type="button" onClick={onSelect} className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-pressed={selected}>
          <AgentBadge agent={s.agent} className={s.completedAt ? "opacity-60" : undefined} />
          <span className={cx("min-w-0 truncate text-[13px] font-medium", s.completedAt && "text-muted")}>{s.title}</span>
          <span className="hidden min-w-0 shrink items-center gap-1 truncate text-[11.5px] text-faint sm:inline-flex">
            <HostIcon className="size-3 shrink-0" />
            <span className="truncate">
              {repo?.name ?? "removed location"} · {hostLabel(host)}
            </span>
          </span>
          {ms && ms.agentMs + ms.youMs > 0 && (
            <span className="shrink-0 text-[11.5px] text-faint" title="Agent and your time in this session">
              {fmtHours(ms.agentMs + ms.youMs)}
            </span>
          )}
          <span className="ml-auto shrink-0">
            {s.completedAt ? (
              <span className="inline-flex h-5 items-center gap-1 rounded-full bg-raised px-2 text-[11px] font-medium text-muted">
                <CircleCheck className="size-3" /> Completed
              </span>
            ) : (
              <SessionStatusPill status={s.status} />
            )}
          </span>
        </button>
        <SessionMenu session={s} />
      </div>
      {selected && (
        <div className="flex flex-col gap-2.5 border-t border-line px-3 py-2.5">
          <Where session={s} target={target} remote={remote} />
          <div className="flex flex-wrap items-center gap-2">
            {!remote && <OpenButton session={s} target={target} canUseApp={s.agent === "claude" && host?.kind === "local"} />}
            <span className="text-[11.5px] text-faint">Started {timeAgo(s.createdAt)} · last activity {timeAgo(s.updatedAt)}</span>
          </div>
          {mainLink && (
            <p className="inline-flex flex-wrap items-center gap-1 text-[11.5px] text-faint">
              <Star className="size-3" /> Its main issue is
              <Link to="/issues/$itemKey" params={{ itemKey: mainLink.itemKey }} search={{ session: s.id }} className="text-accent hover:underline">
                {mainLink.itemRef === "local" ? "" : `${mainLink.itemRef} `}
                {mainLink.itemTitle}
              </Link>
              (time goes there).
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function TimeSection({ time }: { time: ItemTime | null }) {
  if (!time || time.sessions.length === 0) return null;
  const agent = time.sessions.reduce((a, s) => a + s.agentMs, 0);
  const you = time.sessions.reduce((a, s) => a + s.youMs, 0);
  return (
    <section>
      <SectionTitle title="Time" />
      <div className="flex flex-col gap-2 rounded-lg border border-line bg-panel px-3 py-2.5 text-[12.5px]">
        <p className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Clock className="size-3.5 text-faint" /> {fmtHours(agent + you)} in sessions
          </span>
          <span className="text-muted">agent {fmtHours(agent)} · you {fmtHours(you)}</span>
          <span className="text-muted">{time.loggedHours} h logged</span>
        </p>
        {time.byDay.length > 0 && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-faint">
            {time.byDay.map((d) => (
              <span key={d.date}>
                {d.date}: {fmtHours(d.agentMs + d.youMs)}
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/** The issue's worktrees, and the repository instances and folders associated with it. */
function WorktreesSection({ item, snapshot }: { item: WorkItem; snapshot: Snapshot }) {
  const [creating, setCreating] = useState(false);
  const worktrees = itemWorktrees(snapshot, item.key);
  const others = snapshot.workItemLinks.filter((l) => l.itemKey === item.key && l.repoId && !worktrees.some((w) => w.id === l.repoId));
  return (
    <section>
      <SectionTitle title="Worktrees and locations">
        <button type="button" onClick={() => setCreating(true)} className="inline-flex items-center gap-1 text-[12px] text-accent hover:underline">
          <FolderTree className="size-3" /> Create worktrees…
        </button>
      </SectionTitle>
      {worktrees.length === 0 && others.length === 0 && <p className="text-[12.5px] text-faint">None yet.</p>}
      {worktrees.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {worktrees.map((w) => {
            const branch = snapshot.repoStatuses.find((s) => s.repoId === w.id)?.vcs?.branch;
            return (
              <li key={w.id} className="group/wt flex min-w-0 items-center gap-2 rounded-lg border border-line bg-panel px-3 py-2 text-[12.5px]">
                <FolderTree className="size-3.5 shrink-0 text-faint" />
                <span className="font-medium">{w.name}</span>
                {branch && <span className="max-w-[40%] truncate rounded bg-raised px-1.5 font-mono text-[11px] text-muted">{branch}</span>}
                <span className="min-w-0 flex-1 truncate text-[11.5px] text-faint">{hostLabel(snapshot.hosts.find((h) => h.id === w.hostId))}</span>
                <button type="button" onClick={() => void removeWorktree(w)} className="shrink-0 text-[11.5px] text-accent opacity-0 group-hover/wt:opacity-100 hover:underline max-md:opacity-100">
                  Remove…
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {others.length > 0 && <LinkChips links={others} snapshot={snapshot} show="targets" />}
      {creating && <CreateWorktreesDialog item={item} onClose={() => setCreating(false)} />}
    </section>
  );
}
