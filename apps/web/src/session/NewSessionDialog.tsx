import { AGENT_KINDS, AGENTS, normalizeRemote, validBranchName, workItemBranch, workItemPrompt, type WorkItemStart, type AgentAvailability, type AgentKind, type ClaudeHistorySession, type Repo, type Snapshot, type TrackerStatus, type WorkItem, isVersioned } from "@projai/contracts";
import { useNavigate } from "@tanstack/react-router";
import { GitBranch, History, Loader2 } from "lucide-react";
import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { InstallAgentButton } from "../agentInstall.tsx";
import { call, useHub } from "../hub.ts";
import { createWorktrees } from "../createWorktrees.ts";
import { hostLabel, timeAgo } from "../repo.tsx";
import { attempt, cx, Field, FormDialog, Input, toast } from "../ui.tsx";
import { AgentBadge } from "./meta.tsx";
import { openSession } from "./open.ts";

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
  fromItem,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  initialRepoId?: string;
  fromItem?: WorkItem;
}) {
  const snapshot = useHub((s) => s.snapshot);
  const remote = useHub((s) => s.client?.remote ?? false);
  const repos = snapshot?.repos.filter((r) => r.projectId === projectId && !r.archived) ?? [];
  const [repoId, setRepoId] = useState(initialRepoId ?? "");
  const [agent, setAgent] = useState<AgentKind | null>(null);
  const navigate = useNavigate();
  const [message, setMessage] = useState("");
  /** From a work item: research and plan first (default from Settings), start working, or wait for you. */
  const [start, setStart] = useState<WorkItemStart>(snapshot?.settings.workItemStart ?? "plan");
  const [move, setMove] = useState<{ status: TrackerStatus; checked: boolean } | null>(null);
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

  useEffect(() => {
    if (!open) return;
    setRepoId(initialRepoId ?? (fromItem ? locationFor(fromItem, snapshot) : undefined) ?? repos[0]?.id ?? "");
  }, [open, initialRepoId]);

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      wide={!!fromItem}
      title={fromItem ? "Start a session on this issue" : "New agent session"}
      description={
        fromItem
          ? `${fromItem.ref === "local" ? "" : `${fromItem.ref} `}${fromItem.title}`
          : "The agent runs on the computer that holds the repository instance or folder, working in it."
      }
      submitLabel={remote ? "Add session" : "Start session"}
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
        const s = await call("sessions.create", { repoId: where, agent });
        if (fromItem) {
          // Named after the work item (and kept: renamed sessions aren't retitled by their first message).
          await call("sessions.rename", { sessionId: s.id, title: `${fromItem.ref === "local" ? "" : `${fromItem.ref} `}${fromItem.title}`.slice(0, 200) });
          // Associated first (so it is the session's main work item and the agent gets the work-item tools), then the message.
          await call("workItems.associate", { item: fromItem, sessionId: s.id, repoId: null, note: null });
          if (move?.checked) {
            const r = await call("workItems.report", { item: fromItem, sessionId: s.id, comment: null, statusId: move.status.id, hours: null });
            for (const e of r.errors) toast(e, "error");
          }
        }
        // The session runs in the agent's own app, opened on this computer (a phone just adds it, to open later).
        // From a work item, the first message is prefilled there (Claude's app) or sent to start with (a terminal).
        if (!remote) await openSession(s.id, undefined, fromItem && start !== "none" && message.trim() ? message.trim() : undefined);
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

      <AgentPicker open={open} hostId={repo?.hostId ?? null} hostName={hostLabel(host)} agent={agent} setAgent={setAgent} />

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

      {fromItem && (
        <>
          <Field
            label="How it starts"
            hint={
              start === "plan"
                ? "The agent is asked to research and plan without changing anything (switch Claude to plan mode in its window if you like)."
                : start === "work"
                  ? "The agent is asked to start working on it right away."
                  : "Nothing is prefilled: the session waits for your first message."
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
            <Field label="First message" hint="Prefilled in Claude's app (press Enter there), or sent first in a terminal. Edit it as you like.">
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
              Claude gets tools to read the issue, comment, change its status and log time; each change asks you first.
            </p>
          )}
        </>
      )}
      {open && repo && agent === "claude" && !fromItem && <ClaudeHistory repo={repo} onOpened={() => onOpenChange(false)} />}
    </FormDialog>
  );
}

/**
 * The agents installed on a computer, to pick one (preselected: a choice already made, else Settings' default agent,
 * else the first installed); ones that aren't installed can be installed there.
 */
export function AgentPicker({
  open,
  hostId,
  hostName,
  agent,
  setAgent,
}: {
  open: boolean;
  hostId: string | null;
  hostName: string;
  agent: AgentKind | null;
  setAgent: Dispatch<SetStateAction<AgentKind | null>>;
}) {
  const preferred = useHub((s) => s.snapshot?.settings.defaultAgent ?? null);
  const [avail, setAvail] = useState<AgentAvailability[] | null>(null);
  const [detectError, setDetectError] = useState<string | null>(null);

  // Ask the computer which agents it has.
  useEffect(() => {
    if (!open || !hostId) return;
    let alive = true;
    setAvail(null);
    setDetectError(null);
    call("agents.detect", { hostId })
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
  }, [open, hostId]);

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12px] font-medium text-muted">Agent on {hostName}</span>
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
                  {hostId && (
                    <InstallAgentButton
                      hostId={hostId}
                      hostName={hostName}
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
        <p className="text-[11.5px] text-faint">No supported agent found on {hostName}. Install one here; you sign in to it once on that computer.</p>
      )}
    </div>
  );
}

/**
 * A chat: an agent session in no project (only the sidebar's + starts one). It runs on this computer in a new folder
 * of its own, so there is nothing to choose but the agent.
 */
export function NewChatDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const remote = useHub((s) => s.client?.remote ?? false);
  const host = useHub((s) => s.snapshot?.hosts.find((h) => h.kind === "local"));
  const [agent, setAgent] = useState<AgentKind | null>(null);
  const navigate = useNavigate();
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="New chat"
      description="A conversation with an agent outside any project. It runs on the computer running projAI, in a new folder of its own."
      submitLabel={remote ? "Add chat" : "Start chat"}
      onSubmit={async () => {
        if (!agent) throw new Error("Pick an agent.");
        const s = await call("sessions.createChat", { agent });
        // Like any session, it runs in the agent's own app on this computer (a phone just adds it, to open later).
        if (!remote) await openSession(s.id);
        await navigate({ to: "/sessions/$sessionId", params: { sessionId: s.id } });
      }}
    >
      <AgentPicker open={open} hostId={host?.id ?? null} hostName={hostLabel(host)} agent={agent} setAgent={setAgent} />
    </FormDialog>
  );
}

/**
 * Claude Code conversations saved for this repo on its machine (what `claude --resume` lists there, e.g. ones
 * you had in the terminal). Picking one adds it to projAI as a session; opening that continues the conversation.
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
