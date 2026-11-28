import { Menu } from "@base-ui/react/menu";
import type {
  LocalItemKind,
  ProjectTracker,
  Session,
  Snapshot,
  TrackerAccount,
  TrackerAuth,
  TrackerKind,
  TrackerSource,
  TrackerSourceKind,
  WorkItem,
  WorkItemLink,
} from "@projai/contracts";
import {
  Bug,
  CircleDot,
  Clock,
  MessageSquare,
  Play,
  Settings2,
  ClipboardList,
  ExternalLink,
  FolderTree,
  Lightbulb,
  Link2,
  ListTodo,
  Loader2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  SquareKanban,
  Star,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { call, useHub } from "./hub.ts";
import { hostLabel } from "./repo.tsx";
import { AgentBadge, SessionStatusIcon } from "./session/meta.tsx";
import { NewSessionDialog } from "./session/NewSessionDialog.tsx";
import { CreateWorktreesDialog, finishItem, itemWorktrees } from "./worktrees.tsx";
import { attempt, Button, cx, Field, FormDialog, IconButton, Input, toast } from "./ui.tsx";

const NO_ACCOUNTS: TrackerAccount[] = [];
const NO_TRACKERS: ProjectTracker[] = [];
const NO_LINKS: WorkItemLink[] = [];

const SOURCE_ICON: Record<TrackerSourceKind, LucideIcon> = {
  "github-repo": CircleDot,
  "github-board": SquareKanban,
  "planio-project": ClipboardList,
};
const SOURCE_LABEL: Record<TrackerSourceKind, string> = {
  "github-repo": "GitHub repository",
  "github-board": "GitHub Projects board",
  "planio-project": "Plan.io project",
};

export function TrackerIcon({ kind, className }: { kind: TrackerSourceKind; className?: string }) {
  const Icon = SOURCE_ICON[kind];
  return <Icon aria-label={SOURCE_LABEL[kind]} className={cx("size-3.5 shrink-0", className)} />;
}

const KIND_ICON: Record<string, LucideIcon> = { Bug, Feature: Lightbulb, Task: ListTodo };
export function KindIcon({ kind }: { kind: string | null }) {
  const Icon = (kind && KIND_ICON[kind]) || CircleDot;
  return <Icon className={cx("size-3.5 shrink-0", kind === "Bug" ? "text-bad" : kind === "Feature" ? "text-accent" : "text-faint")} />;
}

const select = "h-8 rounded-md border border-line bg-bg px-2 text-[13px] text-fg outline-none focus:border-accent";

// ---- Settings: tracker accounts --------------------------------------------------------

/** Settings > Trackers: connected accounts, and connecting a new one (this computer only). */
export function TrackersSettings() {
  const accounts = useHub((s) => s.snapshot?.trackerAccounts ?? NO_ACCOUNTS);
  const remote = useHub((s) => s.client?.remote ?? true);
  const [kind, setKind] = useState<TrackerKind>("github");
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  /** GitHub: the GitHub CLI's login on this computer (no token to paste), or a token. */
  const [auth, setAuth] = useState<TrackerAuth>("gh-cli");
  const [busy, setBusy] = useState(false);
  const useCli = kind === "github" && auth === "gh-cli";
  const connect = async () => {
    setBusy(true);
    const a = await attempt(
      () => call("trackers.addAccount", { kind, baseUrl: baseUrl.trim() || null, ...(useCli ? { auth: "gh-cli" as const } : { token, auth: "token" as const }) }),
      (x) => `Connected ${x.name}`,
    );
    if (a) {
      setToken("");
      setBaseUrl("");
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-col gap-5">
      <section className="rounded-xl border border-line bg-panel p-4">
        <h3 className="text-[13px] font-semibold">Connected accounts</h3>
        <p className="mt-0.5 mb-3 text-[12px] text-faint">
          projAI lists issues and links them to sessions; changes to the tracker (comments, status, time) are always shown to you first.
          Tokens are kept on this computer; GitHub CLI logins aren't stored at all.
        </p>
        {accounts.length === 0 ? (
          <p className="text-[12.5px] text-muted">None yet.</p>
        ) : (
          <div className="overflow-hidden rounded-lg border border-line">
            {accounts.map((a) => (
              <div key={a.id} className="flex items-center gap-3 border-b border-line bg-panel px-3 py-2 last:border-b-0">
                <TrackerIcon kind={a.kind === "github" ? "github-repo" : "planio-project"} className="text-muted" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{a.name}</div>
                  <div className="truncate text-[11.5px] text-faint">
                    <span className="font-mono">{a.baseUrl}</span>
                    {a.auth === "gh-cli" ? " · signed in through the GitHub CLI" : ""}
                  </div>
                </div>
                {!remote && (
                  <IconButton
                    label="Disconnect"
                    onClick={async () => {
                      if (confirm(`Disconnect ${a.name}? Projects keep their names but lose the trackers that use this account.`))
                        await attempt(() => call("trackers.removeAccount", { accountId: a.id }));
                    }}
                  >
                    <Trash2 />
                  </IconButton>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {remote ? (
        <p className="text-[12.5px] text-muted">Connect tracker accounts on the computer running projAI.</p>
      ) : (
        <section className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
          <h3 className="text-[13px] font-semibold">Connect an account</h3>
          <div className="flex gap-2">
            {(["github", "planio"] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                className={cx("rounded-md border px-3 py-1.5 text-[12.5px]", kind === k ? "border-accent bg-accent/10" : "border-line hover:border-faint")}
              >
                {k === "github" ? "GitHub" : "Plan.io"}
              </button>
            ))}
          </div>
          <Field
            label={kind === "github" ? "Server (optional)" : "Plan.io address"}
            hint={kind === "github" ? "Leave empty for github.com; for GitHub Enterprise, its address." : "e.g. https://yourcompany.plan.io"}
          >
            <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={kind === "github" ? "https://github.com" : "https://yourcompany.plan.io"} />
          </Field>
          {kind === "github" && (
            <Field
              label="Sign in with"
              hint={
                useCli
                  ? "Uses `gh auth login` on this computer: projAI asks gh for a token when it needs one and doesn't store it. If gh isn't set up, run `gh auth login` in a terminal first (it can also set up your SSH key for git). GitHub's API doesn't accept SSH keys, so this is how to skip pasting a token."
                  : "A token you create on GitHub and paste here; projAI keeps it on this computer."
              }
            >
              <div className="flex gap-2">
                {(
                  [
                    ["gh-cli", "GitHub CLI login"],
                    ["token", "Personal access token"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setAuth(k)}
                    className={cx("rounded-md border px-3 py-1.5 text-[12.5px]", auth === k ? "border-accent bg-accent/10" : "border-line hover:border-faint")}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </Field>
          )}
          {!useCli && (
            <Field
              label={kind === "github" ? "Personal access token" : "API access key"}
              hint={
                kind === "github"
                  ? "Classic token with repo (for private repositories) and read:project (for Projects boards), or a fine-grained token with read access to issues and projects."
                  : "In Plan.io: your avatar → My account → API access key → Show."
              }
            >
              <Input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} className="font-mono" />
            </Field>
          )}
          <div>
            <Button variant="primary" disabled={busy || (!useCli && !token.trim()) || (kind === "planio" && !baseUrl.trim())} onClick={() => void connect()}>
              {busy && <Loader2 className="size-3.5 animate-spin" />} Check and connect
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}

// ---- picking a tracker project -------------------------------------------------------

/** An account's repositories, boards or projects, searchable; Plan.io ones show their parent. */
export function SourcePicker({
  accountId,
  onAccount,
  value,
  onChange,
  exclude = [],
}: {
  accountId: string;
  onAccount: (id: string) => void;
  value: TrackerSource | null;
  onChange: (s: TrackerSource | null) => void;
  exclude?: string[];
}) {
  const accounts = useHub((s) => s.snapshot?.trackerAccounts ?? NO_ACCOUNTS);
  const [sources, setSources] = useState<TrackerSource[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    setSources(null);
    setError(null);
    onChange(null);
    call("trackers.catalog", { accountId })
      .then((r) => alive && setSources(r.sources))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [accountId]);
  if (accounts.length === 0) return <p className="text-[12.5px] text-muted">Connect a GitHub or Plan.io account first, in Settings → Trackers.</p>;
  const shown = (sources ?? []).filter(
    (s) => !exclude.includes(`${s.kind}:${s.ref}`) && `${s.name} ${s.identifier} ${s.parentName ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()),
  );
  return (
    <div className="flex flex-col gap-2">
      <select value={accountId} onChange={(e) => onAccount(e.target.value)} className={select}>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
      <div className="overflow-hidden rounded-md border border-line bg-bg">
        <div className="flex items-center gap-1.5 border-b border-line px-2 py-1">
          <Search className="size-3.5 text-faint" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search…"
            className="h-6 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-faint"
          />
          {!sources && !error && <Loader2 className="size-3.5 animate-spin text-faint" />}
        </div>
        <div className="h-[220px] overflow-y-auto py-1">
          {error && <p className="px-3 py-2 text-[12px] text-bad">{error}</p>}
          {sources && shown.length === 0 && <p className="px-3 py-2 text-[12px] text-faint">Nothing matches.</p>}
          {shown.map((s) => {
            const selected = value?.kind === s.kind && value.ref === s.ref;
            return (
              <button
                key={`${s.kind}:${s.ref}`}
                type="button"
                onClick={() => onChange(s)}
                title={SOURCE_LABEL[s.kind]}
                className={cx("flex w-full items-center gap-2 px-2.5 py-1.5 text-left", selected ? "bg-accent/20" : "hover:bg-raised")}
              >
                <TrackerIcon kind={s.kind} className="text-muted" />
                <span className="min-w-0 flex-1 truncate text-[12.5px]">
                  {s.kind === "planio-project" && s.parentName ? <span className="text-faint">{s.parentName} · </span> : null}
                  {s.name}
                </span>
                <span className="shrink-0 truncate font-mono text-[11px] text-faint">{s.identifier}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Attach a tracker to a project, optionally naming the project after it. */
export function LinkTrackerDialog({ projectId, open, onOpenChange }: { projectId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const accounts = useHub((s) => s.snapshot?.trackerAccounts ?? NO_ACCOUNTS);
  const attached = useHub((s) => s.snapshot?.projectTrackers ?? NO_TRACKERS).filter((t) => t.projectId === projectId);
  const [accountId, setAccountId] = useState("");
  const [source, setSource] = useState<TrackerSource | null>(null);
  const [adopt, setAdopt] = useState(attached.length === 0);
  useEffect(() => {
    if (open) {
      setAccountId((a) => a || accounts[0]?.id || "");
      setAdopt(attached.length === 0);
    }
  }, [open]);
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      wide
      title="Link a tracker"
      description="Its issues show as this project's issues. Nothing changes on the tracker."
      submitLabel="Link"
      onSubmit={async () => {
        if (!source) throw new Error("Pick a repository, board or project.");
        await call("trackers.link", { projectId, accountId, source, adoptName: adopt });
      }}
    >
      <SourcePicker
        accountId={accountId}
        onAccount={setAccountId}
        value={source}
        onChange={setSource}
        exclude={attached.filter((t) => t.accountId === accountId).map((t) => `${t.kind}:${t.ref}`)}
      />
      {accounts.length > 0 && (
        <label className="flex items-start gap-2 text-[12.5px]">
          <input type="checkbox" checked={adopt} onChange={(e) => setAdopt(e.target.checked)} className="mt-0.5 size-4" />
          <span>
            Name this project after it{source ? ` ("${source.name}")` : ""}
            <span className="block text-[11.5px] text-faint">It then follows renames on the tracker and can't be renamed here.</span>
          </span>
        </label>
      )}
    </FormDialog>
  );
}

// ---- work items on the project page ------------------------------------------------------

/** Lists a project's work items (fetched from its trackers when shown). */
function useWorkItems(projectId: string, includeClosed: boolean) {
  const conn = useHub((s) => s.conn);
  const trackerCount = useHub((s) => s.snapshot?.projectTrackers.filter((t) => t.projectId === projectId).length ?? 0);
  const localCount = useHub((s) => s.snapshot?.localWorkItems.filter((i) => i.projectId === projectId).length ?? 0);
  const localStamp = useHub((s) => s.snapshot?.localWorkItems.map((i) => i.updatedAt).join() ?? "");
  const [state, setState] = useState<{ items: WorkItem[]; errors: { trackerId: string; message: string }[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const load = async (refresh = false) => {
    setLoading(true);
    try {
      setState(await call("workItems.list", { projectId, includeClosed, refresh }));
    } catch (e) {
      setState({ items: [], errors: [{ trackerId: "", message: e instanceof Error ? e.message : String(e) }] });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (conn === "open") void load();
  }, [projectId, includeClosed, conn, trackerCount, localCount, localStamp]);
  return { state, loading, reload: load };
}

export function WorkItemsSection({ projectId, snapshot }: { projectId: string; snapshot: Snapshot }) {
  const trackers = snapshot.projectTrackers.filter((t) => t.projectId === projectId);
  const [closed, setClosed] = useState(false);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const [linkOpen, setLinkOpen] = useState(false);
  const [workflowFor, setWorkflowFor] = useState<ProjectTracker | null>(null);
  const [assignee, setAssignee] = useState("");
  const [withSessions, setWithSessions] = useState<"any" | "with" | "without">("any");
  const [createOpen, setCreateOpen] = useState(false);
  const { state, loading, reload } = useWorkItems(projectId, closed);
  const sessionKeys = new Set(snapshot.workItemLinks.filter((l) => l.sessionId).map((l) => l.itemKey));
  const assignees = [...new Set((state?.items ?? []).map((i) => i.assignee).filter((a): a is string => !!a))].sort();
  const items = (state?.items ?? []).filter(
    (i) =>
      (filter === "all" || (filter === "local" ? i.trackerId === null : i.trackerId === filter)) &&
      (!assignee || (assignee === "-" ? !i.assignee : i.assignee === assignee)) &&
      (withSessions === "any" || (withSessions === "with") === sessionKeys.has(i.key)) &&
      `${i.ref} ${i.title} ${i.labels.join(" ")} ${i.assignee ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()),
  );
  return (
    <section className="mt-6">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="text-[11.5px] font-semibold tracking-wide text-faint uppercase">Issues · {state ? items.length : "…"}</h2>
        <div className="ml-auto flex items-center gap-2">
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="size-3.5" /> New issue
          </Button>
          <Button onClick={() => setLinkOpen(true)}>
            <Link2 className="size-3.5" /> Link tracker
          </Button>
        </div>
      </div>
      {trackers.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {trackers.map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel px-2 py-0.5 text-[11.5px] text-muted">
              <TrackerIcon kind={t.kind} />
              <a href={t.url} target="_blank" rel="noreferrer" className="hover:text-fg">
                {t.identifier}
              </a>
              <button type="button" title="Workflow: statuses and time" className="text-faint hover:text-fg" onClick={() => setWorkflowFor(t)}>
                <Settings2 className="size-3" />
              </button>
              {snapshot.projects.find((p) => p.id === projectId)?.nameTrackerId === t.id && <span className="text-faint">(names the project)</span>}
              <button
                type="button"
                title="Unlink (nothing changes on the tracker)"
                className="text-faint hover:text-fg"
                onClick={async () => {
                  if (confirm(`Unlink ${t.identifier}? Associations with its issues are kept; nothing changes on the tracker.`))
                    await attempt(() => call("trackers.unlink", { trackerId: t.id }));
                }}
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="flex h-7 min-w-[160px] flex-1 items-center gap-1.5 rounded-md border border-line bg-bg px-2">
          <Search className="size-3.5 text-faint" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter…" className="flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-faint" />
        </div>
        <select value={filter} onChange={(e) => setFilter(e.target.value)} className={cx(select, "h-7 text-[12px]")}>
          <option value="all">All sources</option>
          {trackers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.identifier}
            </option>
          ))}
          <option value="local">Project's own</option>
        </select>
        {assignees.length > 0 && (
          <select value={assignee} onChange={(e) => setAssignee(e.target.value)} className={cx(select, "h-7 text-[12px]")}>
            <option value="">Anyone</option>
            {assignees.map((a) => (
              <option key={a} value={a}>
                @{a}
              </option>
            ))}
            <option value="-">Unassigned</option>
          </select>
        )}
        <select value={withSessions} onChange={(e) => setWithSessions(e.target.value as "any" | "with" | "without")} className={cx(select, "h-7 text-[12px]")}>
          <option value="any">With or without sessions</option>
          <option value="with">Being worked on</option>
          <option value="without">No sessions yet</option>
        </select>
        <label className="flex items-center gap-1.5 text-[12px] text-muted">
          <input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> Closed too
        </label>
        <IconButton label="Refresh from the trackers" onClick={() => void reload(true)} disabled={loading}>
          {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
        </IconButton>
      </div>
      {state?.errors.map((e) => (
        <p key={e.trackerId} className="mb-2 text-[12px] text-warn">
          {trackers.find((t) => t.id === e.trackerId)?.identifier ?? "Trackers"}: {e.message}
        </p>
      ))}
      {!state ? (
        <p className="flex items-center gap-2 text-[12.5px] text-faint">
          <Loader2 className="size-3.5 animate-spin" /> Loading issues…
        </p>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line px-4 py-5 text-center text-[12.5px] text-muted">
          {trackers.length === 0 && (state.items.length === 0)
            ? "Link a GitHub or Plan.io tracker, or add the project's own issues."
            : "No issues match."}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line">
          {items.map((i) => (
            <WorkItemRow key={i.key} item={i} snapshot={snapshot} trackers={trackers} />
          ))}
        </div>
      )}
      <LinkTrackerDialog projectId={projectId} open={linkOpen} onOpenChange={setLinkOpen} />
      {workflowFor && <WorkflowDialog tracker={workflowFor} onClose={() => setWorkflowFor(null)} />}
      <CreateItemDialog projectId={projectId} open={createOpen} onOpenChange={setCreateOpen} />
    </section>
  );
}

function WorkItemRow({ item: i, snapshot, trackers }: { item: WorkItem; snapshot: Snapshot; trackers: ProjectTracker[] }) {
  const links = snapshot.workItemLinks.filter((l) => l.itemKey === i.key);
  const tracker = trackers.find((t) => t.id === i.trackerId);
  return (
    <div className="border-b border-line bg-panel px-3 py-2 last:border-b-0">
      <div className="flex items-start gap-2">
        <span className="mt-0.5">
          <KindIcon kind={i.kind} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-mono text-[11.5px] text-faint">{i.ref === "local" ? "" : i.ref}</span>
            <Link to="/issues/$itemKey" params={{ itemKey: i.key }} className={cx("min-w-0 font-medium hover:underline", !i.open && "text-muted line-through")}>
              {i.title}
            </Link>
            {i.url && (
              <a href={i.url} target="_blank" rel="noreferrer" title="Open on the tracker" className="text-faint hover:text-fg">
                <ExternalLink className="inline size-3" />
              </a>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-faint">
            <span className={cx(i.open ? "text-muted" : "")}>{i.status}</span>
            {i.kind && <span>{i.kind}</span>}
            {i.repository && <span className="font-mono">{i.repository}</span>}
            {i.assignee && <span>@{i.assignee}</span>}
            {i.labels.map((l) => (
              <span key={l} className="rounded bg-raised px-1.5 text-muted">
                {l}
              </span>
            ))}
            <span>{tracker ? tracker.identifier : "project's own"}</span>
          </div>
          {links.length > 0 && <LinkChips links={links} snapshot={snapshot} show="targets" />}
        </div>
        <IssueActionsMenu item={i} snapshot={snapshot} />
      </div>
    </div>
  );
}

/**
 * An issue's ⋯ menu (its row on the project page, and the issue page): start a session, worktrees, post an update,
 * time, associations, and closing or deleting the project's own issues. `sessionId` is the session an update is
 * drafted from (default: the issue's first session that has it as main issue).
 */
export function IssueActionsMenu({ item: i, snapshot, sessionId, className }: { item: WorkItem; snapshot: Snapshot; sessionId?: string | null; className?: string }) {
  const links = snapshot.workItemLinks.filter((l) => l.itemKey === i.key);
  const [target, setTarget] = useState<"session" | "location" | null>(null);
  const [dialog, setDialog] = useState<"start" | "report" | "time" | "worktrees" | null>(null);
  const item = "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] outline-none data-[highlighted]:bg-raised";
  return (
    <>
      <Menu.Root>
        <Menu.Trigger aria-label="Issue options" className={cx("inline-flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-line hover:text-fg", className)}>
          <MoreHorizontal className="size-3.5" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner align="end" sideOffset={4} className="no-drag z-50">
            <Menu.Popup className="no-drag w-[240px] rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
              <Menu.Item className={item} onClick={() => setDialog("start")}>
                <Play className="size-3.5 text-muted" /> Start a session on it…
              </Menu.Item>
              <Menu.Item className={item} onClick={() => setDialog("worktrees")}>
                <FolderTree className="size-3.5 text-muted" /> Create worktrees…
              </Menu.Item>
              {itemWorktrees(snapshot, i.key).length > 0 && (
                <Menu.Item className={item} onClick={() => void finishItem(i.key, i.title)}>
                  <FolderTree className="size-3.5 text-muted" /> Done: save logs, remove worktrees…
                </Menu.Item>
              )}
              <Menu.Item className={item} onClick={() => setDialog("report")}>
                <MessageSquare className="size-3.5 text-muted" /> Post an update…
              </Menu.Item>
              <Menu.Item className={item} onClick={() => setDialog("time")}>
                <Clock className="size-3.5 text-muted" /> Time spent…
              </Menu.Item>
              <Menu.Separator className="my-1 h-px bg-line" />
              <Menu.Item className={item} onClick={() => setTarget("session")}>
                Associate a session…
              </Menu.Item>
              <Menu.Item className={item} onClick={() => setTarget("location")}>
                Associate a repository instance or folder…
              </Menu.Item>
              {i.trackerId === null && (
                <>
                  <Menu.Item className={item} onClick={() => void attempt(() => call("workItems.update", { key: i.key, open: !i.open }))}>
                    {i.open ? "Close" : "Reopen"}
                  </Menu.Item>
                  <Menu.Item
                    className={item}
                    onClick={async () => {
                      if (confirm(`Delete "${i.title}"? Its associations go too.`)) await attempt(() => call("workItems.remove", { key: i.key }));
                    }}
                  >
                    Delete
                  </Menu.Item>
                </>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {target && <AssociateTargetDialog item={i} kind={target} onClose={() => setTarget(null)} />}
      {dialog === "start" && <NewSessionDialog projectId={i.projectId} fromItem={i} open onOpenChange={() => setDialog(null)} />}
      {dialog === "report" && (
        <ReportDialog item={i} sessionId={sessionId ?? links.find((l) => l.sessionId && l.main)?.sessionId ?? null} completing={false} onClose={() => setDialog(null)} />
      )}
      {dialog === "time" && <TimeDialog item={i} onClose={() => setDialog(null)} />}
      {dialog === "worktrees" && <CreateWorktreesDialog item={i} onClose={() => setDialog(null)} />}
    </>
  );
}

/** From a work item: pick a session, or a repository instance / folder (with a note), to associate. */
function AssociateTargetDialog({ item, kind, onClose }: { item: WorkItem; kind: "session" | "location"; onClose: () => void }) {
  const snapshot = useHub((s) => s.snapshot);
  const [id, setId] = useState("");
  const [note, setNote] = useState("");
  const sessions = snapshot?.sessions.filter((s) => s.projectId === item.projectId) ?? [];
  const locations = snapshot?.repos.filter((r) => r.projectId === item.projectId && !r.archived) ?? [];
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={kind === "session" ? "Associate a session" : "Associate a repository instance or folder"}
      description={`With ${item.ref === "local" ? "" : `${item.ref} `}${item.title}`}
      submitLabel="Associate"
      onSubmit={async () => {
        if (!id) throw new Error(kind === "session" ? "Pick a session." : "Pick a repository instance or folder.");
        await call("workItems.associate", { item, sessionId: kind === "session" ? id : null, repoId: kind === "location" ? id : null, note: kind === "location" ? note || null : null });
      }}
    >
      <select value={id} onChange={(e) => setId(e.target.value)} className={cx(select, "w-full")}>
        <option value="">Choose…</option>
        {kind === "session"
          ? sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))
          : locations.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} — {hostLabel(snapshot?.hosts.find((h) => h.id === r.hostId))}
                {r.kind === "folder" ? " (folder)" : ""}
              </option>
            ))}
      </select>
      {kind === "location" && (
        <Field label="Note" hint='Optional, e.g. "reproduces here" or "deployed build".'>
          <Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </Field>
      )}
    </FormDialog>
  );
}

function CreateItemDialog({ projectId, open, onOpenChange }: { projectId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <ItemFormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="New issue"
      description="One of this project's own: for projects without a tracker, or something nobody filed yet."
      submitLabel="Add"
      onSubmit={async (v) => {
        await call("workItems.create", { projectId, ...v });
      }}
    />
  );
}

/** Title, kind and description: for a new project work item, and for "This is a bug". */
function ItemFormDialog({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  initial,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: ReactNode;
  submitLabel: string;
  initial?: { title: string; kind: LocalItemKind };
  onSubmit: (v: { title: string; description: string | null; kind: LocalItemKind }) => Promise<void>;
}) {
  const [t, setT] = useState("");
  const [kind, setKind] = useState<LocalItemKind>("bug");
  const [desc, setDesc] = useState("");
  useEffect(() => {
    if (open) {
      setT(initial?.title ?? "");
      setKind(initial?.kind ?? "bug");
      setDesc("");
    }
  }, [open]);
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      submitLabel={submitLabel}
      onSubmit={async () => {
        if (!t.trim()) throw new Error("Give it a title.");
        await onSubmit({ title: t.trim(), description: desc.trim() || null, kind });
      }}
    >
      <Field label="Title">
        <Input autoFocus value={t} maxLength={300} onChange={(e) => setT(e.target.value)} />
      </Field>
      <div className="flex gap-2">
        {(["bug", "feature", "task"] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            className={cx("rounded-md border px-3 py-1 text-[12.5px] capitalize", kind === k ? "border-accent bg-accent/10" : "border-line hover:border-faint")}
          >
            {k}
          </button>
        ))}
      </div>
      <Field label="Description" hint="Optional.">
        <textarea
          value={desc}
          onChange={(e) => setDesc(e.target.value)}
          rows={4}
          className="w-full rounded-md border border-line bg-bg px-2.5 py-1.5 text-[13px] text-fg outline-none focus:border-accent"
        />
      </Field>
    </FormDialog>
  );
}

// ---- associations: chips and dialogs ---------------------------------------------------------

/**
 * Chips for associations. `show="items"` (on a session or instance) shows the work items; `show="targets"` (on a
 * work item) shows the sessions and instances. Each chip has a small menu: open, make main, remove.
 */
export function LinkChips({ links, snapshot, show, max }: { links: WorkItemLink[]; snapshot: Snapshot; show: "items" | "targets"; max?: number }) {
  const sorted = [...links].sort((a, b) => Number(b.main) - Number(a.main));
  const [reportFor, setReportFor] = useState<WorkItemLink | null>(null);
  const navigate = useNavigate();
  const shown = max ? sorted.slice(0, max) : sorted;
  const item = "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] outline-none data-[highlighted]:bg-raised";
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {shown.map((l) => {
        const session = l.sessionId ? snapshot.sessions.find((s) => s.id === l.sessionId) : undefined;
        const repo = l.repoId ? snapshot.repos.find((r) => r.id === l.repoId) : undefined;
        const host = repo ? snapshot.hosts.find((h) => h.id === repo.hostId) : undefined;
        const current = repo ? snapshot.repoStatuses.find((s) => s.repoId === repo.id)?.vcs?.branch : null;
        const label =
          show === "items"
            ? `${l.itemRef === "local" ? "" : `${l.itemRef} `}${l.itemTitle}`
            : session
              ? session.title
              : `${repo?.name ?? "removed"} · ${hostLabel(host)}`;
        const detail =
          show === "targets" && repo
            ? [l.note, l.branchAtLink ? `branch ${l.branchAtLink}${current && current !== l.branchAtLink ? ` → now ${current}` : ""}` : null]
                .filter(Boolean)
                .join(" · ")
            : show === "items"
              ? l.itemStatus
              : "";
        return (
          <Menu.Root key={l.id}>
            <Menu.Trigger
              title={detail ? `${label} — ${detail}` : label}
              onClick={(e) => e.stopPropagation()}
              className={cx(
                "inline-flex max-w-[420px] items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px]",
                l.itemOpen ? "border-line bg-raised text-muted hover:text-fg" : "border-line text-faint line-through",
              )}
            >
              {l.main && show === "items" && <Star className="size-3 shrink-0 fill-current text-warn" />}
              {show === "targets" && session && <AgentBadge agent={session.agent} className="size-3.5 text-[8px]" />}
              {show === "targets" && session && <SessionStatusIcon status={session.status} />}
              <span className="min-w-0 truncate">{label}</span>
              {show === "targets" && detail && <span className="min-w-0 truncate text-faint">· {detail}</span>}
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner sideOffset={4} className="no-drag z-50">
                <Menu.Popup className="no-drag w-[220px] rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
                  {show === "items" && (
                    <Menu.Item className={item} onClick={() => void navigate({ to: "/issues/$itemKey", params: { itemKey: l.itemKey } })}>
                      <Star className="size-3.5 text-muted" /> Open the issue's page
                    </Menu.Item>
                  )}
                  {show === "items" && l.itemUrl && (
                    <Menu.Item className={item} onClick={() => window.open(l.itemUrl!, "_blank", "noreferrer")}>
                      <ExternalLink className="size-3.5 text-muted" /> Open on the tracker
                    </Menu.Item>
                  )}
                  {show === "items" && (
                    <Menu.Item className={item} onClick={() => setReportFor(l)}>
                      <MessageSquare className="size-3.5 text-muted" /> Post an update…
                    </Menu.Item>
                  )}
                  {l.sessionId && !l.main && (
                    <Menu.Item className={item} onClick={() => void attempt(() => call("workItems.setMain", { linkId: l.id }))}>
                      <Star className="size-3.5 text-muted" /> Make the session's main issue
                    </Menu.Item>
                  )}
                  <Menu.Item className={item} onClick={() => void attempt(() => call("workItems.dissociate", { linkId: l.id }))}>
                    <X className="size-3.5 text-muted" /> Remove association
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        );
      })}
      {max && sorted.length > max && <span className="px-1 text-[11px] text-faint">+{sorted.length - max}</span>}
      {reportFor && <ReportDialog item={itemFromLink(reportFor)} sessionId={reportFor.sessionId} completing={false} onClose={() => setReportFor(null)} />}
    </div>
  );
}

/**
 * From a session or a repository instance / folder: pick one of the project's work items (search, or paste an
 * issue address or #number) to associate.
 */
export function AssociateItemDialog({
  projectId,
  target,
  open,
  onOpenChange,
}: {
  projectId: string;
  target: { sessionId: string } | { repoId: string };
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const conn = useHub((s) => s.conn);
  const [items, setItems] = useState<WorkItem[] | null>(null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<WorkItem | null>(null);
  const [note, setNote] = useState("");
  const [resolving, setResolving] = useState(false);
  const isRepo = "repoId" in target;
  useEffect(() => {
    if (!open || conn !== "open") return;
    setPicked(null);
    setQ("");
    setNote("");
    setItems(null);
    void call("workItems.list", { projectId })
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  }, [open, conn]);
  const shown = useMemo(
    () => (items ?? []).filter((i) => `${i.ref} ${i.title}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 100),
    [items, q],
  );
  const looksLikeRef = /^(#?\d+|https?:\/\/\S+|[\w.-]+\/[\w.-]+#\d+)$/.test(q.trim());
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      wide
      title="Associate with an issue"
      description={isRepo ? "Tie a bug or feature to where it lives. Nothing changes on the tracker." : "Nothing changes on the tracker."}
      submitLabel="Associate"
      onSubmit={async () => {
        if (!picked) throw new Error("Pick an issue.");
        await call("workItems.associate", {
          item: picked,
          sessionId: "sessionId" in target ? target.sessionId : null,
          repoId: "repoId" in target ? target.repoId : null,
          note: isRepo ? note || null : null,
        });
      }}
    >
      <div className="overflow-hidden rounded-md border border-line bg-bg">
        <div className="flex items-center gap-1.5 border-b border-line px-2 py-1">
          <Search className="size-3.5 text-faint" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search, or paste an issue address or #number"
            className="h-6 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-faint"
          />
          {looksLikeRef && (
            <Button
              disabled={resolving}
              onClick={async () => {
                setResolving(true);
                const i = await attempt(() => call("workItems.resolve", { projectId, text: q.trim() }));
                if (i) {
                  setItems((list) => [i, ...(list ?? []).filter((x) => x.key !== i.key)]);
                  setPicked(i);
                  setQ("");
                }
                setResolving(false);
              }}
            >
              {resolving ? <Loader2 className="size-3.5 animate-spin" /> : null} Find
            </Button>
          )}
        </div>
        <div className="h-[240px] overflow-y-auto py-1">
          {!items && (
            <p className="flex items-center gap-2 px-3 py-2 text-[12px] text-faint">
              <Loader2 className="size-3.5 animate-spin" /> Loading…
            </p>
          )}
          {items && shown.length === 0 && <p className="px-3 py-2 text-[12px] text-faint">No issues match. Add one on the project page.</p>}
          {shown.map((i) => (
            <button
              key={i.key}
              type="button"
              onClick={() => setPicked(i)}
              className={cx("flex w-full items-center gap-2 px-2.5 py-1.5 text-left", picked?.key === i.key ? "bg-accent/20" : "hover:bg-raised")}
            >
              <KindIcon kind={i.kind} />
              <span className="shrink-0 font-mono text-[11px] text-faint">{i.ref === "local" ? "" : i.ref}</span>
              <span className="min-w-0 flex-1 truncate text-[12.5px]">{i.title}</span>
              <span className="shrink-0 text-[11px] text-faint">{i.status}</span>
            </button>
          ))}
        </div>
      </div>
      {isRepo && (
        <Field label="Note" hint='Optional, e.g. "reproduces here" or "deployed build".'>
          <Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </Field>
      )}
    </FormDialog>
  );
}

/** "This is a bug": a new project work item from the session, associated with it. */
export function CaptureBugDialog({ session, open, onOpenChange }: { session: Session; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <ItemFormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="This is a bug"
      description="Adds it to the project's own issues and associates it with this session."
      submitLabel="Add and associate"
      initial={{ title: session.title, kind: "bug" }}
      onSubmit={async (v) => {
        await call("workItems.captureFromSession", { sessionId: session.id, ...v });
      }}
    />
  );
}

/** A session's work items, for its header and rows. */
export function useSessionLinks(sessionId: string): WorkItemLink[] {
  const all = useHub((s) => s.snapshot?.workItemLinks ?? NO_LINKS);
  return useMemo(() => all.filter((l) => l.sessionId === sessionId), [all, sessionId]);
}

// ---- reporting back, time, workflow (roadmap 12) ----------------------------------------------

/** The work item an association points to, from the copy it keeps (enough to report on it). */
export function itemFromLink(l: WorkItemLink): WorkItem {
  return {
    key: l.itemKey,
    projectId: l.projectId,
    trackerId: l.itemKey.startsWith("local:") ? null : l.itemKey.slice(0, l.itemKey.indexOf(":")),
    ref: l.itemRef,
    title: l.itemTitle,
    kind: null,
    status: l.itemStatus,
    open: l.itemOpen,
    labels: [],
    assignee: null,
    url: l.itemUrl,
    repository: null,
    description: null,
    updatedAt: null,
  };
}

/** "12 min" under an hour, "1.5 h" above. */
export const fmtHours = (ms: number) => (ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);

/**
 * Post an update on a work item: a summary comment (drafted from the session's last reply), a status change
 * (suggested from the tracker's workflow), and time (Plan.io; GitHub gets it in the comment). Each part can be
 * turned off; nothing is sent without you pressing the button. With `completing`, it is the session's wrap-up and
 * can also mark the session complete.
 */
export function ReportDialog({
  item,
  sessionId,
  completing,
  onClose,
  onCompleted,
}: {
  item: WorkItem;
  sessionId: string | null;
  completing: boolean;
  onClose: () => void;
  /** Completing: mark the session complete after reporting (or with nothing reported). */
  onCompleted?: () => Promise<void>;
}) {
  type Draft = Awaited<ReturnType<typeof loadDraft>>;
  const loadDraft = () => call("workItems.reportDraft", { item, sessionId, completing });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [doComment, setDoComment] = useState(true);
  const [statusId, setStatusId] = useState("");
  const [hours, setHours] = useState("");
  const [doTime, setDoTime] = useState(false);
  const [activityId, setActivityId] = useState("");
  const [complete, setComplete] = useState(completing);
  // Done with the item: its sessions' logs are saved and its worktrees removed.
  const snapshotNow = useHub((s) => s.snapshot);
  const worktrees = snapshotNow ? itemWorktrees(snapshotNow, item.key) : [];
  const [archive, setArchive] = useState(false);
  // Moving the item to a closed status suggests archiving.
  const closing = draft?.statuses.find((x) => x.id === statusId)?.closed ?? false;
  useEffect(() => setArchive(closing), [closing]);
  useEffect(() => {
    loadDraft()
      .then((d) => {
        setDraft(d);
        setComment(d.summary);
        setDoComment(!!d.summary);
        setStatusId(d.suggestedStatusId ?? "");
        setHours(d.suggestedHours ? String(d.suggestedHours) : "");
        setDoTime(completing && d.suggestedHours > 0);
        setActivityId(d.activityId ?? "");
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  const h = Number(hours);
  const where = item.ref === "local" ? "this project's own issue" : `${item.ref} on its tracker`;
  return (
    <FormDialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={completing ? "Wrap up the issue" : "Post an update"}
      description={
        <>
          On {where}: {item.title}. Nothing is sent until you press the button.
        </>
      }
      submitLabel={completing ? (complete ? "Send and complete" : "Send") : "Send"}
      onSubmit={async () => {
        if (!draft) throw new Error(error ?? "Still loading");
        let text = doComment ? comment.trim() : "";
        // GitHub has no time tracking: the time goes into the comment.
        if (doTime && !draft.canLogTime && h > 0) text = `${text}${text ? "\n\n" : ""}Time spent: ${h} h`;
        const wantsReport = !!text || !!statusId || (doTime && draft.canLogTime && h > 0);
        if (wantsReport) {
          const r = await call("workItems.report", {
            item,
            sessionId,
            comment: text || null,
            statusId: statusId || null,
            hours: doTime && draft.canLogTime && h > 0 ? h : null,
            activityId: activityId || null,
          });
          if (r.done.length) toast(r.done.join(" · "));
          for (const e of r.errors) toast(e, "error");
        }
        if (completing && complete) await onCompleted?.();
        if (worktrees.length && archive) await finishItem(item.key, item.title);
      }}
    >
      {error && <p className="text-[12.5px] text-bad">{error}</p>}
      {!draft && !error && (
        <p className="flex items-center gap-2 text-[12.5px] text-faint">
          <Loader2 className="size-3.5 animate-spin" /> Preparing…
        </p>
      )}
      {draft && (
        <>
          <label className="flex items-center gap-2 text-[12.5px] font-medium">
            <input type="checkbox" checked={doComment} onChange={(e) => setDoComment(e.target.checked)} /> Post a comment
          </label>
          {doComment && (
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={7}
              placeholder="What changed, how it was checked, links…"
              className="w-full rounded-md border border-line bg-bg px-2.5 py-1.5 font-mono text-[12px] text-fg outline-none focus:border-accent"
            />
          )}
          {doComment && sessionId && <p className="-mt-2 text-[11.5px] text-faint">Drafted from the agent's last reply in the session. Edit it before sending.</p>}
          <Field label="Status">
            <select value={statusId} onChange={(e) => setStatusId(e.target.value)} className={cx(select, "w-full")}>
              <option value="">Don't change ({item.status})</option>
              {draft.statuses.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.id === draft.suggestedStatusId ? " (suggested)" : ""}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex flex-col gap-1.5">
            <label className="flex items-center gap-2 text-[12.5px] font-medium">
              <input type="checkbox" checked={doTime} onChange={(e) => setDoTime(e.target.checked)} />
              {draft.canLogTime ? "Log time" : "Mention the time in the comment (GitHub has no time tracking)"}
            </label>
            {doTime && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-24">
                  <Input type="number" min={0} max={24} step={0.25} value={hours} onChange={(e) => setHours(e.target.value)} />
                </div>
                <span className="text-[12px] text-muted">hours</span>
                {draft.canLogTime && draft.activities.length > 0 && (
                  <select value={activityId} onChange={(e) => setActivityId(e.target.value)} className={select}>
                    <option value="">Default activity</option>
                    {draft.activities.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
            {sessionId && <p className="text-[11.5px] text-faint">This session has {fmtHours(draft.unloggedMs)} not logged yet (the agent working plus your replies).</p>}
          </div>
          {completing && (
            <label className="flex items-center gap-2 text-[12.5px]">
              <input type="checkbox" checked={complete} onChange={(e) => setComplete(e.target.checked)} /> Mark the session complete
            </label>
          )}
          {worktrees.length > 0 && (
            <label className="flex items-start gap-2 text-[12.5px]">
              <input type="checkbox" className="mt-0.5" checked={archive} onChange={(e) => setArchive(e.target.checked)} />
              <span>
                Done with it: save its sessions' logs and remove its worktree{worktrees.length === 1 ? "" : "s"} ({worktrees.map((w) => w.name).join(", ")}).
                Branches stay; you're asked first if there's unsaved work.
              </span>
            </label>
          )}
        </>
      )}
    </FormDialog>
  );
}

/** Time spent on a work item: per session (agent and you) and per day, and what was logged. */
function TimeDialog({ item, onClose }: { item: WorkItem; onClose: () => void }) {
  const sessions = useHub((s) => s.snapshot?.sessions);
  const [time, setTime] = useState<{ sessions: { sessionId: string; agentMs: number; youMs: number; loggedHours: number }[]; byDay: { date: string; agentMs: number; youMs: number }[]; loggedHours: number } | null>(null);
  useEffect(() => {
    void call("workItems.time", { projectId: item.projectId, itemKey: item.key })
      .then(setTime)
      .catch(() => setTime({ sessions: [], byDay: [], loggedHours: 0 }));
  }, []);
  const total = (time?.sessions ?? []).reduce((a, s) => a + s.agentMs + s.youMs, 0);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Time spent" description={`${item.ref === "local" ? "" : `${item.ref} `}${item.title}`} submitLabel="Close" onSubmit={async () => {}}>
      {!time ? (
        <Loader2 className="size-4 animate-spin text-faint" />
      ) : time.sessions.length === 0 ? (
        <p className="text-[12.5px] text-muted">No session has this as its main issue yet.</p>
      ) : (
        <div className="flex flex-col gap-3 text-[12.5px]">
          <p>
            {fmtHours(total)} in sessions · {time.loggedHours} h logged
          </p>
          <table className="w-full text-left">
            <thead className="text-[11px] text-faint">
              <tr>
                <th className="font-normal">Session</th>
                <th className="font-normal">Agent</th>
                <th className="font-normal">You</th>
                <th className="font-normal">Logged</th>
              </tr>
            </thead>
            <tbody>
              {time.sessions.map((s) => (
                <tr key={s.sessionId}>
                  <td className="max-w-[220px] truncate pr-2">{sessions?.find((x) => x.id === s.sessionId)?.title ?? "removed session"}</td>
                  <td>{fmtHours(s.agentMs)}</td>
                  <td>{fmtHours(s.youMs)}</td>
                  <td>{s.loggedHours} h</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-muted">
            {time.byDay.map((d) => (
              <span key={d.date}>
                {d.date}: {fmtHours(d.agentMs + d.youMs)}
              </span>
            ))}
          </div>
          <p className="text-[11.5px] text-faint">Agent: from each message to the end of its turn. You: from a reply to your next message, at most 15 minutes each.</p>
        </div>
      )}
    </FormDialog>
  );
}

/** Per tracker: which statuses mean "in progress" and "done", and how time is logged. */
function WorkflowDialog({ tracker, onClose }: { tracker: ProjectTracker; onClose: () => void }) {
  type Info = Awaited<ReturnType<typeof load>>;
  const load = () => call("trackers.statuses", { trackerId: tracker.id });
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wf, setWf] = useState<Info["workflow"] | null>(null);
  useEffect(() => {
    load()
      .then((i) => {
        setInfo(i);
        setWf(i.workflow);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Workflow for ${tracker.identifier}`}
      description="What projAI suggests when a session starts on an issue, and when you complete it. You always confirm before anything changes on the tracker."
      submitLabel="Save"
      onSubmit={async () => {
        if (!wf) throw new Error(error ?? "Still loading");
        await call("trackers.setWorkflow", { trackerId: tracker.id, workflow: wf });
      }}
    >
      {error && <p className="text-[12.5px] text-bad">{error}</p>}
      {!info && !error && <Loader2 className="size-4 animate-spin text-faint" />}
      {info && wf && (
        <>
          {!info.saved && <p className="text-[11.5px] text-faint">Guessed from the status names; save to keep it.</p>}
          {(["inProgressStatusId", "doneStatusId"] as const).map((k) => (
            <Field key={k} label={k === "inProgressStatusId" ? "When a session starts on an issue, suggest" : "When you complete the work, suggest"}>
              <select value={wf[k] ?? ""} onChange={(e) => setWf({ ...wf, [k]: e.target.value || null })} className={cx(select, "w-full")}>
                <option value="">No status change</option>
                {info.statuses.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.closed ? " (closed)" : ""}
                  </option>
                ))}
              </select>
            </Field>
          ))}
          {info.activities.length > 0 && (
            <Field label="Log time as">
              <select value={wf.timeActivityId ?? ""} onChange={(e) => setWf({ ...wf, timeActivityId: e.target.value || null })} className={cx(select, "w-full")}>
                <option value="">The site's default activity</option>
                {info.activities.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Round logged time up to">
            <select value={wf.roundMinutes} onChange={(e) => setWf({ ...wf, roundMinutes: Number(e.target.value) })} className={cx(select, "w-full")}>
              {[1, 5, 6, 10, 15, 30, 60].map((m) => (
                <option key={m} value={m}>
                  {m} minute{m === 1 ? "" : "s"}
                </option>
              ))}
            </select>
          </Field>
        </>
      )}
    </FormDialog>
  );
}
