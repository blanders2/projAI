import { reduceTranscript } from "@projai/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { ArrowUp, ListPlus, Send, Square, Trash2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { call, useHub, useTranscript } from "../hub.ts";
import { clearSessionNotifications } from "../notifications.ts";
import { AgentWorkbench } from "../plugins.tsx";
import { hostLabel } from "../repo.tsx";
import { attempt, Button, cx, MenuButton, toast } from "../ui.tsx";
import { create } from "zustand";
import { AgentBadge, agentLabel, SessionStatusPill } from "./meta.tsx";
import type { QueuedMessage, SessionControls, SessionUsage } from "@projai/contracts";
import { ControlsBar, cycleModes, setMode } from "./ControlsBar.tsx";
import { RewindDialog } from "./RewindDialog.tsx";
import { TranscriptView } from "./Transcript.tsx";

/** Unsent message per session (also where a rewound message comes back to). */
const useDrafts = create<Record<string, string>>(() => ({}));

/** The agent window: transcript + composer, framed by plugin panels. */
export function SessionView() {
  const { sessionId } = useParams({ from: "/sessions/$sessionId" });
  const snapshot = useHub((s) => s.snapshot);
  const events = useTranscript(sessionId);
  const navigate = useNavigate();
  const session = snapshot?.sessions.find((s) => s.id === sessionId);
  const repo = snapshot?.repos.find((r) => r.id === session?.repoId) ?? null;
  const project = snapshot?.projects.find((p) => p.id === session?.projectId) ?? null;
  const host = snapshot?.hosts.find((h) => h.id === repo?.hostId);
  const transcript = useMemo(() => reduceTranscript(events ?? []), [events]);

  // Looking at the session answers its notification.
  useEffect(() => {
    void clearSessionNotifications(sessionId);
  }, [sessionId, session?.status]);

  // Stick to the bottom while new output arrives, unless the user scrolled up.
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [transcript]);

  const [rewindOpen, setRewindOpen] = useState(false);
  if (!snapshot) return null;
  if (!session) return <div className="p-6 text-muted">Session not found.</div>;

  const rewindEnabled = session.agent === "claude" && (session.status === "idle" || session.status === "stopped");
  const rewindable = transcript.items
    .flatMap((i) => (i.type === "user" && i.messageId ? [{ seq: i.seq, text: i.text }] : []))
    .reverse();
  const onRewound = (text: string | null) => {
    if (text !== null) useDrafts.setState((d) => ({ ...d, [sessionId]: text }));
  };

  const live = session.status === "running" || session.status === "awaiting-approval";
  const stoppable = live || session.status === "idle";

  return (
    <div className="flex h-full flex-col">
      <header className="titlebar titlebar-trailing flex h-11 shrink-0 items-center gap-2.5 border-b border-line px-5">
        <MenuButton />
        <AgentBadge agent={session.agent} />
        <h1 className="min-w-0 truncate text-[14px] font-semibold" title={session.title}>
          {session.title}
        </h1>
        <span className="hidden sm:inline-flex">
          <SessionStatusPill status={session.status} />
        </span>
        <span className="ml-auto hidden truncate text-[11.5px] text-faint md:block">
          {repo?.name} · {hostLabel(host)}
        </span>
        {stoppable && (
          <Button variant="ghost" title="End the agent process (the transcript is kept)" onClick={() => void attempt(() => call("sessions.stop", { sessionId }))}>
            End
          </Button>
        )}
        <Button
          variant="ghost"
          title="Delete this session and its transcript"
          onClick={async () => {
            if (!confirm(`Delete "${session.title}" and its transcript?`)) return;
            const ok = await attempt(() => call("sessions.remove", { sessionId }));
            if (ok) await navigate({ to: "/projects/$projectId", params: { projectId: session.projectId } });
          }}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </header>

      <AgentWorkbench scope={{ project, repo, session }}>
        <div className="flex h-full flex-col">
          <div
            ref={scroller}
            onScroll={(e) => {
              const el = e.currentTarget;
              pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            }}
            className="min-h-0 flex-1 overflow-y-auto"
          >
            {events === null ? (
              <p className="p-6 text-center text-muted">Loading…</p>
            ) : transcript.items.length === 0 ? (
              <EmptyState agent={agentLabel(session.agent)} status={session.status} info={session.agentInfo} />
            ) : (
              <TranscriptView
                items={transcript.items}
                sessionId={sessionId}
                rewind={{ enabled: rewindEnabled, onRewound }}
              />
            )}
          </div>
          <Composer
            sessionId={sessionId}
            status={session.status}
            canResume={session.canResume}
            commands={transcript.meta.commands}
            agent={agentLabel(session.agent)}
            controls={session.controls}
            usage={session.usage}
            queue={session.queue}
            queuePaused={session.queuePaused}
            localCommands={session.agent === "claude" ? [{ name: "rewind", description: "Go back to an earlier message (conversation and/or code)" }] : []}
            onLocalCommand={(name) => {
              if (name !== "rewind") return;
              if (!rewindEnabled) toast("Wait for Claude to finish (or stop it) before rewinding", "error");
              else if (rewindable.length === 0) toast("Nothing to rewind to yet: messages sent before this feature can't be rewound", "error");
              else setRewindOpen(true);
            }}
          />
          <RewindDialog open={rewindOpen} onOpenChange={setRewindOpen} sessionId={sessionId} messages={rewindable} onRewound={onRewound} />
        </div>
      </AgentWorkbench>
    </div>
  );
}

function EmptyState({ agent, status, info }: { agent: string; status: string; info: string | null }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 p-6 text-center text-muted">
      <p className="text-[14px] text-fg">{status === "starting" ? `Starting ${agent}…` : `${agent} is ready`}</p>
      {info && <p className="font-mono text-[11.5px] text-faint">{info}</p>}
    </div>
  );
}

function Composer({
  sessionId,
  status,
  canResume,
  commands,
  agent,
  localCommands,
  onLocalCommand,
  controls,
  usage,
  queue,
  queuePaused,
}: {
  sessionId: string;
  status: string;
  canResume: boolean;
  commands: { name: string; description: string }[];
  agent: string;
  /** projAI's own slash commands (handled here, never sent to the agent). */
  localCommands: { name: string; description: string }[];
  onLocalCommand: (name: string) => void;
  controls: SessionControls | null;
  usage: SessionUsage | null;
  queue: QueuedMessage[];
  queuePaused: boolean;
}) {
  // The draft lives in a small store so "rewind" can put the rewound message back here for editing.
  const text = useDrafts((d) => d[sessionId] ?? "");
  const setText = (t: string) => useDrafts.setState((d) => ({ ...d, [sessionId]: t }));
  const [sending, setSending] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const working = status === "running" || status === "awaiting-approval";
  const blocked = status === "starting" || status === "error" || (status === "stopped" && !canResume);

  // Grow with content up to a limit.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);
  useEffect(() => box.current?.focus(), [sessionId]);

  const runLocal = (name: string) => {
    setText("");
    onLocalCommand(name);
  };

  const send = async () => {
    const t = text.trim();
    const local = localCommands.find((c) => t === `/${c.name}`);
    if (local) return runLocal(local.name);
    // While the agent works, sending queues the message (it goes out when the turn ends).
    if (!t || blocked || sending) return;
    setSending(true);
    const ok = await attempt(() => call("sessions.prompt", { sessionId, text: t }));
    if (ok) setText("");
    setSending(false);
  };

  const slash =
    text.startsWith("/") && !text.includes(" ")
      ? [...localCommands.map((c) => ({ ...c, local: true })), ...commands.map((c) => ({ ...c, local: false }))]
          .filter((c) => c.name.startsWith(text.slice(1)))
          .slice(0, 6)
      : [];
  const active = slash.length ? Math.min(highlight, slash.length - 1) : 0;
  // Like Claude Code: Enter or Tab completes the highlighted command instead of sending the partial text.
  const pick = (c: { name: string; local: boolean }) => {
    setHighlight(0);
    if (c.local) return runLocal(c.name);
    setText(`/${c.name} `);
    box.current?.focus();
  };
  const placeholder =
    status === "stopped"
      ? canResume
        ? `Send a message to resume ${agent}`
        : "This session has ended and cannot be resumed"
      : status === "error"
        ? "The agent could not start"
        : working
          ? `Queue a message; it goes to ${agent} when this turn ends`
          : `Message ${agent}${commands.length ? " — / for commands" : ""}`;

  return (
    <div className="shrink-0 px-5 pb-4">
      <div className="relative mx-auto max-w-[820px]">
        {slash.length > 0 && (
          <div className="absolute bottom-full left-0 mb-1 w-full overflow-hidden rounded-lg border border-line bg-panel shadow-xl">
            {slash.map((c, i) => (
              <button
                key={c.name}
                type="button"
                onMouseEnter={() => setHighlight(i)}
                onClick={() => pick(c)}
                className={cx("flex w-full items-baseline gap-2 px-3 py-1.5 text-left", i === active ? "bg-raised" : "")}
              >
                <span className="font-mono text-[12px]">/{c.name}</span>
                {c.local && <span className="rounded bg-accent/15 px-1 text-[10px] text-accent">projAI</span>}
                <span className="truncate text-[11.5px] text-faint">{c.description}</span>
              </button>
            ))}
          </div>
        )}
        {queue.length > 0 && <QueueList sessionId={sessionId} queue={queue} paused={queuePaused} busy={working || status === "starting"} agent={agent} />}
        <ControlsBar sessionId={sessionId} controls={controls} usage={usage} disabled={status === "starting" || status === "error"} />
        <div className={cx("flex items-end gap-2 rounded-xl border bg-panel p-2 focus-within:border-faint", blocked ? "border-line opacity-60" : "border-line")}>
          <textarea
            ref={box}
            rows={1}
            value={text}
            disabled={blocked}
            placeholder={placeholder}
            onChange={(e) => {
              setText(e.target.value);
              setHighlight(0);
            }}
            onKeyDown={(e) => {
              // Shift+Tab cycles modes, like Claude Code.
              if (e.key === "Tab" && e.shiftKey && controls && controls.modes.length > 1) {
                e.preventDefault();
                const order = cycleModes(controls);
                const next = order[(order.indexOf(controls.mode ?? "") + 1) % order.length];
                if (next) void setMode(sessionId, next);
                return;
              }
              if (slash.length > 0) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setHighlight((active + (e.key === "ArrowDown" ? 1 : slash.length - 1)) % slash.length);
                  return;
                }
                const exact = slash.some((c) => text === `/${c.name}` && !c.local);
                if ((e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !exact)) && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  pick(slash[active]!);
                  return;
                }
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            className="max-h-60 min-h-[28px] flex-1 resize-none bg-transparent px-1.5 py-1 text-[13px] leading-relaxed text-fg outline-none placeholder:text-faint"
          />
          {working && (
            <button
              type="button"
              title="Stop the current turn"
              onClick={() => void attempt(() => call("sessions.cancel", { sessionId }))}
              className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-line text-fg hover:bg-raised"
            >
              <Square className="size-3 fill-current" />
            </button>
          )}
          {(!working || text.trim()) && (
            <button
              type="button"
              title={working ? "Queue (Enter): sends when this turn ends" : "Send (Enter)"}
              disabled={!text.trim() || blocked || sending}
              onClick={() => void send()}
              className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-fg text-bg hover:bg-fg/85 disabled:opacity-30"
            >
              {working ? <ListPlus className="size-4" /> : <ArrowUp className="size-4" />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Messages typed while the agent worked: they go out one by one as turns end. */
function QueueList({ sessionId, queue, paused, busy, agent }: { sessionId: string; queue: QueuedMessage[]; paused: boolean; busy: boolean; agent: string }) {
  return (
    <div className="mb-1.5 overflow-hidden rounded-lg border border-line bg-panel">
      <div className={cx("px-3 py-1 text-[11px]", paused ? "text-warn" : "text-faint")}>
        {paused
          ? "Queue paused (the last turn was stopped or failed). Send these yourself or remove them."
          : `Queued: ${queue.length === 1 ? "goes" : "go"} to ${agent} when the current turn ends`}
      </div>
      {queue.map((q) => (
        <div key={q.id} className="flex items-center gap-2 border-t border-line px-3 py-1.5">
          <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted">{q.text}</span>
          {!busy && (
            <button
              type="button"
              title="Send now"
              onClick={() => void attempt(() => call("sessions.dequeue", { sessionId, id: q.id, send: true }))}
              className="inline-flex size-6 items-center justify-center rounded text-faint hover:bg-raised hover:text-fg"
            >
              <Send className="size-3.5" />
            </button>
          )}
          <button
            type="button"
            title="Remove from queue"
            onClick={() => void attempt(() => call("sessions.dequeue", { sessionId, id: q.id, send: false }))}
            className="inline-flex size-6 items-center justify-center rounded text-faint hover:bg-raised hover:text-fg"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
