import { locationLabels, type Host, type Repo, type Session, type Snapshot } from "@projai/contracts";
import { Folder, FolderGit2, FolderPlus, Monitor, Plus, Server } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { call, useHub } from "../hub.ts";
import { AddRepoDialog } from "../dialogs.tsx";
import { hostLabel } from "../repo.tsx";
import { cx, FormDialog } from "../ui.tsx";

/**
 * A session's locations (roadmap 14): its main one, where the agent runs, and the others it also works in. Labels
 * match the hub's (`locationLabels`), so `@label:path` mentions and the agent's tool calls line up.
 */

export interface SessionLocationView {
  repo: Repo;
  host: Host | undefined;
  label: string;
  main: boolean;
  /** On another computer than the main one: reached through projAI's location tools. */
  remote: boolean;
}

export function sessionLocations(snapshot: Snapshot, session: Pick<Session, "repoId" | "locations">): SessionLocationView[] {
  const repoOf = (id: string) => snapshot.repos.find((r) => r.id === id);
  const main = repoOf(session.repoId);
  if (!main) return [];
  const extras = session.locations.map(repoOf).filter((r): r is Repo => r !== undefined);
  const hostOf = (id: string) => snapshot.hosts.find((h) => h.id === id);
  const labels = locationLabels([main, ...extras].map((r) => ({ repoId: r.id, name: r.name, computer: hostOf(r.hostId)?.name ?? r.hostId })));
  return [main, ...extras].map((r, i) => ({ repo: r, host: hostOf(r.hostId), label: labels.get(r.id)!, main: i === 0, remote: r.hostId !== main.hostId }));
}

export function useSessionLocations(session: Pick<Session, "repoId" | "locations"> | undefined): SessionLocationView[] {
  const snapshot = useHub((s) => s.snapshot);
  const key = session ? `${session.repoId}|${session.locations.join(",")}` : "";
  return useMemo(() => (snapshot && session ? sessionLocations(snapshot, session) : []), [snapshot, key]);
}

const KindIcon = ({ repo, className }: { repo: Repo; className?: string }) =>
  repo.kind === "folder" ? <Folder className={className} /> : <FolderGit2 className={className} />;

/** "web · This computer  +  api · lab-server": the header line of a session with several locations. */
export function LocationChips({ locations, onEdit }: { locations: SessionLocationView[]; onEdit?: () => void }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
      {locations.map((l) => (
        <button
          key={l.repo.id}
          type="button"
          onClick={onEdit}
          title={`${l.repo.path} on ${hostLabel(l.host)}${l.main ? " (the agent runs here)" : l.remote ? " (through projAI's location tools)" : " (an extra working directory)"}`}
          className={cx(
            "inline-flex h-5 max-w-[220px] shrink-0 items-center gap-1 rounded-full px-2 text-[11px]",
            l.main ? "bg-raised text-muted" : "border border-line text-faint hover:text-muted",
          )}
        >
          <KindIcon repo={l.repo} className="size-3 shrink-0" />
          <span className="truncate">
            {l.main ? l.repo.name : l.label} · {hostLabel(l.host)}
          </span>
        </button>
      ))}
    </span>
  );
}

/**
 * The project's other locations as a checklist (for a new session, or to change a session's). Other computers'
 * locations need Claude Code, which reaches them through projAI's tools.
 */
export function LocationChecklist({
  projectId,
  mainRepoId,
  agentIsClaude,
  value,
  onChange,
}: {
  projectId: string;
  mainRepoId: string;
  agentIsClaude: boolean;
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const snapshot = useHub((s) => s.snapshot);
  const main = snapshot?.repos.find((r) => r.id === mainRepoId);
  const others = useMemo(
    () =>
      (snapshot?.repos ?? [])
        .filter((r) => r.projectId === projectId && r.id !== mainRepoId && !r.archived)
        // The main location's computer first, then by name.
        .sort((a, b) => Number(a.hostId !== main?.hostId) - Number(b.hostId !== main?.hostId) || a.name.localeCompare(b.name)),
    [snapshot, projectId, mainRepoId, main?.hostId],
  );
  if (!snapshot || !main) return null;
  if (!others.length) return <p className="text-[12px] text-faint">This project has no other locations yet.</p>;
  return (
    <div className="overflow-hidden rounded-lg border border-line">
      {others.map((r) => {
        const host = snapshot.hosts.find((h) => h.id === r.hostId);
        const remote = r.hostId !== main.hostId;
        const blocked = remote && !agentIsClaude;
        const on = value.includes(r.id);
        return (
          <label
            key={r.id}
            className={cx("flex items-center gap-2.5 border-b border-line px-3 py-2 last:border-b-0", blocked ? "opacity-50" : "cursor-pointer hover:bg-raised")}
            title={blocked ? "Locations on other computers need Claude Code for now" : r.path}
          >
            <input
              type="checkbox"
              disabled={blocked}
              checked={on}
              onChange={(e) => onChange(e.target.checked ? [...value, r.id] : value.filter((x) => x !== r.id))}
            />
            <KindIcon repo={r} className="size-3.5 shrink-0 text-muted" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px]">{r.name}</span>
              <span className="block truncate font-mono text-[11px] text-faint">{r.path}</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-faint">
              {host?.kind === "local" ? <Monitor className="size-3" /> : <Server className="size-3" />}
              {hostLabel(host)}
              {remote && <span className="text-faint">{agentIsClaude ? " · via tools" : " · Claude only"}</span>}
            </span>
          </label>
        );
      })}
    </div>
  );
}

const RUNNING = new Set(["running", "awaiting-approval", "starting"]);

export function LocationsDialog({ session, open, onOpenChange }: { session: Session; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [ids, setIds] = useState(session.locations);
  useEffect(() => {
    if (open) setIds(session.locations);
  }, [open, session.locations.join(",")]);
  const [adding, setAdding] = useState<"instance" | "folder" | null>(null);
  const live = session.status === "idle";
  const main = useHub((s) => s.snapshot?.repos.find((r) => r.id === session.repoId));
  /** Ticks a location just added to the project (unless it's another computer's and the agent can't reach it). */
  const tick = (repo: Repo) => {
    if (repo.id === session.repoId || (repo.hostId !== main?.hostId && session.agent !== "claude")) return;
    setIds((cur) => (cur.includes(repo.id) ? cur : [...cur, repo.id]));
  };
  return (
    <>
      <FormDialog
        open={open}
        onOpenChange={onOpenChange}
        title="Locations"
        description={
          <>
            The agent runs in its main location and can also work in these. On the same computer they're extra working directories; on
            other computers Claude reaches them through projAI's tools, asking before edits and commands.
            {live && " Changing them ends the agent now; it resumes with them at your next message."}
            {RUNNING.has(session.status) && " The agent is working: change them when it's done."}
          </>
        }
        submitLabel="Save"
        onSubmit={async () => {
          if (RUNNING.has(session.status)) throw new Error("Wait for the agent to finish its turn, or stop it.");
          await call("sessions.setLocations", { sessionId: session.id, repoIds: ids });
        }}
      >
        <LocationChecklist projectId={session.projectId} mainRepoId={session.repoId} agentIsClaude={session.agent === "claude"} value={ids} onChange={setIds} />
        {/* Not in the project yet: it's added to the project, and ticked here. */}
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={() => setAdding("instance")} className="inline-flex items-center gap-1 text-[12px] text-accent hover:underline">
            <Plus className="size-3" /> Add repository instance…
          </button>
          <button type="button" onClick={() => setAdding("folder")} className="inline-flex items-center gap-1 text-[12px] text-accent hover:underline">
            <FolderPlus className="size-3" /> Add folder…
          </button>
        </div>
      </FormDialog>
      {/* Outside the form above: React bubbles a nested dialog's submit through the component tree. */}
      {adding && <AddRepoDialog projectId={session.projectId} kind={adding} open onOpenChange={(o) => !o && setAdding(null)} onAdded={tick} />}
    </>
  );
}
