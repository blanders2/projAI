import { activeMention, IMAGE_TYPES, mentionText, reduceTranscript, type Attachment } from "@projai/contracts";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { ArrowUp, Boxes, ChevronRight, CircleCheck, Folder, FolderGit2, ImageIcon, Pin, ListPlus, Loader2, Monitor, Paperclip, Plus, Send, Server, Square, Trash2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { attachmentUrl, call, useHub, useTranscript } from "../hub.ts";
import { clearSessionNotifications } from "../notifications.ts";
import { AgentWorkbench } from "../plugins.tsx";
import { hostLabel } from "../repo.tsx";
import { LocationChips, LocationsDialog, useSessionLocations, type SessionLocationView } from "./locations.tsx";
import { attempt, Button, cx, MenuButton, toast } from "../ui.tsx";
import { create } from "zustand";
import { AgentBadge, agentLabel, SessionStatusPill } from "./meta.tsx";
import type { QueuedMessage, Session, SessionControls, SessionUsage } from "@projai/contracts";
import { LinkChips, TrackerIcon, useSessionLinks } from "../trackers.tsx";
import { ControlsBar, cycleModes, setMode } from "./ControlsBar.tsx";
import { RewindDialog } from "./RewindDialog.tsx";
import { RenameSessionDialog, SessionMenu } from "./SessionMenu.tsx";
import { isImageFile, uploadImage } from "./images.ts";
import { TranscriptView, type Rewound } from "./Transcript.tsx";

/** Unsent message per session (also where a rewound message comes back to). */
const useDrafts = create<Record<string, string>>(() => ({}));
/** Images attached to the unsent message, per session. */
const useDraftImages = create<Record<string, Attachment[]>>(() => ({}));
const NO_IMAGES: Attachment[] = [];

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
  const locations = useSessionLocations(session);
  const [editingLocations, setEditingLocations] = useState(false);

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
  const [renaming, setRenaming] = useState(false);
  if (!snapshot) return null;
  if (!session) return <div className="p-6 text-muted">Session not found.</div>;

  const rewindEnabled = session.agent === "claude" && (session.status === "idle" || session.status === "stopped");
  const rewindable = transcript.items
    .flatMap((i) => (i.type === "user" && i.messageId ? [{ seq: i.seq, text: i.text }] : []))
    .reverse();
  const onRewound = ({ text, attachments }: Rewound) => {
    if (text === null) return;
    useDrafts.setState((d) => ({ ...d, [sessionId]: text }));
    useDraftImages.setState((d) => ({ ...d, [sessionId]: attachments }));
  };

  const live = session.status === "running" || session.status === "awaiting-approval";
  const stoppable = live || session.status === "idle";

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
            <span
              className="inline-flex h-5 items-center gap-1 rounded-full bg-raised px-2 text-[11px] font-medium text-muted"
              title="Marked complete. Sending a message reopens it."
            >
              <CircleCheck className="size-3" /> Completed
            </span>
          ) : (
            <SessionStatusPill status={session.status} />
          )}
        </span>
        <SessionMenu session={session} className="ml-auto" />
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
        <RenameSessionDialog session={session} open={renaming} onOpenChange={setRenaming} />
      </header>

      <SessionContextBar session={session} locations={locations} onEditLocations={() => setEditingLocations(true)} />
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
            repoId={session.repoId}
            locations={locations}
            status={session.status}
            canResume={session.canResume}
            acceptsImages={session.acceptsImages}
            commands={transcript.meta.commands}
            agent={agentLabel(session.agent)}
            controls={session.controls}
            usage={session.usage}
            queue={session.queue}
            queuePaused={session.queuePaused}
            isClaude={session.agent === "claude"}
            localCommands={session.agent === "claude" ? [{ name: "rewind", description: "Go back to an earlier message (conversation and/or code)" }] : []}
            onLocalCommand={(name) => {
              if (name !== "rewind") return;
              if (!rewindEnabled) toast("Wait for Claude to finish (or stop it) before rewinding", "error");
              else if (rewindable.length === 0) toast("Nothing to rewind to yet: messages sent before this feature can't be rewound", "error");
              else setRewindOpen(true);
            }}
          />
          <RewindDialog
            open={rewindOpen}
            onOpenChange={setRewindOpen}
            sessionId={sessionId}
            messages={rewindable}
            onRewound={onRewound}
            mainOnly={locations.length > 1 ? (locations[0]?.repo.name ?? null) : null}
          />
          <LocationsDialog session={session} open={editingLocations} onOpenChange={setEditingLocations} />
        </div>
      </AgentWorkbench>
    </div>
  );
}

/** The work items this session is associated with (main one starred), under the header. */
/**
 * Where this session is, always in view under the header: its project, the repository or folder it runs in (with
 * branch, computer and path), the other locations it also works in, and its work items.
 */
function SessionContextBar({ session, locations, onEditLocations }: { session: Session; locations: SessionLocationView[]; onEditLocations: () => void }) {
  const links = useSessionLinks(session.id);
  const snapshot = useHub((s) => s.snapshot);
  if (!snapshot) return null;
  const project = snapshot.projects.find((p) => p.id === session.projectId);
  const tracker = project?.nameTrackerId ? snapshot.projectTrackers.find((t) => t.id === project.nameTrackerId) : undefined;
  const main = locations.find((l) => l.main);
  const others = locations.filter((l) => !l.main);
  const branch = main ? snapshot.repoStatuses.find((st) => st.repoId === main.repo.id)?.git?.branch : null;
  const HostIcon = main?.host?.kind === "ssh" ? Server : Monitor;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-5 py-1.5 text-[12px]">
      {project && (
        <Link to="/projects/$projectId" params={{ projectId: project.id }} className="inline-flex min-w-0 items-center gap-1 font-medium text-muted hover:text-fg" title="Project">
          {tracker ? <TrackerIcon kind={tracker.kind} /> : <Boxes className="size-3.5 shrink-0" />}
          <span className="max-w-[200px] truncate">{project.name}</span>
        </Link>
      )}
      {main && (
        <>
          <ChevronRight className="size-3 shrink-0 text-faint" />
          <span className="inline-flex min-w-0 items-center gap-1 text-fg" title={main.repo.kind === "folder" ? "Folder" : "Repository instance"}>
            {main.repo.kind === "folder" ? <Folder className="size-3.5 shrink-0 text-faint" /> : <FolderGit2 className="size-3.5 shrink-0 text-faint" />}
            <span className="max-w-[180px] truncate">{main.repo.name}</span>
          </span>
          {branch && <span className="max-w-[160px] truncate rounded bg-raised px-1.5 font-mono text-[11px] text-muted">{branch}</span>}
          <span className="inline-flex min-w-0 items-center gap-1 text-muted" title={`${main.repo.path} on ${hostLabel(main.host)}`}>
            <HostIcon className="size-3.5 shrink-0 text-faint" />
            {hostLabel(main.host)}
            <span className="hidden max-w-[320px] truncate font-mono text-[11px] text-faint sm:inline">{main.repo.path}</span>
          </span>
        </>
      )}
      {others.length > 0 && (
        <span className="inline-flex min-w-0 items-center gap-1 text-faint" title="Other locations this session works in (click to change)">
          <Plus className="size-3 shrink-0" />
          <LocationChips locations={others} onEdit={onEditLocations} />
        </span>
      )}
      {links.length > 0 && (
        <span className="inline-flex min-w-0 items-center gap-1.5 md:ml-auto">
          <span className="text-[11px] text-faint">Work item{links.length === 1 ? "" : "s"}</span>
          <LinkChips links={links} snapshot={snapshot} show="items" />
        </span>
      )}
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

type Suggestion = { key: string; label: string; description?: string; badge?: string; pick: () => void };

function Composer({
  sessionId,
  repoId,
  locations,
  status,
  canResume,
  acceptsImages,
  commands,
  agent,
  localCommands,
  onLocalCommand,
  controls,
  usage,
  queue,
  queuePaused,
  isClaude,
}: {
  sessionId: string;
  repoId: string;
  /** All of the session's locations; mentions in the others are written `@label:path`. */
  locations: SessionLocationView[];
  status: string;
  canResume: boolean;
  acceptsImages: boolean;
  commands: { name: string; description: string }[];
  agent: string;
  /** projAI's own slash commands (handled here, never sent to the agent). */
  localCommands: { name: string; description: string }[];
  onLocalCommand: (name: string) => void;
  controls: SessionControls | null;
  usage: SessionUsage | null;
  queue: QueuedMessage[];
  queuePaused: boolean;
  isClaude: boolean;
}) {
  // The draft lives in a small store so "rewind" can put the rewound message back here for editing.
  const text = useDrafts((d) => d[sessionId] ?? "");
  const setText = (t: string) => useDrafts.setState((d) => ({ ...d, [sessionId]: t }));
  const images = useDraftImages((d) => d[sessionId] ?? NO_IMAGES);
  const setImages = (f: (a: Attachment[]) => Attachment[]) => useDraftImages.setState((d) => ({ ...d, [sessionId]: f(d[sessionId] ?? []) }));
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [cursor, setCursor] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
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

  const addImages = async (files: File[]) => {
    const imgs = files.filter(isImageFile);
    if (!imgs.length) return toast("Only PNG, JPEG, GIF and WebP images can be attached", "error");
    if (!acceptsImages) return toast(`${agent} doesn't accept images`, "error");
    setUploading((n) => n + imgs.length);
    await Promise.all(
      imgs.map(async (f) => {
        const a = await attempt(() => uploadImage(f));
        if (a) setImages((list) => [...list, a]);
        setUploading((n) => n - 1);
      }),
    );
  };

  const runLocal = (name: string) => {
    setText("");
    onLocalCommand(name);
  };

  const send = async () => {
    const t = text.trim();
    const local = localCommands.find((c) => t === `/${c.name}`);
    if (local) return runLocal(local.name);
    // While the agent works, sending queues the message (it goes out when the turn ends).
    if (!t || blocked || sending || uploading) return;
    setSending(true);
    const ok = await attempt(() => call("sessions.prompt", { sessionId, text: t, ...(images.length ? { attachments: images } : {}) }));
    if (ok) {
      setText("");
      setImages(() => []);
    }
    setSending(false);
  };

  // @-mentions: complete file paths from the repo as you type.
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const typed = activeMention(text, cursor);
  const mention = typed && typed.start !== dismissedAt ? typed : null;
  const mentionQuery = mention?.query ?? null;
  const [found, setFound] = useState<{ query: string; files: string[] } | null>(null);
  // The session's other locations: "@api:" searches there; without a label, every location is searched.
  const others = locations.filter((l) => !l.main).map((l) => ({ repoId: l.repo.id, label: l.label }));
  const othersKey = others.map((o) => `${o.repoId}=${o.label}`).join(",");
  useEffect(() => {
    if (mentionQuery === null) return;
    let alive = true;
    const t = setTimeout(() => {
      const prefixed = /^([^:\s/\\]+):(.*)$/.exec(mentionQuery);
      const target = prefixed ? others.find((o) => o.label.toLowerCase() === prefixed[1]!.toLowerCase()) : undefined;
      const searches = target
        ? [{ repoId: target.repoId, query: prefixed![2]!, prefix: `${target.label}:` }]
        : [{ repoId, query: mentionQuery, prefix: "" }, ...others.map((o) => ({ repoId: o.repoId, query: mentionQuery, prefix: `${o.label}:` }))];
      void Promise.all(
        searches.map((q) =>
          call("repos.searchFiles", { repoId: q.repoId, query: q.query, limit: 8 })
            .then((r) => r.files.map((f) => q.prefix + f))
            .catch(() => [] as string[]),
        ),
      ).then(([main = [], ...rest]) => {
        if (!alive) return;
        // Labels you might be starting to type, then the main location first, the others after.
        const labels = target ? [] : others.filter((o) => o.label.toLowerCase().startsWith(mentionQuery.toLowerCase())).map((o) => `${o.label}:`);
        const extra = rest.flat();
        const files = [...labels, ...main.slice(0, extra.length ? 5 : 8), ...extra, ...main.slice(5)].slice(0, 8);
        setFound({ query: mentionQuery, files });
      });
    }, 80);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [repoId, mentionQuery, othersKey]);
  const insertMention = (path: string) => {
    if (!mention) return;
    // Folders (and "label:") stay open so you can keep going into them.
    const insert = path.endsWith("/") || path.endsWith(":") ? `@${path}` : `${mentionText(path)} `;
    const next = text.slice(0, mention.start) + insert + text.slice(cursor);
    const at = mention.start + insert.length;
    setText(next);
    setCursor(at);
    setHighlight(0);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(at, at);
    });
  };

  // Like Claude Code: Enter or Tab completes the highlighted command instead of sending the partial text.
  const pickCommand = (c: { name: string; local: boolean }) => {
    setHighlight(0);
    if (c.local) return runLocal(c.name);
    setText(`/${c.name} `);
    box.current?.focus();
  };
  const suggestions: Suggestion[] =
    mention && found
      ? found.files.map((f) => ({ key: f, label: `@${f}`, pick: () => insertMention(f) }))
      : text.startsWith("/") && !text.includes(" ")
        ? [...localCommands.map((c) => ({ ...c, local: true })), ...commands.map((c) => ({ ...c, local: false }))]
            .filter((c) => c.name.startsWith(text.slice(1)))
            .slice(0, 6)
            .map((c) => ({ key: c.name, label: `/${c.name}`, description: c.description, badge: c.local ? "projAI" : undefined, pick: () => pickCommand(c) }))
        : [];
  const active = suggestions.length ? Math.min(highlight, suggestions.length - 1) : 0;
  const exactCommand = !mention && commands.some((c) => text === `/${c.name}`);

  const placeholder =
    status === "stopped"
      ? canResume
        ? `Send a message to resume ${agent}`
        : "This session has ended and cannot be resumed"
      : status === "error"
        ? "The agent could not start"
        : working
          ? `Queue a message; it goes to ${agent} when this turn ends`
          : `Message ${agent} — @ for files${commands.length ? ", / for commands" : ""}`;

  return (
    <div className="shrink-0 px-5 pb-4">
      <div className="relative mx-auto max-w-[820px]">
        {suggestions.length > 0 && (
          <div className="absolute bottom-full left-0 z-10 mb-1 w-full overflow-hidden rounded-lg border border-line bg-panel shadow-xl">
            {suggestions.map((c, i) => (
              <button
                key={c.key}
                type="button"
                onMouseEnter={() => setHighlight(i)}
                onMouseDown={(e) => e.preventDefault()} // keep the cursor in the message box
                onClick={c.pick}
                className={cx("flex w-full items-baseline gap-2 px-3 py-1.5 text-left", i === active ? "bg-raised" : "")}
              >
                <span className="truncate font-mono text-[12px]">{c.label}</span>
                {c.badge && <span className="rounded bg-accent/15 px-1 text-[10px] text-accent">{c.badge}</span>}
                {c.description && <span className="truncate text-[11.5px] text-faint">{c.description}</span>}
              </button>
            ))}
          </div>
        )}
        {queue.length > 0 && <QueueList sessionId={sessionId} queue={queue} paused={queuePaused} busy={working || status === "starting"} agent={agent} />}
        <ControlsBar
          sessionId={sessionId}
          controls={controls}
          usage={usage}
          disabled={status === "starting" || status === "error"}
          mcp={isClaude ? { running: status !== "stopped" && status !== "error" && status !== "starting" } : null}
        />
        <div
          onDragOver={(e) => {
            if (blocked || !e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            setDragging(false);
            if (blocked || !e.dataTransfer.files.length) return;
            e.preventDefault();
            void addImages([...e.dataTransfer.files]);
          }}
          className={cx(
            "rounded-xl border bg-panel p-2 focus-within:border-faint",
            dragging ? "border-accent" : "border-line",
            blocked && "opacity-60",
          )}
        >
          {(images.length > 0 || uploading > 0) && (
            <div className="mb-2 flex flex-wrap gap-2 px-1">
              {images.map((a) => (
                <div key={a.id} className="group relative">
                  <img src={attachmentUrl(a.id)} alt={a.name} title={a.name} className="size-14 rounded-md border border-line object-cover" />
                  <button
                    type="button"
                    title="Remove"
                    onClick={() => setImages((list) => list.filter((x) => x.id !== a.id))}
                    className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border border-line bg-panel text-muted hover:text-fg"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              ))}
              {Array.from({ length: uploading }, (_, i) => (
                <div key={`up-${i}`} className="flex size-14 items-center justify-center rounded-md border border-dashed border-line text-faint">
                  <Loader2 className="size-4 animate-spin" />
                </div>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
            {acceptsImages && (
              <>
                <button
                  type="button"
                  title="Attach images (or paste / drop them)"
                  disabled={blocked}
                  onClick={() => filePicker.current?.click()}
                  className="flex size-7 shrink-0 items-center justify-center rounded-lg text-faint hover:bg-raised hover:text-fg disabled:opacity-40"
                >
                  <Paperclip className="size-4" />
                </button>
                <input
                  ref={filePicker}
                  type="file"
                  accept={IMAGE_TYPES.join(",")}
                  multiple
                  hidden
                  onChange={(e) => {
                    const files = [...(e.target.files ?? [])];
                    e.target.value = "";
                    if (files.length) void addImages(files);
                  }}
                />
              </>
            )}
            <textarea
              ref={box}
              rows={1}
              value={text}
              disabled={blocked}
              placeholder={placeholder}
              onChange={(e) => {
                setText(e.target.value);
                setCursor(e.target.selectionStart);
                setHighlight(0);
              }}
              onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
              onPaste={(e) => {
                const files = [...e.clipboardData.files].filter(isImageFile);
                if (!files.length) return;
                e.preventDefault();
                void addImages(files);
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
                if (suggestions.length > 0) {
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    setHighlight((active + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
                    return;
                  }
                  if (e.key === "Escape" && mention) {
                    e.preventDefault();
                    setDismissedAt(mention.start);
                    return;
                  }
                  if ((e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !exactCommand)) && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    suggestions[active]!.pick();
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
                disabled={!text.trim() || blocked || sending || uploading > 0}
                onClick={() => void send()}
                className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-fg text-bg hover:bg-fg/85 disabled:opacity-30"
              >
                {working ? <ListPlus className="size-4" /> : <ArrowUp className="size-4" />}
              </button>
            )}
          </div>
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
          {q.attachments?.length ? (
            <span className="inline-flex items-center gap-0.5 text-[11px] text-faint" title={q.attachments.map((a) => a.name).join(", ")}>
              <ImageIcon className="size-3" />
              {q.attachments.length}
            </span>
          ) : null}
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
