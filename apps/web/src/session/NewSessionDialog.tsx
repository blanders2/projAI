import { AGENT_KINDS, AGENTS, normalizeRemote, planningMode, validBranchName, workItemBranch, workItemPrompt, type WorkItemStart, type AgentAvailability, type AgentKind, type ClaudeHistorySession, type Repo, type Snapshot, type TrackerStatus, type WorkItem, isVersioned } from "@projai/contracts";
import { useNavigate } from "@tanstack/react-router";
import { GitBranch, History, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { LocationChecklist } from "./locations.tsx";
import { InstallAgentButton } from "../agentInstall.tsx";
import { call, useHub } from "../hub.ts";
import { createWorktrees } from "../createWorktrees.ts";
import { hostLabel, timeAgo } from "../repo.tsx";
import { attempt, cx, Field, FormDialog, Input, toast } from "../ui.tsx";
import { AgentBadge } from "./meta.tsx";

/**
 * Where a session on a work item should run: a location associated with the item, else an instance of the
 * GitHub repository its tracker is, else none (the dialog's first choice).
 */
function locationFor(item: WorkItem, snapshot: Snapshot | null): string | undefined {
  if (!snapshot) return undefined;
  const linked = snapshot.workItemLinks.find((l) => l.itemKey === item.key && l.repoId)?.repoId;
  if (linked) return linked;
  const tracker = snapshot.projectTrackers.find((t) => t.id === item.trackerId);
  const repoName = tracker?.kind === "github-repo" ? tracker.ref : item.repository;
  if (!repoName) return undefined;
  const want = `github.com/${repoName}`.toLowerCase();
  return snapshot.repos.find((r) => r.projectId === item.projectId && normalizeRemote(r.remoteUrl)?.endsWith(want))?.id;
}

/**
 * Pick a location and an agent; the agent starts on that location's computer. With `fromItem`, the session works on
 * that work item: it is associated with it, starts with a message about it, and can move it to "in progress".
 */
export function NewSessionDialog({
  projectId,
  open,
  onOpenChange,
  initialRepoId,
  initialLocations,
  fromItem,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  initialRepoId?: string;
  /** Other locations to preselect under "Also work in" (e.g. the rest of a work item's workspace). */
  initialLocations?: string[];
  fromItem?: WorkItem;
}) {
  const snapshot = useHub((s) => s.snapshot);
  const preferred = snapshot?.settings.defaultAgent ?? null;
  const repos = snapshot?.repos.filter((r) => r.projectId === projectId && !r.archived) ?? [];
  const [repoId, setRepoId] = useState(initialRepoId ?? "");
  const [agent, setAgent] = useState<AgentKind | null>(null);
  const [avail, setAvail] = useState<AgentAvailability[] | null>(null);
  const [detectError, setDetectError] = useState<string | null>(null);
  const navigate = useNavigate();
  const [message, setMessage] = useState("");
  /** From a work item: research and plan first (default from Settings), start working, or wait for you. */
  const [start, setStart] = useState<WorkItemStart>(snapshot?.settings.workItemStart ?? "plan");
  const [move, setMove] = useState<{ status: TrackerStatus; checked: boolean } | null>(null);
  /** Other locations of the project the session also works in (roadmap 14). */
  const [extra, setExtra] = useState<string[]>([]);
  /** Start in a new worktree (separate checkout) of the chosen instance, on its own branch (roadmap 17). */
  const [inWorktree, setInWorktree] = useState(false);
  const [wtBranch, setWtBranch] = useState("");

  // From a work item: prefill the first message, and offer the workflow's "in progress" status.
  useEffect(() => {
    if (!open || !fromItem) return;
    const first = snapshot?.settings.workItemStart ?? "plan";
    setStart(first);
    setMessage(workItemPrompt(fromItem, first));
    setMove(null);
    void call("workItems.reportDraft", { item: fromItem, sessionId: null, completing: false })
      .then((d) => {
        const st = d.statuses.find((x) => x.id === d.suggestedStatusId);
        // Moving it to "in progress" is suggested when work starts, not while it's only being planned.
        if (st) setMove({ status: st, checked: first === "work" });
      })
      .catch(() => {});
  }, [open, fromItem?.key]);

  const repo = repos.find((r) => r.id === repoId) ?? repos[0];
  const host = snapshot?.hosts.find((h) => h.id === repo?.hostId);
  // Only what still fits: not the main location, and other computers only for Claude.
  const extraOk = extra.filter((id) => {
    const r = repos.find((x) => x.id === id);
    return r && r.id !== repo?.id && (r.hostId === repo?.hostId || agent === "claude");
  });

  useEffect(() => {
    if (!open) return;
    setRepoId(initialRepoId ?? (fromItem ? locationFor(fromItem, snapshot) : undefined) ?? repos[0]?.id ?? "");
    setExtra(initialLocations ?? []);
  }, [open, initialRepoId]);

  // Ask the repo's machine which agents it has.
  useEffect(() => {
    if (!open || !repo) return;
    let alive = true;
    setAvail(null);
    setDetectError(null);
    call("agents.detect", { hostId: repo.hostId })
      .then((r) => {
        if (!alive) return;
        setAvail(r.agents);
        const ok = (k: AgentKind | null) => !!k && r.agents.some((a) => a.kind === k && a.available);
        // Keep a choice made in this dialog; otherwise the default from Settings, then the first installed.
        setAgent((cur) => (ok(cur) ? cur : ok(preferred) ? preferred : (r.agents.find((a) => a.available)?.kind ?? null)));
      })
      .catch((err: Error) => alive && setDetectError(err.message));
    return () => {
      alive = false;
    };
  }, [open, repo?.hostId]);

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      wide={!!fromItem}
      title={fromItem ? "Start a session on this work item" : "New agent session"}
      description={
        fromItem
          ? `${fromItem.ref === "local" ? "" : `${fromItem.ref} `}${fromItem.title}`
          : "The agent runs on the computer that holds the repository instance or folder, working in it."
      }
      submitLabel="Start session"
      onSubmit={async () => {
        if (!repo) throw new Error("Add a repository instance or a folder to this project first.");
        if (!agent) throw new Error("Pick an agent.");
        let where = repo.id;
        if (inWorktree && isVersioned(repo)) {
          if (!validBranchName(wtBranch.trim())) throw new Error(`"${wtBranch}" isn't a valid branch name.`);
          const wt = await createWorktrees([repo.id], wtBranch.trim(), fromItem ?? null);
          if (!wt.repos[0]) throw new Error(wt.failed[0]?.error ?? "No worktree was made");
          where = wt.repos[0].id;
        }
        const s = await call("sessions.create", { repoId: where, agent, ...(extraOk.length ? { locations: extraOk } : {}) });
        if (fromItem) {
          // Named after the work item (and kept: renamed sessions aren't retitled by their first message).
          await call("sessions.rename", { sessionId: s.id, title: `${fromItem.ref === "local" ? "" : `${fromItem.ref} `}${fromItem.title}`.slice(0, 200) });
          // Associated first (so it is the session's main work item and the agent gets the work-item tools), then the message.
          await call("workItems.associate", { item: fromItem, sessionId: s.id, repoId: null, note: null });
          if (move?.checked) {
            const r = await call("workItems.report", { item: fromItem, sessionId: s.id, comment: null, statusId: move.status.id, hours: null });
            for (const e of r.errors) toast(e, "error");
          }
          // Planning first: the agent's read-only mode where it has one (Claude: plan mode, which asks you to approve
          // its plan before it changes anything).
          if (start === "plan") {
            const mode = planningMode(s.controls?.modes ?? []);
            if (mode && mode !== s.controls?.mode) await attempt(() => call("sessions.setMode", { sessionId: s.id, mode }));
          }
          if (start !== "none" && message.trim()) await attempt(() => call("sessions.prompt", { sessionId: s.id, text: message.trim() }));
        }
        await navigate({ to: "/sessions/$sessionId", params: { sessionId: s.id } });
      }}
    >
      <Field label="Where it works">
        <select
          value={repo?.id ?? ""}
          onChange={(e) => setRepoId(e.target.value)}
          className="h-8 w-full rounded-md border border-line bg-bg px-2 text-[13px] text-fg outline-none focus:border-accent"
        >
          {repos.length === 0 && <option value="">No repositories or folders in this project</option>}
          {(["git", "folder"] as const).map((kind) => {
            const list = repos.filter((r) => r.kind === kind);
            if (!list.length) return null;
            return (
              <optgroup key={kind} label={kind === "git" ? "Repository instances" : "Folders"}>
                {list.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} — {hostLabel(snapshot?.hosts.find((h) => h.id === r.hostId))}
                  </option>
                ))}
              </optgroup>
            );
          })}
        </select>
      </Field>

      <div className="flex flex-col gap-1.5">
        <span className="text-[12px] font-medium text-muted">Agent on {hostLabel(host)}</span>
        {detectError && <p className="text-[12px] text-bad">{detectError}</p>}
        {!avail && !detectError && (
          <p className="flex items-center gap-2 text-[12px] text-faint">
            <Loader2 className="size-3.5 animate-spin" /> Checking installed agents…
          </p>
        )}
        {avail && (
          <div className="grid grid-cols-2 gap-2">
            {AGENT_KINDS.map((kind) => {
              const a = avail.find((x) => x.kind === kind);
              const ok = a?.available ?? false;
              if (!ok) {
                // Not on that computer: offer to install it there.
                return (
                  <div key={kind} title={a?.hint ?? undefined} className="flex flex-col items-start gap-1 rounded-lg border border-line bg-bg px-3 py-2">
                    <span className="flex items-center gap-2 font-medium opacity-60">
                      <AgentBadge agent={kind} />
                      {AGENTS[kind].label}
                    </span>
                    <span className="text-[11px] text-faint">Not installed</span>
                    {repo && (
                      <InstallAgentButton
                        hostId={repo.hostId}
                        hostName={hostLabel(host)}
                        kind={kind}
                        onInstalled={(agents) => {
                          setAvail(agents);
                          if (agents.some((x) => x.kind === kind && x.available)) setAgent(kind);
                        }}
                      />
                    )}
                  </div>
                );
              }
              return (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setAgent(kind)}
                  title={a?.command.join(" ")}
                  className={cx(
                    "flex flex-col items-start gap-1 rounded-lg border px-3 py-2 text-left transition-colors",
                    agent === kind ? "border-accent bg-accent/10" : "border-line bg-bg hover:border-faint",
                  )}
                >
                  <span className="flex items-center gap-2 font-medium">
                    <AgentBadge agent={kind} />
                    {AGENTS[kind].label}
                  </span>
                  <span className="line-clamp-2 text-[11px] text-faint">{a?.command.join(" ")}</span>
                </button>
              );
            })}
          </div>
        )}
        {avail && agent === null && (
          <p className="text-[11.5px] text-faint">No supported agent found on {hostLabel(host)}. Install one here; you sign in to it once on that computer.</p>
        )}
      </div>

      {repo && isVersioned(repo) && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-line px-3 py-2">
          <label className="flex items-center gap-2 text-[12.5px]">
            <input
              type="checkbox"
              checked={inWorktree}
              onChange={(e) => {
                setInWorktree(e.target.checked);
                if (e.target.checked && !wtBranch) setWtBranch(fromItem ? workItemBranch(fromItem) : `session/${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "")}`);
              }}
            />
            In a new worktree
            <span className="text-faint">its own checkout of {repo.name} on a branch, so other sessions aren't disturbed</span>
          </label>
          {inWorktree && (
            <Input value={wtBranch} onChange={(e) => setWtBranch(e.target.value)} placeholder="branch" className="font-mono" />
          )}
        </div>
      )}

      {repo && repos.length > 1 && (
        <details className="group rounded-lg border border-line px-3 py-2" open={extraOk.length > 0}>
          <summary className="cursor-pointer text-[12px] font-medium text-muted select-none">
            Also work in{extraOk.length ? ` (${extraOk.length})` : ""}
            <span className="ml-1.5 font-normal text-faint">other locations of this project, on this or other computers</span>
          </summary>
          <div className="mt-2">
            <LocationChecklist projectId={projectId} mainRepoId={repo.id} agentIsClaude={agent === "claude"} value={extraOk} onChange={setExtra} />
          </div>
        </details>
      )}

      {fromItem && (
        <>
          <Field
            label="How it starts"
            hint={
              start === "plan"
                ? agent === "claude"
                  ? "Claude starts in plan mode: it researches and can't change anything until you approve its plan."
                  : "The agent is asked to research and plan without changing anything (in its read-only mode, if it has one)."
                : start === "work"
                  ? "The agent starts working on it right away."
                  : "Nothing is sent: the session waits for your first message."
            }
          >
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["plan", "Research and plan"],
                  ["work", "Start working"],
                  ["none", "Don't send anything"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    // Switch the message to this kind, unless you've written your own.
                    if (!message.trim() || message === workItemPrompt(fromItem, start)) setMessage(workItemPrompt(fromItem, k));
                    setStart(k);
                    if (move) setMove({ ...move, checked: k === "work" });
                  }}
                  className={cx("rounded-md border px-3 py-1.5 text-[12.5px]", start === k ? "border-accent bg-accent/10" : "border-line hover:border-faint")}
                >
                  {label}
                </button>
              ))}
            </div>
          </Field>
          {start !== "none" && (
            <Field label="First message" hint="Sent when the session starts. Edit it as you like.">
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={7}
                className="w-full rounded-md border border-line bg-bg px-2.5 py-1.5 font-mono text-[12px] text-fg outline-none focus:border-accent"
              />
            </Field>
          )}
          {move && (
            <label className="flex items-center gap-2 text-[12.5px]">
              <input type="checkbox" checked={move.checked} onChange={(e) => setMove({ ...move, checked: e.target.checked })} />
              Move it to "{move.status.name}" on the tracker
            </label>
          )}
          {agent === "claude" && (
            <p className="text-[11.5px] text-faint">
              Claude gets tools to read the work item, comment, change its status and log time; each change asks you first.
            </p>
          )}
        </>
      )}
      {open && repo && agent === "claude" && !fromItem && <ClaudeHistory repo={repo} onOpened={() => onOpenChange(false)} />}
    </FormDialog>
  );
}

/**
 * Claude Code conversations saved for this repo on its machine (what `claude --resume` lists there, e.g. ones
 * you had in the terminal). Opening one brings its history in; your next message continues it.
 */
function ClaudeHistory({ repo, onOpened }: { repo: Repo; onOpened: () => void }) {
  const [list, setList] = useState<ClaudeHistorySession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    let alive = true;
    setList(null);
    setError(null);
    call("sessions.claudeHistory", { repoId: repo.id })
      .then((r) => alive && setList(r.sessions))
      .catch((err: Error) => alive && setError(err.message));
    return () => {
      alive = false;
    };
  }, [repo.id]);

  const openOne = async (h: ClaudeHistorySession) => {
    if (opening) return;
    setOpening(h.claudeSessionId);
    const sessionId = h.sessionId ?? (await attempt(() => call("sessions.importClaude", { repoId: repo.id, claudeSessionId: h.claudeSessionId })))?.id;
    setOpening(null);
    if (!sessionId) return;
    onOpened();
    await navigate({ to: "/sessions/$sessionId", params: { sessionId } });
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex items-center gap-1.5 text-[12px] font-medium text-muted">
        <History className="size-3.5" /> Or continue a Claude Code conversation from this folder
      </span>
      {error && <p className="text-[12px] text-bad">{error}</p>}
      {!list && !error && (
        <p className="flex items-center gap-2 text-[12px] text-faint">
          <Loader2 className="size-3.5 animate-spin" /> Looking for earlier conversations…
        </p>
      )}
      {list?.length === 0 && <p className="text-[11.5px] text-faint">None yet. Conversations you have with <span className="font-mono">claude</span> in this folder show up here.</p>}
      {list && list.length > 0 && (
        <div className="max-h-52 overflow-y-auto rounded-lg border border-line">
          {list.map((h) => (
            <button
              key={h.claudeSessionId}
              type="button"
              disabled={opening !== null}
              onClick={() => void openOne(h)}
              title={h.firstPrompt ?? h.title}
              className="flex w-full items-center gap-2 border-b border-line px-3 py-1.5 text-left last:border-b-0 hover:bg-raised disabled:opacity-60"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px]">{h.title}</span>
                <span className="flex items-center gap-2 text-[11px] text-faint">
                  {timeAgo(h.updatedAt)}
                  {h.gitBranch && (
                    <span className="inline-flex min-w-0 items-center gap-0.5">
                      <GitBranch className="size-3 shrink-0" />
                      <span className="truncate">{h.gitBranch}</span>
                    </span>
                  )}
                </span>
              </span>
              {opening === h.claudeSessionId ? (
                <Loader2 className="size-3.5 shrink-0 animate-spin text-faint" />
              ) : h.sessionId ? (
                <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 text-[10.5px] text-muted">In projAI</span>
              ) : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
