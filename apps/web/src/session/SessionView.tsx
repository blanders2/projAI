import { reduceTranscript, type Session, type StoredEvent, type TranscriptItem } from "@projai/contracts";
import { Menu } from "@base-ui/react/menu";
import { useParams } from "@tanstack/react-router";
import { ChevronDown, CircleCheck, ExternalLink, Loader2, MessageSquareText, PanelRightClose, PanelRightOpen, Pin, SquareTerminal } from "lucide-react";
import { useEffect, useState } from "react";
import { call, useHub, useTranscript } from "../hub.ts";
import { clearSessionNotifications } from "../notifications.ts";
import { AgentWorkbench } from "../plugins.tsx";
import { LocationsDialog, useSessionLocations } from "./locations.tsx";
import { DetailsPanel, useSessionPanel } from "./DetailsPanel.tsx";
import { attempt, Button, cx, IconButton, MenuButton } from "../ui.tsx";
import { AgentBadge, agentLabel, SessionStatusPill } from "./meta.tsx";
import { RenameSessionDialog, SessionMenu } from "./SessionMenu.tsx";
import { openSession, openTarget } from "./open.ts";
import { RichText } from "./RichText.tsx";

/**
 * A session's page. The session itself runs in the agent's own app (Claude's desktop app, or a CLI in your
 * terminal): here you open it, see what it is doing and what you asked when, read the conversation from the agent's
 * history, and manage where it works (the Details panel).
 */
export function SessionView() {
  const { sessionId } = useParams({ from: "/sessions/$sessionId" });
  const snapshot = useHub((s) => s.snapshot);
  const remote = useHub((s) => s.client?.remote ?? false);
  const events = useTranscript(sessionId);
  const session = snapshot?.sessions.find((s) => s.id === sessionId);
  const repo = snapshot?.repos.find((r) => r.id === session?.repoId) ?? null;
  const host = snapshot?.hosts.find((h) => h.id === repo?.hostId);
  const project = snapshot?.projects.find((p) => p.id === session?.projectId) ?? null;
  const locations = useSessionLocations(session);
  const [editingLocations, setEditingLocations] = useState(false);
  const panel = useSessionPanel();
  const [phoneDetails, setPhoneDetails] = useState(false);
  const [renaming, setRenaming] = useState(false);

  // Looking at the session answers its notification.
  useEffect(() => {
    void clearSessionNotifications(sessionId);
  }, [sessionId, session?.status]);

  if (!snapshot) return null;
  if (!session) return <div className="p-6 text-muted">Session not found.</div>;
  const target = openTarget(session, host, snapshot.settings.claudeOpenIn);

  return (
    <div className="flex h-full flex-col">
      <header className="titlebar titlebar-trailing flex h-11 shrink-0 items-center gap-2.5 border-b border-line px-5">
        <MenuButton />
        <AgentBadge agent={session.agent} />
        <h1
          className="min-w-0 truncate text-[14px] font-semibold"
          title={`${session.title} (double-click to rename)`}
          onDoubleClick={() => setRenaming(true)}
        >
          {session.title}
        </h1>
        {session.pinnedAt && <Pin aria-label="Pinned" className="size-3 shrink-0 text-faint" />}
        <span className="hidden sm:inline-flex">
          {session.completedAt ? (
            <span className="inline-flex h-5 items-center gap-1 rounded-full bg-raised px-2 text-[11px] font-medium text-muted" title="Marked complete">
              <CircleCheck className="size-3" /> Completed
            </span>
          ) : (
            <SessionStatusPill status={session.status} />
          )}
        </span>
        <span className="ml-auto" />
        {!remote && <OpenButton session={session} target={target} canUseApp={session.agent === "claude" && host?.kind === "local"} />}
        <SessionMenu session={session} />
        {/* The Details panel, on the right: a column on wide screens (remembered on the hub), a drawer on phones. */}
        <IconButton label={panel.open ? "Hide details" : "Show details"} className="hidden md:inline-flex" onClick={() => panel.setOpen(!panel.open)}>
          {panel.open ? <PanelRightClose /> : <PanelRightOpen />}
        </IconButton>
        <IconButton label="Details" className="md:hidden" onClick={() => setPhoneDetails(true)}>
          <PanelRightOpen />
        </IconButton>
        <RenameSessionDialog session={session} open={renaming} onOpenChange={setRenaming} />
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <AgentWorkbench scope={{ project, repo, session }}>
            <div className="h-full overflow-y-auto">
              <div className="mx-auto flex max-w-[820px] flex-col gap-4 px-5 py-6">
                <Where session={session} target={target} remote={remote} />
                <Activity events={events} />
                {session.agent === "claude" && session.agentSessionId && <Conversation sessionId={session.id} />}
              </div>
            </div>
            <LocationsDialog session={session} open={editingLocations} onOpenChange={setEditingLocations} />
          </AgentWorkbench>
        </div>
        <DetailsPanel
          session={session}
          locations={locations}
          onEditLocations={() => setEditingLocations(true)}
          phoneOpen={phoneDetails}
          onPhoneClose={() => setPhoneDetails(false)}
        />
      </div>
    </div>
  );
}

const PLACE = { app: "Claude's app", terminal: "your terminal" } as const;

/** Open (in the usual place), with the other place in a menu for Claude sessions on this computer. */
function OpenButton({ session, target, canUseApp }: { session: Session; target: "app" | "terminal"; canUseApp: boolean }) {
  const [busy, setBusy] = useState(false);
  const run = async (where?: "app" | "terminal") => {
    setBusy(true);
    await openSession(session.id, where);
    setBusy(false);
  };
  const other = target === "app" ? "terminal" : "app";
  return (
    <span className="inline-flex">
      <Button variant="primary" disabled={busy} onClick={() => void run()} className={cx(canUseApp && "rounded-r-none")} title={`Open in ${PLACE[target]}`}>
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : target === "app" ? <ExternalLink className="size-3.5" /> : <SquareTerminal className="size-3.5" />}
        {session.agentSessionId ? "Continue" : "Open"}
        <span className="hidden lg:inline"> in {target === "app" ? "Claude" : "terminal"}</span>
      </Button>
      {canUseApp && (
        <Menu.Root>
          <Menu.Trigger aria-label="Open elsewhere" className="inline-flex h-7 items-center rounded-r-md border-l border-bg/20 bg-fg px-1.5 text-bg hover:bg-fg/85">
            <ChevronDown className="size-3.5" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner side="bottom" align="end" sideOffset={4} className="no-drag z-50">
              <Menu.Popup className="no-drag rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
                <Menu.Item onClick={() => void run(other)} className="cursor-default rounded-md px-2.5 py-1.5 text-[12.5px] outline-none data-[highlighted]:bg-raised">
                  Open in {PLACE[other]}
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      )}
    </span>
  );
}

/** Where the session runs and what to do there. */
function Where({ session, target, remote }: { session: Session; target: "app" | "terminal"; remote: boolean }) {
  const agent = agentLabel(session.agent);
  const text = (() => {
    switch (session.status) {
      case "starting":
        return target === "app"
          ? "Opening in Claude's app. Confirm the folder there; projAI picks the session up when Claude starts."
          : `Opening ${agent} in your terminal…`;
      case "running":
        return `${agent} is working. Follow it and steer it in its own window.`;
      case "awaiting-approval":
        return `${agent} is waiting for your permission in its window.`;
      case "idle":
        return session.agent === "claude" ? `Open in ${agent}, waiting for you.` : `Opened in your terminal. projAI doesn't see what ${agent} does there.`;
      case "error":
        return session.error ?? "It could not be opened.";
      default:
        return session.agentSessionId
          ? `Not open. ${remote ? "Continue it on your computer." : "Continue picks up the same conversation."}`
          : remote
            ? "Not opened yet. Open it on your computer."
            : `Open starts ${agent} in ${target === "app" ? "Claude's desktop app" : "your terminal"}, in this session's folder.`;
    }
  })();
  return <p className={cx("rounded-lg border border-line bg-panel px-3 py-2.5 text-[13px]", session.status === "error" ? "text-bad" : "text-muted")}>{text}</p>;
}

const time = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const took = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);

/** What you asked and when each turn ended, as projAI's plugin reported it. */
function Activity({ events }: { events: StoredEvent[] | null }) {
  if (events === null) return <p className="text-center text-muted">Loading…</p>;
  const rows: { seq: number; text: string; at: string; done: { at: string; ms: number } | null }[] = [];
  for (const e of events) {
    if (e.event.kind === "user") rows.push({ seq: e.seq, text: e.event.text, at: e.ts, done: null });
    else if (e.event.kind === "turn_end" && rows.length && !rows[rows.length - 1]!.done) {
      const last = rows[rows.length - 1]!;
      last.done = { at: e.ts, ms: Date.parse(e.ts) - Date.parse(last.at) };
    }
  }
  if (!rows.length) return <p className="py-6 text-center text-[13px] text-faint">Your messages to the agent show up here, with their times.</p>;
  return (
    <section>
      <h2 className="mb-2 text-[11px] font-semibold tracking-wide text-faint uppercase">Your messages</h2>
      <ol className="flex flex-col gap-2">
        {rows.map((r) => (
          <li key={r.seq} className="rounded-lg border border-line bg-panel px-3 py-2">
            <div className="line-clamp-4 text-[13px] whitespace-pre-wrap">{r.text}</div>
            <div className="mt-1 text-[11px] text-faint">
              {time(r.at)}
              {r.done ? ` · done in ${took(r.done.ms)}` : ""}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The conversation as Claude saved it (read on the session's computer when you ask). */
function Conversation({ sessionId }: { sessionId: string }) {
  const [items, setItems] = useState<TranscriptItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const load = async () => {
    setLoading(true);
    const r = await attempt(() => call("sessions.history", { sessionId }));
    if (r) setItems(reduceTranscript(r.events).items);
    setLoading(false);
  };
  if (!items) {
    return (
      <div>
        <Button disabled={loading} onClick={() => void load()}>
          {loading ? <Loader2 className="size-3.5 animate-spin" /> : <MessageSquareText className="size-3.5" />} Show the conversation
        </Button>
      </div>
    );
  }
  const shown = items.filter((i) => i.type === "user" || i.type === "agent" || i.type === "tool");
  return (
    <section>
      <h2 className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wide text-faint uppercase">
        Conversation
        <button type="button" onClick={() => void load()} className="font-normal tracking-normal normal-case text-faint hover:text-fg">
          refresh
        </button>
      </h2>
      {shown.length === 0 ? (
        <p className="text-[13px] text-faint">Nothing saved yet.</p>
      ) : (
        <div className="flex flex-col gap-3 text-[13px]">
          {shown.map((i) =>
            i.type === "user" ? (
              <div key={i.key} className="self-end rounded-lg bg-raised px-3 py-2 whitespace-pre-wrap">
                {i.text}
              </div>
            ) : i.type === "agent" ? (
              <RichText key={i.key} text={i.text} />
            ) : i.type === "tool" ? (
              <div key={i.key} className="truncate font-mono text-[11.5px] text-faint">
                {i.title}
              </div>
            ) : null,
          )}
        </div>
      )}
    </section>
  );
}
