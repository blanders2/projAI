import { syncState, type Host, type HostState, type Repo, type RepoStatus, type SyncState, type VcsKind, isVersioned, VCS_INFO } from "@projai/contracts";
import { ArrowDown, ArrowUp, Code2, RefreshCw, SquareTerminal } from "lucide-react";
import { call, useHub } from "./hub.ts";
import { attempt, cx, IconButton } from "./ui.tsx";

const DOT: Record<SyncState, string> = {
  "up-to-date": "bg-ok",
  ahead: "bg-accent",
  behind: "bg-warn",
  diverged: "bg-warn",
  "no-upstream": "bg-faint",
  unknown: "bg-line",
  error: "bg-bad",
};

const LABEL: Record<SyncState, string> = {
  "up-to-date": "Up to date with upstream",
  ahead: "Has commits to push",
  behind: "Behind upstream — pull needed",
  diverged: "Diverged from upstream",
  "no-upstream": "No upstream branch",
  unknown: "Checking…",
  error: "Error",
};

export function repoSync(status: RepoStatus | undefined, hostState: HostState | undefined) {
  if (hostState && hostState.state !== "connected" && !status?.vcs) {
    return { state: (hostState.state === "error" ? "error" : "unknown") as SyncState, detail: hostState.error ?? "Computer not connected" };
  }
  const state = syncState(status?.vcs ?? null, status?.error ?? null);
  return { state, detail: status?.error ?? status?.vcs?.fetchError ?? null };
}

export function SyncDot({ state, detail }: { state: SyncState; detail?: string | null }) {
  return (
    <span
      title={detail ? `${LABEL[state]}: ${detail}` : LABEL[state]}
      className={cx("inline-block size-2 shrink-0 rounded-full", DOT[state], state === "unknown" && "animate-pulse")}
    />
  );
}

/** Compact ↑ahead ↓behind ●dirty counters. */
export function SyncCounts({ status }: { status: RepoStatus | undefined }) {
  const g = status?.vcs;
  if (!g) return null;
  return (
    <span className="flex items-center gap-1.5 font-mono text-[11px] text-muted">
      {g.ahead > 0 && (
        <span className="flex items-center text-accent" title={`${g.ahead} ${VCS_INFO[g.vcs].revision}(s) to push`}>
          <ArrowUp className="size-3" />
          {g.ahead}
        </span>
      )}
      {g.behind > 0 && (
        <span className="flex items-center text-warn" title={`${g.behind} ${VCS_INFO[g.vcs].revision}(s) to ${g.vcs === "svn" ? "update" : "pull"}`}>
          <ArrowDown className="size-3" />
          {g.behind}
        </span>
      )}
      {g.dirty > 0 && (
        <span className="text-muted" title={`${g.dirty} uncommitted change(s)`}>
          ●{g.dirty}
        </span>
      )}
    </span>
  );
}

export function RepoActions({ repo, className }: { repo: Repo; className?: string }) {
  // Opening an editor or terminal happens on the computer, so phones don't get these.
  const local = useHub((s) => s.client?.remote === false);
  return (
    <span className={cx("flex items-center", className)}>
      {local && (
        <>
          <IconButton
            label="Open in VS Code"
            onClick={(e) => {
              e.stopPropagation();
              void attempt(() => call("actions.openInEditor", { repoId: repo.id }), (r) => `Launched: ${r.command}`);
            }}
          >
            <Code2 />
          </IconButton>
          <IconButton
            label="Open in shell"
            onClick={(e) => {
              e.stopPropagation();
              void attempt(() => call("actions.openInShell", { repoId: repo.id }), (r) => `Launched: ${r.command}`);
            }}
          >
            <SquareTerminal />
          </IconButton>
        </>
      )}
      {isVersioned(repo) && (
      <IconButton
        label="Fetch and refresh status"
        onClick={(e) => {
          e.stopPropagation();
          void attempt(() => call("repos.refresh", { repoId: repo.id, fetch: true }));
        }}
      >
        <RefreshCw />
      </IconButton>
      )}
    </span>
  );
}

export function hostLabel(host: Host | undefined) {
  if (!host) return "unknown computer";
  return host.kind === "local" ? "This computer" : host.name;
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "never";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** A small logo for a version-control system: Git's orange diamond, SVN as a blue "S" badge. */
export function VcsLogo({ vcs, className }: { vcs: VcsKind; className?: string }) {
  const name = VCS_INFO[vcs].name;
  return (
    <svg viewBox="0 0 16 16" role="img" aria-label={name} className={cx("size-3.5 shrink-0", className)}>
      <title>{name}</title>
      {vcs === "git" ? (
        <>
          <rect x="3" y="3" width="10" height="10" rx="1.6" transform="rotate(45 8 8)" fill="#F05032" />
          <g stroke="var(--color-panel)" strokeWidth="1.1" strokeLinecap="round" fill="none">
            <path d="M6.6 4.6v6.4M6.6 5.6l3 3" />
          </g>
          <g fill="var(--color-panel)">
            <circle cx="6.6" cy="11" r="1.05" />
            <circle cx="9.8" cy="8.8" r="1.05" />
          </g>
        </>
      ) : (
        <>
          <rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="#809CC9" />
          <text x="8" y="11.7" textAnchor="middle" fontSize="10.5" fontWeight="700" fontFamily="ui-sans-serif, system-ui, sans-serif" fill="var(--color-panel)">
            S
          </text>
        </>
      )}
    </svg>
  );
}
