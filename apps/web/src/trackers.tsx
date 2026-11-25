import { Menu } from "@base-ui/react/menu";
import type {
  LocalItemKind,
  ProjectTracker,
  Session,
  Snapshot,
  TrackerAccount,
  TrackerKind,
  TrackerSource,
  TrackerSourceKind,
  WorkItem,
  WorkItemLink,
} from "@projai/contracts";
import {
  Bug,
  CircleDot,
  ClipboardList,
  ExternalLink,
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
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { call, useHub } from "./hub.ts";
import { hostLabel } from "./repo.tsx";
import { AgentBadge } from "./session/meta.tsx";
import { attempt, Button, cx, Field, FormDialog, IconButton, Input } from "./ui.tsx";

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
function KindIcon({ kind }: { kind: string | null }) {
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
  const [busy, setBusy] = useState(false);
  const connect = async () => {
    setBusy(true);
    const a = await attempt(() => call("trackers.addAccount", { kind, baseUrl: baseUrl.trim() || null, token }), (x) => `Connected ${x.name}`);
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
          Read-only for now: projAI lists issues and links them to sessions; it doesn't change anything on the tracker. Tokens are
          kept on this computer.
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
                  <div className="truncate font-mono text-[11.5px] text-faint">{a.baseUrl}</div>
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
          <div>
            <Button variant="primary" disabled={busy || !token.trim() || (kind === "planio" && !baseUrl.trim())} onClick={() => void connect()}>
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
      description="Its issues show as this project's work items. Nothing changes on the tracker."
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
  const [createOpen, setCreateOpen] = useState(false);
  const { state, loading, reload } = useWorkItems(projectId, closed);
  const items = (state?.items ?? []).filter(
    (i) =>
      (filter === "all" || (filter === "local" ? i.trackerId === null : i.trackerId === filter)) &&
      `${i.ref} ${i.title} ${i.labels.join(" ")} ${i.assignee ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()),
  );
  return (
    <section className="mt-6">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="text-[11.5px] font-semibold tracking-wide text-faint uppercase">Work items · {state ? items.length : "…"}</h2>
        <div className="ml-auto flex items-center gap-2">
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="size-3.5" /> New work item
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
          <Loader2 className="size-3.5 animate-spin" /> Loading work items…
        </p>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line px-4 py-5 text-center text-[12.5px] text-muted">
          {trackers.length === 0 && (state.items.length === 0)
            ? "Link a GitHub or Plan.io tracker, or add the project's own work items."
            : "No work items match."}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line">
          {items.map((i) => (
            <WorkItemRow key={i.key} item={i} snapshot={snapshot} trackers={trackers} />
          ))}
        </div>
      )}
      <LinkTrackerDialog projectId={projectId} open={linkOpen} onOpenChange={setLinkOpen} />
      <CreateItemDialog projectId={projectId} open={createOpen} onOpenChange={setCreateOpen} />
    </section>
  );
}

function WorkItemRow({ item: i, snapshot, trackers }: { item: WorkItem; snapshot: Snapshot; trackers: ProjectTracker[] }) {
  const links = snapshot.workItemLinks.filter((l) => l.itemKey === i.key);
  const [target, setTarget] = useState<"session" | "location" | null>(null);
  const tracker = trackers.find((t) => t.id === i.trackerId);
  const item = "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] outline-none data-[highlighted]:bg-raised";
  return (
    <div className="border-b border-line bg-panel px-3 py-2 last:border-b-0">
      <div className="flex items-start gap-2">
        <span className="mt-0.5">
          <KindIcon kind={i.kind} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-mono text-[11.5px] text-faint">{i.ref === "local" ? "" : i.ref}</span>
            <span className={cx("min-w-0 font-medium", !i.open && "text-muted line-through")}>{i.title}</span>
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
        <Menu.Root>
          <Menu.Trigger aria-label="Work item options" className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-line hover:text-fg">
            <MoreHorizontal className="size-3.5" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner align="end" sideOffset={4} className="no-drag z-50">
              <Menu.Popup className="no-drag w-[240px] rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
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
      </div>
      {target && <AssociateTargetDialog item={i} kind={target} onClose={() => setTarget(null)} />}
    </div>
  );
}

/** From a work item: pick a session, or a repository instance / folder (with a note), to associate. */
function AssociateTargetDialog({ item, kind, onClose }: { item: WorkItem; kind: "session" | "location"; onClose: () => void }) {
  const snapshot = useHub((s) => s.snapshot);
  const [id, setId] = useState("");
  const [note, setNote] = useState("");
  const sessions = snapshot?.sessions.filter((s) => s.projectId === item.projectId) ?? [];
  const locations = snapshot?.repos.filter((r) => r.projectId === item.projectId) ?? [];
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
      title="New work item"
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
  const shown = max ? sorted.slice(0, max) : sorted;
  const item = "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] outline-none data-[highlighted]:bg-raised";
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {shown.map((l) => {
        const session = l.sessionId ? snapshot.sessions.find((s) => s.id === l.sessionId) : undefined;
        const repo = l.repoId ? snapshot.repos.find((r) => r.id === l.repoId) : undefined;
        const host = repo ? snapshot.hosts.find((h) => h.id === repo.hostId) : undefined;
        const current = repo ? snapshot.repoStatuses.find((s) => s.repoId === repo.id)?.git?.branch : null;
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
              <span className="min-w-0 truncate">{label}</span>
              {show === "targets" && detail && <span className="min-w-0 truncate text-faint">· {detail}</span>}
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner sideOffset={4} className="no-drag z-50">
                <Menu.Popup className="no-drag w-[220px] rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
                  {show === "items" && l.itemUrl && (
                    <Menu.Item className={item} onClick={() => window.open(l.itemUrl!, "_blank", "noreferrer")}>
                      <ExternalLink className="size-3.5 text-muted" /> Open on the tracker
                    </Menu.Item>
                  )}
                  {l.sessionId && !l.main && (
                    <Menu.Item className={item} onClick={() => void attempt(() => call("workItems.setMain", { linkId: l.id }))}>
                      <Star className="size-3.5 text-muted" /> Make the session's main work item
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
      title="Associate with a work item"
      description={isRepo ? "Tie a bug or feature to where it lives. Nothing changes on the tracker." : "Nothing changes on the tracker."}
      submitLabel="Associate"
      onSubmit={async () => {
        if (!picked) throw new Error("Pick a work item.");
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
          {items && shown.length === 0 && <p className="px-3 py-2 text-[12px] text-faint">No work items match. Add one on the project page.</p>}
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
      description="Adds it to the project's own work items and associates it with this session."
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
