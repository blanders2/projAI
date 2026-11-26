import { validBranchName, workItemBranch, type Repo, type SessionLog, type Snapshot, type WorkItem, isVersioned } from "@projai/contracts";
import { Download, FolderGit2, Loader2, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createWorktrees } from "./createWorktrees.ts";
import { call, useHub } from "./hub.ts";
import { hostLabel, timeAgo } from "./repo.tsx";
import { NewSessionDialog } from "./session/NewSessionDialog.tsx";
import { attempt, Field, FormDialog, IconButton, Input, toast } from "./ui.tsx";

/**
 * Worktrees (roadmap 17): separate checkouts of a project's instances (git worktrees, SVN checkouts), for a work item or a session, and the logs kept of
 * work items' sessions (on this computer, compressed, within the limits in Settings → Logs).
 */

const select = "h-8 w-full rounded-md border border-line bg-bg px-2 text-[13px] text-fg outline-none focus:border-accent";
const NO_LOGS: SessionLog[] = [];

/** A work item's worktrees that are still there. */
export function itemWorktrees(snapshot: Snapshot, itemKey: string): Repo[] {
  const ids = new Set(snapshot.workItemLinks.filter((l) => l.itemKey === itemKey && l.repoId).map((l) => l.repoId!));
  return snapshot.repos.filter((r) => ids.has(r.id) && r.worktreeOf && !r.archived);
}

const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** Removing a worktree: asks first when it holds changes that aren't committed, or commits that aren't pushed. */
export async function removeWorktree(repo: Repo) {
  const first = await attempt(() => call("worktrees.remove", { repoId: repo.id, force: false }));
  if (!first) return;
  if (first.removed) return toast(`Removed the worktree ${repo.name}; its branch stays`);
  const what = [first.dirty ? `${first.dirty} changed file${first.dirty === 1 ? "" : "s"} not committed` : "", first.unpushed ? `${first.unpushed} commit${first.unpushed === 1 ? "" : "s"} on no remote` : ""]
    .filter(Boolean)
    .join(" and ");
  if (!confirm(`${repo.name} has ${what}.\n\nRemove it anyway? The branch stays (with its commits), but uncommitted changes are lost.`)) return;
  if (await attempt(() => call("worktrees.remove", { repoId: repo.id, force: true }))) toast(`Removed the worktree ${repo.name}`);
}

/** A work item is done: its sessions' logs are saved and its worktrees removed (asking about unsaved work). */
export async function finishItem(itemKey: string, title: string) {
  const r = await attempt(() => call("worktrees.finishItem", { itemKey, force: false }));
  if (!r) return;
  if (r.blocked.length) {
    const list = r.blocked.map((b) => `• ${b.name}: ${b.dirty} uncommitted, ${b.unpushed} not pushed`).join("\n");
    if (confirm(`Some of ${title}'s worktrees hold work that isn't saved anywhere else:\n\n${list}\n\nRemove them anyway? Their branches stay; uncommitted changes are lost.`)) {
      const again = await attempt(() => call("worktrees.finishItem", { itemKey, force: true }));
      if (again) toast(`Removed ${again.removed.length + r.removed.length} worktree(s); ${r.logs} log(s) saved`);
      return;
    }
  }
  toast(`${r.removed.length ? `Removed ${r.removed.length} worktree(s)` : "No worktrees removed"}; ${r.logs} session log(s) saved`);
}

/** Make worktrees of the project's instances on one computer, on the work item's branch. */
export function CreateWorktreesDialog({ item, onClose }: { item: WorkItem; onClose: () => void }) {
  const snapshot = useHub((s) => s.snapshot);
  const sources = useMemo(() => (snapshot?.repos ?? []).filter((r) => r.projectId === item.projectId && isVersioned(r) && !r.archived && !r.worktreeOf), [snapshot?.repos, item.projectId]);
  const hostIds = [...new Set(sources.map((r) => r.hostId))];
  const [hostId, setHostId] = useState(hostIds[0] ?? "");
  const [picked, setPicked] = useState<string[]>([]);
  const [branch, setBranch] = useState(workItemBranch(item));
  const [made, setMade] = useState<Repo[] | null>(null);
  // After creating, the dialog closes into the New session dialog instead of closing for good.
  const goingOn = useRef(false);
  const here = sources.filter((r) => r.hostId === hostId);
  useEffect(() => setPicked(here.map((r) => r.id)), [hostId]);
  if (made)
    return (
      <NewSessionDialog
        projectId={item.projectId}
        open
        onOpenChange={(o) => !o && onClose()}
        initialRepoId={made[0]!.id}
        initialLocations={made.slice(1).map((r) => r.id)}
        fromItem={item}
      />
    );
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && !goingOn.current && onClose()}
      title="Create worktrees"
      description={
        <>
          For {item.ref === "local" ? "" : `${item.ref} `}
          {item.title}: a worktree of each instance you pick, on the item's branch, made on its computer (git: from the
          checkout already there, no download; SVN: a checkout of the branch). Then start a session in them.
        </>
      }
      submitLabel="Create worktrees"
      onSubmit={async () => {
        if (!picked.length) throw new Error("Pick at least one instance.");
        if (!validBranchName(branch.trim())) throw new Error(`"${branch}" isn't a valid branch name.`);
        const r = await createWorktrees(picked, branch.trim(), item);
        for (const f of r.failed) toast(`${snapshot?.repos.find((x) => x.id === f.repoId)?.name ?? "An instance"}: ${f.error}`, "error");
        goingOn.current = true;
        setMade(r.repos);
      }}
    >
      {sources.length === 0 ? (
        <p className="text-[12.5px] text-muted">This project has no repository instance to make a worktree from.</p>
      ) : (
        <>
          <Field label="Computer">
            <select value={hostId} onChange={(e) => setHostId(e.target.value)} className={select}>
              {hostIds.map((id) => (
                <option key={id} value={id}>
                  {hostLabel(snapshot?.hosts.find((h) => h.id === id))}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Branch" hint="Checked out if it already exists (locally or on the remote), otherwise created from the instance's current commit. SVN: under branches/ on the server, after asking you.">
            <Input value={branch} onChange={(e) => setBranch(e.target.value)} className="font-mono" />
          </Field>
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-muted">Instances</span>
            <div className="overflow-hidden rounded-lg border border-line">
              {here.map((r) => (
                <label key={r.id} className="flex cursor-pointer items-center gap-2.5 border-b border-line px-3 py-2 last:border-b-0 hover:bg-raised">
                  <input type="checkbox" checked={picked.includes(r.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))} />
                  <FolderGit2 className="size-3.5 shrink-0 text-muted" />
                  <span className="text-[12.5px]">{r.name}</span>
                  <span className="min-w-0 truncate font-mono text-[11px] text-faint">{r.path}</span>
                </label>
              ))}
            </div>
          </div>
        </>
      )}
    </FormDialog>
  );
}

/** Settings → Logs: how much is kept, and the logs themselves. */
export function LogsSettings() {
  const settings = useHub((s) => s.snapshot?.settings);
  const logs = useHub((s) => s.snapshot?.sessionLogs ?? NO_LOGS);
  const projects = useHub((s) => s.snapshot?.projects);
  const [maxMB, setMaxMB] = useState(String(settings?.logs.maxMB ?? 200));
  const [keepDays, setKeepDays] = useState(String(settings?.logs.keepDays ?? 0));
  useEffect(() => {
    if (settings) {
      setMaxMB(String(settings.logs.maxMB));
      setKeepDays(String(settings.logs.keepDays));
    }
  }, [settings?.logs.maxMB, settings?.logs.keepDays]);
  if (!settings) return null;
  const total = logs.reduce((a, l) => a + l.bytes, 0);
  const saveLimits = () => {
    const m = Math.round(Number(maxMB));
    const d = Math.round(Number(keepDays));
    if (!(m >= 1) || !(d >= 0)) return toast("Enter a size of at least 1 MB, and 0 or more days", "error");
    void attempt(() => call("settings.update", { logs: { maxMB: m, keepDays: d } }));
  };
  return (
    <div className="flex flex-col gap-5">
      <section className="rounded-xl border border-line bg-panel p-4">
        <h3 className="text-[13px] font-semibold">Session logs</h3>
        <p className="mt-0.5 mb-3 text-[12px] text-faint">
          When a session linked to a work item is completed or deleted, or the item's worktrees are finished, its log (your messages, the
          agent's replies, the tools it used) is saved on this computer only, not on the computers where the work happens, compressed. The
          oldest go first when the limits are reached.
        </p>
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <span className="text-muted">Keep at most</span>
          <span className="w-20 shrink-0">
            <Input value={maxMB} onChange={(e) => setMaxMB(e.target.value)} onBlur={saveLimits} inputMode="numeric" />
          </span>
          <span className="text-muted">MB, for</span>
          <span className="w-20 shrink-0">
            <Input value={keepDays} onChange={(e) => setKeepDays(e.target.value)} onBlur={saveLimits} inputMode="numeric" />
          </span>
          <span className="text-muted">days (0: no time limit)</span>
        </div>
        <p className="mt-2 text-[12px] text-faint">
          {logs.length} log{logs.length === 1 ? "" : "s"}, {mb(total)} in all.
        </p>
      </section>
      {logs.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-line">
          {logs.map((l) => (
            <div key={l.id} className="flex min-w-0 items-center gap-2 border-b border-line bg-panel px-3 py-1.5 text-[12.5px] last:border-b-0">
              <span className="min-w-0 flex-1">
                <span className="block truncate">{l.sessionTitle}</span>
                <span className="block truncate text-[11px] text-faint">
                  {projects?.find((p) => p.id === l.projectId)?.name ?? "removed project"} · {l.itemRef === "local" ? "" : `${l.itemRef} `}
                  {l.itemTitle} · {timeAgo(l.savedAt)} · {mb(l.bytes)}
                </span>
              </span>
              <a href={`/api/logs/${l.id}`} title="Download as Markdown" className="inline-flex size-6 items-center justify-center rounded text-muted hover:bg-line hover:text-fg">
                <Download className="size-3.5" />
              </a>
              <IconButton
                label="Delete this log"
                onClick={async () => {
                  if (confirm(`Delete the log of "${l.sessionTitle}"?`)) await attempt(() => call("logs.remove", { logId: l.id }));
                }}
              >
                <Trash2 />
              </IconButton>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** For the session's Details panel: its saved log, if any, with download and save now. */
export function SessionLogLine({ sessionId }: { sessionId: string }) {
  const log = useHub((s) => s.snapshot?.sessionLogs.find((l) => l.sessionId === sessionId));
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
      {log ? (
        <a href={`/api/logs/${log.id}`} className="inline-flex items-center gap-1 text-accent hover:underline">
          <Download className="size-3" /> Log saved {timeAgo(log.savedAt)} ({mb(log.bytes)})
        </a>
      ) : (
        <span className="text-[11px] text-faint">Its log is saved when it's completed.</span>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await attempt(() => call("logs.save", { sessionId }), () => "Log saved");
          setBusy(false);
        }}
        className="inline-flex items-center gap-1 text-accent hover:underline disabled:opacity-50"
      >
        {busy && <Loader2 className="size-3 animate-spin" />} Save log now
      </button>
    </div>
  );
}
