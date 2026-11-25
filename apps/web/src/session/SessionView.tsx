import { reduceTranscript } from "@projai/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { ArrowUp, Square, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { call, useHub, useTranscript } from "../hub.ts";
import { clearSessionNotifications } from "../notifications.ts";
import { AgentWorkbench } from "../plugins.tsx";
import { hostLabel } from "../repo.tsx";
import { attempt, Button, cx, MenuButton } from "../ui.tsx";
import { create } from "zustand";
import { AgentBadge, agentLabel, SessionStatusPill } from "./meta.tsx";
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

  if (!snapshot) return null;
  if (!session) return <div className="p-6 text-muted">Session not found.</div>;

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
                rewind={{
                  enabled: session.agent === "claude" && (session.status === "idle" || session.status === "stopped"),
                  onRewound: (text) => text !== null && useDrafts.setState((d) => ({ ...d, [sessionId]: text })),
                }}
              />
            )}
          </div>
          <Composer
            sessionId={sessionId}
            status={session.status}
            canResume={session.canResume}
            commands={transcript.meta.commands}
            agent={agentLabel(session.agent)}
          />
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
}: {
  sessionId: string;
  status: string;
  canResume: boolean;
  commands: { name: string; description: string }[];
  agent: string;
}) {
  // The draft lives in a small store so "rewind" can put the rewound message back here for editing.
  const text = useDrafts((d) => d[sessionId] ?? "");
  const setText = (t: string) => useDrafts.setState((d) => ({ ...d, [sessionId]: t }));
  const [sending, setSending] = useState(false);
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

  const send = async () => {
    const t = text.trim();
    if (!t || working || blocked || sending) return;
    setSending(true);
    const ok = await attempt(() => call("sessions.prompt", { sessionId, text: t }));
    if (ok) setText("");
    setSending(false);
  };

  const slash = text.startsWith("/") && !text.includes(" ") ? commands.filter((c) => c.name.startsWith(text.slice(1))).slice(0, 6) : [];
  const placeholder =
    status === "stopped"
      ? canResume
        ? `Send a message to resume ${agent}`
        : "This session has ended and cannot be resumed"
      : status === "error"
        ? "The agent could not start"
        : `Message ${agent}${commands.length ? " — / for commands" : ""}`;

  return (
    <div className="shrink-0 px-5 pb-4">
      <div className="relative mx-auto max-w-[820px]">
        {slash.length > 0 && (
          <div className="absolute bottom-full left-0 mb-1 w-full overflow-hidden rounded-lg border border-line bg-panel shadow-xl">
            {slash.map((c) => (
              <button
                key={c.name}
                type="button"
                onClick={() => {
                  setText(`/${c.name} `);
                  box.current?.focus();
                }}
                className="flex w-full items-baseline gap-2 px-3 py-1.5 text-left hover:bg-raised"
              >
                <span className="font-mono text-[12px]">/{c.name}</span>
                <span className="truncate text-[11.5px] text-faint">{c.description}</span>
              </button>
            ))}
          </div>
        )}
        <div className={cx("flex items-end gap-2 rounded-xl border bg-panel p-2 focus-within:border-faint", blocked ? "border-line opacity-60" : "border-line")}>
          <textarea
            ref={box}
            rows={1}
            value={text}
            disabled={blocked}
            placeholder={placeholder}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            className="max-h-60 min-h-[28px] flex-1 resize-none bg-transparent px-1.5 py-1 text-[13px] leading-relaxed text-fg outline-none placeholder:text-faint"
          />
          {working ? (
            <button
              type="button"
              title="Stop the current turn"
              onClick={() => void attempt(() => call("sessions.cancel", { sessionId }))}
              className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-fg text-bg hover:bg-fg/85"
            >
              <Square className="size-3 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              title="Send (Enter)"
              disabled={!text.trim() || blocked || sending}
              onClick={() => void send()}
              className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-fg text-bg hover:bg-fg/85 disabled:opacity-30"
            >
              <ArrowUp className="size-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
