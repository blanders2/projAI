import { defaultWorkspacePath, groupRepositories, validBranchName, workItemBranch, type Snapshot, type WorkItem, type Workspace } from "@projai/contracts";
import { Archive, ChevronRight, ExternalLink, FolderGit2, FolderTree, Loader2, Monitor, Play, Server } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { call, useHub } from "./hub.ts";
import { hostLabel, timeAgo } from "./repo.tsx";
import { NewSessionDialog } from "./session/NewSessionDialog.tsx";
import { itemFromLink } from "./trackers.tsx";
import { attempt, Button, Field, FormDialog, Input, toast } from "./ui.tsx";

/**
 * Work-item workspaces: a folder per work item with the project's repositories checked out on the item's branch,
 * and the archive it moves to (with the session logs) when the item is done.
 */

const select = "h-8 w-full rounded-md border border-line bg-bg px-2 text-[13px] text-fg outline-none focus:border-accent";

/** Make a folder for a work item and check out the project's repositories into it. */
export function CreateWorkspaceDialog({ item, onClose }: { item: WorkItem; onClose: () => void }) {
  const snapshot = useHub((s) => s.snapshot);
  const project = snapshot?.projects.find((p) => p.id === item.projectId);
  const connected = (snapshot?.hosts ?? []).filter((h) => snapshot?.hostStates.find((s) => s.hostId === h.id)?.state === "connected");
  // The project's repositories that have a remote to clone from (an instance's own remote URL).
  const repositories = useMemo(
    () =>
      groupRepositories((snapshot?.repos ?? []).filter((r) => r.projectId === item.projectId && !r.archived && r.kind === "git")).flatMap((g) => {
        const url = g.instances.find((r) => r.remoteUrl)?.remoteUrl;
        return url ? [{ key: g.key, name: g.name, url }] : [];
      }),
    [snapshot?.repos, item.projectId],
  );
  const [hostId, setHostId] = useState(connected[0]?.id ?? "");
  const [dir, setDir] = useState("");
  const [branch, setBranch] = useState(workItemBranch(item));
  const [picked, setPicked] = useState<string[]>(() => repositories.map((r) => r.url));
  const root = snapshot?.settings.workspaceRoot ?? "~/projai-work";
  useEffect(() => {
    if (project) setDir(defaultWorkspacePath(root, project.name, item));
  }, [project?.name, root]);
  return (
    <FormDialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title="Create a workspace"
      description={
        <>
          A folder for {item.ref === "local" ? "" : `${item.ref} `}
          {item.title}, with the project's repositories cloned into it on the item's branch. They join the project as
          instances of their repositories. When the item is done, archive it: the folder moves to the archive with the
          sessions' logs.
        </>
      }
      submitLabel="Create and clone"
      onSubmit={async () => {
        if (!hostId) throw new Error("Pick a connected computer.");
        if (!validBranchName(branch.trim())) throw new Error(`"${branch}" isn't a valid branch name.`);
        if (!picked.length) throw new Error("Pick at least one repository.");
        const r = await call("workspaces.create", { projectId: item.projectId, item, hostId, path: dir.trim(), branch: branch.trim(), remotes: picked });
        toast(`Workspace ready: ${r.workspace.repoIds.length} ${r.workspace.repoIds.length === 1 ? "repository" : "repositories"} on ${r.workspace.branch}`);
        for (const f of r.failed) toast(`Couldn't clone ${f.remote}: ${f.error}`, "error");
      }}
    >
      <Field label="Computer">
        <select value={hostId} onChange={(e) => setHostId(e.target.value)} className={select}>
          {connected.length === 0 && <option value="">No computer is connected</option>}
          {connected.map((h) => (
            <option key={h.id} value={h.id}>
              {hostLabel(h)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Folder" hint={`"~" is that computer's home. The default comes from Settings → General (${root}).`}>
        <Input value={dir} onChange={(e) => setDir(e.target.value)} className="font-mono" />
      </Field>
      <Field label="Branch" hint="Checked out if a repository already has it on its remote, otherwise created from its default branch.">
        <Input value={branch} onChange={(e) => setBranch(e.target.value)} className="font-mono" />
      </Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-[12px] font-medium text-muted">Repositories</span>
        {repositories.length === 0 ? (
          <p className="text-[12px] text-faint">This project has no repository with a git remote to clone. Add an instance of one first.</p>
        ) : (
          <div className="overflow-hidden rounded-lg border border-line">
            {repositories.map((r) => (
              <label key={r.key} className="flex cursor-pointer items-center gap-2.5 border-b border-line px-3 py-2 last:border-b-0 hover:bg-raised">
                <input
                  type="checkbox"
                  checked={picked.includes(r.url)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, r.url] : picked.filter((x) => x !== r.url))}
                />
                <FolderGit2 className="size-3.5 shrink-0 text-muted" />
                <span className="text-[12.5px]">{r.name}</span>
                <span className="min-w-0 truncate font-mono text-[11px] text-faint">{r.url}</span>
              </label>
            ))}
          </div>
        )}
      </div>
    </FormDialog>
  );
}

/** A project's work-item workspaces: active ones with their checkouts, and the archive. */
export function WorkspacesSection({ projectId, snapshot }: { projectId: string; snapshot: Snapshot }) {
  const all = snapshot.workspaces.filter((w) => w.projectId === projectId);
  const active = all.filter((w) => w.status === "active");
  const archived = all.filter((w) => w.status === "archived");
  if (!all.length) return null;
  return (
    <section className="mt-6">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[11.5px] font-semibold tracking-wide text-faint uppercase">Work-item workspaces · {active.length}</h2>
      </div>
      {active.length > 0 && (
        <div className="flex flex-col gap-2">
          {active.map((w) => (
            <WorkspaceCard key={w.id} workspace={w} snapshot={snapshot} />
          ))}
        </div>
      )}
      {archived.length > 0 && (
        <details className="group/archived mt-2">
          <summary className="flex cursor-default list-none items-center gap-1 text-[12px] text-faint hover:text-muted">
            <ChevronRight className="size-3 transition-transform group-open/archived:rotate-90" />
            Archived · {archived.length}
          </summary>
          <div className="mt-2 overflow-hidden rounded-lg border border-line">
            {archived.map((w) => (
              <div key={w.id} className="border-b border-line bg-panel px-3 py-1.5 text-[12px] last:border-b-0">
                <div className="flex min-w-0 items-center gap-2">
                  <Archive className="size-3.5 shrink-0 text-faint" />
                  <span className="min-w-0 truncate">
                    {w.itemRef === "local" ? "" : `${w.itemRef} `}
                    {w.itemTitle}
                  </span>
                  <span className="ml-auto shrink-0 text-[11px] text-faint">{timeAgo(w.archivedAt)}</span>
                </div>
                <div className="truncate pl-5 font-mono text-[11px] text-faint" title={w.archivedPath ?? undefined}>
                  {hostLabel(snapshot.hosts.find((h) => h.id === w.hostId))}: {w.archivedPath}
                </div>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function WorkspaceCard({ workspace: w, snapshot }: { workspace: Workspace; snapshot: Snapshot }) {
  const host = snapshot.hosts.find((h) => h.id === w.hostId);
  const HostIcon = host?.kind === "ssh" ? Server : Monitor;
  const repos = w.repoIds.map((id) => snapshot.repos.find((r) => r.id === id)).filter((r) => r !== undefined);
  const link = snapshot.workItemLinks.find((l) => l.itemKey === w.itemKey);
  const [starting, setStarting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  return (
    <div className="overflow-hidden rounded-lg border border-line">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-raised/40 px-3 py-1.5">
        <FolderTree className="size-4 shrink-0 text-faint" />
        <span className="min-w-0 truncate font-medium">
          {w.itemRef === "local" ? "" : `${w.itemRef} `}
          {w.itemTitle}
        </span>
        {w.itemUrl && (
          <a href={w.itemUrl} target="_blank" rel="noreferrer" title="Open on the tracker" className="text-faint hover:text-fg">
            <ExternalLink className="size-3" />
          </a>
        )}
        <span className="rounded bg-raised px-1.5 font-mono text-[11px] text-muted">{w.branch}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button variant="ghost" disabled={!repos.length} onClick={() => setStarting(true)}>
            <Play className="size-3.5" /> Start session
          </Button>
          <Button
            variant="ghost"
            disabled={archiving}
            title="The work item is done: move the folder to the archive with the sessions' logs"
            onClick={async () => {
              if (
                !confirm(
                  `Archive the workspace for ${w.itemRef === "local" ? "" : `${w.itemRef} `}${w.itemTitle}?\n\nIts sessions are marked complete, and ${w.path} moves to the archive folder with their logs. Unpushed work moves with it.`,
                )
              )
                return;
              setArchiving(true);
              await attempt(() => call("workspaces.archive", { workspaceId: w.id }), (r) => `Archived to ${r.archivedPath}`);
              setArchiving(false);
            }}
          >
            {archiving ? <Loader2 className="size-3.5 animate-spin" /> : <Archive className="size-3.5" />} Archive
          </Button>
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-2 bg-panel px-3 py-1 text-[12px]">
        <span className="inline-flex shrink-0 items-center gap-1 text-muted">
          <HostIcon className="size-3.5 text-faint" />
          {hostLabel(host)}
        </span>
        <span className="min-w-0 truncate font-mono text-[11px] text-faint" title={w.path}>
          {w.path}
        </span>
        <span className="ml-auto shrink-0 text-[11px] text-faint">{repos.map((r) => r.name).join(", ")}</span>
      </div>
      {starting && (
        <NewSessionDialog
          projectId={w.projectId}
          open
          onOpenChange={(o) => !o && setStarting(false)}
          initialRepoId={repos[0]?.id}
          initialLocations={repos.slice(1).map((r) => r.id)}
          fromItem={link ? itemFromLink(link) : undefined}
        />
      )}
    </div>
  );
}

/** For the wrap-up: the item's active workspace, if it has one. */
export function useActiveWorkspace(itemKey: string): Workspace | null {
  const workspaces = useHub((s) => s.snapshot?.workspaces);
  return workspaces?.find((w) => w.itemKey === itemKey && w.status === "active") ?? null;
}
