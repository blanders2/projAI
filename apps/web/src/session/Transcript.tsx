import { Menu } from "@base-ui/react/menu";
import {
  collapseContext,
  lineDiff,
  type Attachment,
  type QuestionAnswers,
  type SubagentStep,
  type TaskInfo,
  type ToolContent,
  type TranscriptItem,
} from "@projai/contracts";
import {
  Brain,
  Check,
  ChevronRight,
  Circle,
  CircleDot,
  FilePen,
  FileSearch,
  FileText,
  FolderInput,
  Globe,
  Loader2,
  MessageCircleQuestion,
  RotateCcw,
  ShieldAlert,
  SquareTerminal,
  Trash2,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { attachmentUrl, call } from "../hub.ts";
import { attempt, Button, cx } from "../ui.tsx";
import { fmtMoney } from "./ControlsBar.tsx";

const TOOL_ICON: Record<string, LucideIcon> = {
  read: FileText,
  edit: FilePen,
  delete: Trash2,
  move: FolderInput,
  search: FileSearch,
  execute: SquareTerminal,
  think: Brain,
  fetch: Globe,
};

export interface RewindProps {
  /** Rewind is offered (Claude sessions that aren't busy). */
  enabled: boolean;
  /** Called after a conversation rewind with the message (text and images), to put it back in the composer. */
  onRewound: (r: Rewound) => void;
}

/** What a rewind gives back: the rewound message, or `text: null` for a code-only rewind. */
export type Rewound = { text: string | null; attachments: Attachment[] };

export function TranscriptView({ items, sessionId, rewind }: { items: TranscriptItem[]; sessionId: string; rewind: RewindProps }) {
  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-3 px-5 py-5">
      {items.map((item) => (
        <Item key={item.key} item={item} sessionId={sessionId} rewind={rewind} />
      ))}
    </div>
  );
}

function Item({ item, sessionId, rewind }: { item: TranscriptItem; sessionId: string; rewind: RewindProps }) {
  switch (item.type) {
    case "user":
      return (
        <div className="group flex items-start justify-end gap-1">
          {/* A steered message joined a running turn: files can only go back to that turn's start, so no rewind here. */}
          {rewind.enabled && item.messageId && !item.steered && <RewindMenu sessionId={sessionId} seq={item.seq} onRewound={rewind.onRewound} />}
          <div className="flex max-w-[85%] flex-col items-end gap-1.5">
            {item.attachments.length > 0 && <Thumbnails images={item.attachments} />}
            <div className="rounded-xl rounded-br-sm bg-raised px-3.5 py-2 whitespace-pre-wrap">
              <WithMentions text={item.text} />
            </div>
            {item.steered && <div className="text-[10.5px] text-faint">Sent while it worked</div>}
          </div>
        </div>
      );
    case "question":
      return <Question item={item} sessionId={sessionId} />;
    case "command_output":
      return (
        <pre className="max-h-96 overflow-auto rounded-lg border border-line bg-panel px-3 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-muted">
          {item.text}
        </pre>
      );
    case "agent":
      return <RichText text={item.text} />;
    case "thought":
      return <Thought text={item.text} />;
    case "tool":
      return <ToolCall item={item} />;
    case "task":
      return <TaskCard task={item.task} />;
    case "plan":
      return (
        <div className="rounded-lg border border-line bg-panel px-3 py-2">
          <div className="mb-1 text-[11px] font-semibold tracking-wide text-faint uppercase">Plan</div>
          {item.entries.map((e, i) => (
            <div key={i} className={cx("flex items-start gap-2 py-0.5 text-[12.5px]", e.status === "completed" && "text-muted line-through")}>
              {e.status === "completed" ? (
                <Check className="mt-0.5 size-3.5 shrink-0 text-ok" />
              ) : e.status === "in_progress" ? (
                <CircleDot className="mt-0.5 size-3.5 shrink-0 text-accent" />
              ) : (
                <Circle className="mt-0.5 size-3.5 shrink-0 text-faint" />
              )}
              {e.content}
            </div>
          ))}
        </div>
      );
    case "permission":
      return <Permission item={item} sessionId={sessionId} />;
    case "turn_end": {
      const st = item.stats;
      const parts = st
        ? [
            st.durationMs !== null ? `${(st.durationMs / 1000).toFixed(1)}s` : null,
            st.inputTokens !== null && st.outputTokens !== null ? `${st.inputTokens.toLocaleString()} in · ${st.outputTokens.toLocaleString()} out` : null,
            st.cost ? `≈${fmtMoney(st.cost)}` : null,
          ].filter(Boolean)
        : [];
      return (
        <>
          {item.stopReason !== "end_turn" && <p className="text-center text-[11.5px] text-faint">Turn ended: {item.stopReason.replace(/_/g, " ")}</p>}
          {parts.length > 0 && (
            <p className="-mt-1.5 text-right text-[10.5px] text-faint" title="This turn's time, tokens and cost at API prices">
              {parts.join(" · ")}
            </p>
          )}
        </>
      );
    }
    case "error":
      return <p className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12.5px] break-words text-bad">{item.message}</p>;
    case "notice":
      return <p className="text-center text-[11.5px] text-faint">{item.message}</p>;
  }
}

function Thought({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const first = text.trim().split(/\n/)[0] ?? "";
  return (
    <button type="button" onClick={() => setOpen(!open)} className="group flex w-full items-start gap-1.5 text-left text-[12.5px] text-muted">
      <Brain className="mt-0.5 size-3.5 shrink-0 text-faint" />
      <span className={cx("min-w-0 flex-1 italic", open ? "whitespace-pre-wrap" : "truncate")}>{open ? text : first}</span>
      <ChevronRight className={cx("mt-0.5 size-3.5 shrink-0 text-faint transition-transform", open && "rotate-90")} />
    </button>
  );
}

function ToolCall({ item }: { item: Extract<TranscriptItem, { type: "tool" }> }) {
  const hasDetail = item.content.length > 0 || item.locations.length > 0 || item.steps.length > 0;
  // Diffs show by default, including ones that arrive after the card first rendered.
  const [openState, setOpen] = useState<boolean | null>(null);
  const open = openState ?? item.content.some((c) => c.type === "diff");
  const Icon = TOOL_ICON[item.kind] ?? Wrench;
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-panel">
      <button
        type="button"
        disabled={!hasDetail}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12.5px] disabled:cursor-default"
      >
        <Icon className="size-3.5 shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{item.title || item.kind}</span>
        {item.task?.background && (
          <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 text-[10.5px] text-muted" title="Running in the background while Claude carries on">
            Background
          </span>
        )}
        {/* A backgrounded call returns at once; its task says when the work is really done. */}
        <ToolStatus status={item.task && item.task.status !== "running" ? taskToolStatus(item.task.status) : item.task?.status === "running" ? "in_progress" : item.status} />
        {hasDetail && <ChevronRight className={cx("size-3.5 shrink-0 text-faint transition-transform", open && "rotate-90")} />}
      </button>
      {item.task && <TaskLine task={item.task} steps={item.steps} />}
      {open && hasDetail && (
        <div className="flex flex-col gap-2 border-t border-line px-3 py-2">
          {item.steps.length > 0 && <SubagentSteps steps={item.steps} />}
          {item.locations.length > 0 && <div className="font-mono text-[11px] text-faint">{item.locations.join("  ")}</div>}
          {item.content.map((c, i) => (
            <ToolContentView key={i} c={c} />
          ))}
        </div>
      )}
    </div>
  );
}

const taskToolStatus = (s: string) => (s === "completed" ? "completed" : s === "failed" || s === "stopped" ? "failed" : "in_progress");

function taskStats(t: TaskInfo): string {
  const parts: string[] = [];
  if (t.toolUses) parts.push(`${t.toolUses} tool${t.toolUses === 1 ? "" : "s"}`);
  if (t.tokens) parts.push(`${t.tokens >= 1000 ? `${(t.tokens / 1000).toFixed(1)}k` : t.tokens} tokens`);
  if (t.durationMs) parts.push(t.durationMs >= 60_000 ? `${Math.round(t.durationMs / 60_000)}m` : `${(t.durationMs / 1000).toFixed(1)}s`);
  return parts.join(" · ");
}

/** What a subagent or background task is doing (or ended with), under its tool card's title. */
function TaskLine({ task, steps }: { task: TaskInfo; steps: SubagentStep[] }) {
  const lastTool = [...steps].reverse().find((s) => s.type === "tool");
  const doing = task.summary ?? (task.status === "running" ? (lastTool?.type === "tool" ? lastTool.title : task.lastTool) : null);
  const stats = taskStats(task);
  if (!doing && !stats && task.status === "running") return null;
  return (
    <div className="flex items-center gap-2 border-t border-line px-3 py-1 text-[11.5px] text-faint">
      <span className={cx("min-w-0 flex-1 truncate", task.status === "failed" && "text-bad")}>
        {task.status === "stopped" ? "Stopped" : task.status === "failed" && !doing ? "Failed" : doing}
      </span>
      {stats && <span className="shrink-0">{stats}</span>}
    </div>
  );
}

function SubagentSteps({ steps }: { steps: SubagentStep[] }) {
  return (
    <div className="flex flex-col gap-1 border-l-2 border-line pl-2.5">
      {steps.map((s, i) =>
        s.type === "text" ? (
          <p key={i} className="text-[12px] whitespace-pre-wrap text-muted">
            {s.text.trim()}
          </p>
        ) : (
          <div key={i} className="flex items-center gap-1.5 text-[11.5px]">
            {(() => {
              const Icon = TOOL_ICON[s.kind] ?? Wrench;
              return <Icon className="size-3 shrink-0 text-faint" />;
            })()}
            <span className="min-w-0 flex-1 truncate font-mono text-muted">{s.title}</span>
            <ToolStatus status={s.status} />
          </div>
        ),
      )}
    </div>
  );
}

/** A task with no tool card in view, e.g. a background command that outlived its turn. */
function TaskCard({ task }: { task: TaskInfo }) {
  const Icon = task.taskType === "local_bash" ? SquareTerminal : Brain;
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-panel">
      <div className="flex items-center gap-2 px-3 py-2 text-[12.5px]">
        <Icon className="size-3.5 shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{task.description || "Task"}</span>
        {task.background && <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 text-[10.5px] text-muted">Background</span>}
        <ToolStatus status={taskToolStatus(task.status)} />
      </div>
      <TaskLine task={task} steps={[]} />
    </div>
  );
}

function ToolStatus({ status }: { status: string }) {
  if (status === "completed") return <Check className="size-3.5 shrink-0 text-ok" aria-label="completed" />;
  if (status === "failed") return <X className="size-3.5 shrink-0 text-bad" aria-label="failed" />;
  return <Loader2 className="size-3.5 shrink-0 animate-spin text-faint" aria-label={status} />;
}

function ToolContentView({ c }: { c: ToolContent }) {
  if (c.type === "text") return <pre className="max-h-64 overflow-auto font-mono text-[11.5px] whitespace-pre-wrap text-muted">{c.text}</pre>;
  if (c.type === "terminal") return <p className="text-[11.5px] text-faint">Terminal output ({c.terminalId})</p>;
  const lines = collapseContext(lineDiff(c.oldText, c.newText));
  return (
    <div className="overflow-hidden rounded-md border border-line">
      <div className="border-b border-line bg-raised px-2 py-1 font-mono text-[11px] text-muted">{c.path}</div>
      <pre className="max-h-80 overflow-auto bg-bg py-1 font-mono text-[11.5px] leading-[1.5]">
        {lines.map((l, i) =>
          l === null ? (
            <div key={i} className="px-2 text-faint">
              ⋯
            </div>
          ) : (
            <div
              key={i}
              className={cx("px-2 whitespace-pre-wrap", l.op === "+" && "bg-ok/10 text-ok", l.op === "-" && "bg-bad/10 text-bad")}
            >
              {l.op === " " ? " " : l.op} {l.text}
            </div>
          ),
        )}
      </pre>
    </div>
  );
}

function Permission({ item, sessionId }: { item: Extract<TranscriptItem, { type: "permission" }>; sessionId: string }) {
  const [busy, setBusy] = useState(false);
  const pending = item.chosen === undefined;
  const chosen = item.options.find((o) => o.optionId === item.chosen);
  const answer = async (optionId: string | null) => {
    setBusy(true);
    await attempt(() => call("sessions.respondPermission", { sessionId, requestId: item.requestId, optionId }));
    setBusy(false);
  };
  return (
    <div className={cx("rounded-lg border px-3 py-2.5", pending ? "border-warn/50 bg-warn/5" : "border-line bg-panel")}>
      <div className="flex items-center gap-2 text-[12.5px]">
        <ShieldAlert className={cx("size-4 shrink-0", pending ? "text-warn" : "text-faint")} />
        <span className="min-w-0 flex-1 font-medium">{item.title}</span>
        {!pending && (
          <span className={cx("text-[11.5px]", chosen?.kind.startsWith("allow") ? "text-ok" : "text-muted")}>
            {chosen ? chosen.name : "Cancelled"}
          </span>
        )}
      </div>
      {item.plan && (
        <div className="mt-2 max-h-96 overflow-y-auto rounded-md border border-line bg-bg px-3 py-2 text-[12.5px]">
          <RichText text={item.plan} />
        </div>
      )}
      {pending && (
        <div className="mt-2 flex flex-wrap gap-2">
          {item.options.map((o) => (
            <Button
              key={o.optionId}
              disabled={busy}
              variant={o.kind === "allow_once" ? "primary" : o.kind.startsWith("reject") ? "ghost" : "default"}
              onClick={() => void answer(o.optionId)}
            >
              {o.name}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Plain text with fenced code blocks and `inline code`. Full markdown comes later. */
export function RichText({ text }: { text: string }) {
  const parts = text.split(/(```[^\n]*\n[\s\S]*?(?:```|$))/g);
  return (
    <div className="leading-relaxed">
      {parts.map((p, i) => {
        const fence = /^```([^\n]*)\n([\s\S]*?)(?:```)?$/.exec(p);
        if (fence) {
          return (
            <pre key={i} className="my-2 overflow-x-auto rounded-md border border-line bg-panel px-3 py-2 font-mono text-[12px]">
              {fence[2]}
            </pre>
          );
        }
        return (
          <span key={i} className="whitespace-pre-wrap">
            {inlineCode(p)}
          </span>
        );
      })}
    </div>
  );
}

function inlineCode(text: string): ReactNode {
  return text.split(/(`[^`\n]+`)/g).map((t, i) =>
    t.startsWith("`") && t.endsWith("`") && t.length > 2 ? (
      <code key={i} className="rounded bg-raised px-1 py-px font-mono text-[0.9em]">
        {t.slice(1, -1)}
      </code>
    ) : (
      <Fragment key={i}>{t}</Fragment>
    ),
  );
}

export type RewindChoice = { label: string; detail: string; conversation: boolean; code: boolean };

export const REWIND_CHOICES: RewindChoice[] = [
  { label: "Rewind conversation and code", detail: "Back to just before this message, files included", conversation: true, code: true },
  { label: "Rewind conversation only", detail: "Files on disk stay as they are", conversation: true, code: false },
  { label: "Restore code only", detail: "Undo Claude's file edits since this message; keep the chat", conversation: false, code: true },
];

/** Shared by the ↺ button and the /rewind picker. Returns true when the rewind happened. */
export async function runRewind(sessionId: string, seq: number, c: RewindChoice, onRewound: (r: Rewound) => void): Promise<boolean> {
  if (c.code && !confirm("Restore files Claude edited since this message? Changes made after it by Claude's edit tools are undone.")) return false;
  const r = await attempt(
    () => call("sessions.rewind", { sessionId, seq, conversation: c.conversation, code: c.code }),
    (r) => (c.code ? `Rewound: ${r.filesChanged.length} file${r.filesChanged.length === 1 ? "" : "s"} restored` : "Rewound the conversation"),
  );
  if (r) onRewound(r);
  return r !== undefined;
}

/** Like Esc Esc in Claude Code: go back to just before one of your messages. */
function RewindMenu({ sessionId, seq, onRewound }: { sessionId: string; seq: number; onRewound: (r: Rewound) => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (c: RewindChoice) => {
    setBusy(true);
    await runRewind(sessionId, seq, c, onRewound);
    setBusy(false);
  };
  return (
    <Menu.Root>
      <Menu.Trigger
        disabled={busy}
        aria-label="Rewind to before this message"
        title="Rewind to before this message"
        className="mt-1.5 inline-flex size-6 shrink-0 items-center justify-center rounded text-faint opacity-50 transition-opacity group-hover:opacity-100 hover:bg-raised hover:text-fg data-[popup-open]:opacity-100"
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={4} className="no-drag z-50">
          <Menu.Popup className="no-drag w-[270px] rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
            {REWIND_CHOICES.map((c) => (
              <Menu.Item
                key={c.label}
                onClick={() => void run(c)}
                className="flex cursor-default flex-col rounded-md px-2.5 py-1.5 outline-none data-[highlighted]:bg-raised"
              >
                <span className="text-[12.5px]">{c.label}</span>
                <span className="text-[11px] text-faint">{c.detail}</span>
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** Claude asking you something (its AskUserQuestion tool): pick options, or type your own answer. */
function Question({ item, sessionId }: { item: Extract<TranscriptItem, { type: "question" }>; sessionId: string }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const pending = item.answers === undefined;

  const answerFor = (q: (typeof item.questions)[number]) => {
    const parts = [...(picked[q.question] ?? [])];
    const typed = other[q.question]?.trim();
    if (typed) parts.push(typed);
    return parts.join(", ");
  };
  const complete = item.questions.every((q) => answerFor(q) !== "");
  const send = async (answers: QuestionAnswers | null) => {
    setBusy(true);
    await attempt(() => call("sessions.answerQuestion", { sessionId, requestId: item.requestId, answers }));
    setBusy(false);
  };

  return (
    <div className={cx("rounded-lg border px-3 py-2.5", pending ? "border-accent/50 bg-accent/5" : "border-line bg-panel")}>
      {item.questions.map((q) => (
        <div key={q.question} className="mb-3 last:mb-0">
          <div className="flex items-start gap-2">
            <MessageCircleQuestion className={cx("mt-0.5 size-4 shrink-0", pending ? "text-accent" : "text-faint")} />
            <div className="min-w-0">
              {q.header && <span className="mr-2 rounded bg-raised px-1.5 py-px text-[10.5px] text-muted">{q.header}</span>}
              <span className="font-medium">{q.question}</span>
            </div>
          </div>
          {pending ? (
            <div className="mt-2 flex flex-col gap-1.5 pl-6">
              {q.options.map((o) => {
                const on = picked[q.question]?.includes(o.label) ?? false;
                return (
                  <button
                    key={o.label}
                    type="button"
                    onClick={() =>
                      setPicked((p) => {
                        const cur = p[q.question] ?? [];
                        const next = q.multiSelect ? (on ? cur.filter((l) => l !== o.label) : [...cur, o.label]) : on ? [] : [o.label];
                        return { ...p, [q.question]: next };
                      })
                    }
                    className={cx(
                      "flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-left",
                      on ? "border-accent bg-accent/10" : "border-line hover:border-faint",
                    )}
                  >
                    <span className={cx("mt-1 size-3 shrink-0 border-2", q.multiSelect ? "rounded-sm" : "rounded-full", on ? "border-accent bg-accent" : "border-faint")} />
                    <span>
                      <span className="block text-[12.5px]">{o.label}</span>
                      {o.description && <span className="block text-[11.5px] text-faint">{o.description}</span>}
                    </span>
                  </button>
                );
              })}
              <input
                value={other[q.question] ?? ""}
                onChange={(e) => setOther((p) => ({ ...p, [q.question]: e.target.value }))}
                placeholder="Other (type your own answer)"
                className="h-8 rounded-md border border-line bg-bg px-2.5 text-[12.5px] text-fg outline-none placeholder:text-faint focus:border-accent"
              />
            </div>
          ) : (
            <p className="mt-1 pl-6 text-[12.5px] text-muted">{item.answers ? (item.answers[q.question] ?? "—") : "Dismissed"}</p>
          )}
        </div>
      ))}
      {pending && (
        <div className="mt-3 flex gap-2 pl-6">
          <Button variant="primary" disabled={busy || !complete} onClick={() => void send(Object.fromEntries(item.questions.map((q) => [q.question, answerFor(q)])))}>
            Answer
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => void send(null)}>
            Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}

/** @-mentioned files stand out in your messages. */
function WithMentions({ text }: { text: string }) {
  const parts = text.split(/((?:^|(?<=\s))@(?:"[^"\n]+"|[^\s@"]+))/g);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} className="font-mono text-[12px] text-accent">
            {p}
          </span>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  );
}

/** Images sent with a message; click one to see it full size. */
function Thumbnails({ images }: { images: Attachment[] }) {
  const [open, setOpen] = useState<Attachment | null>(null);
  return (
    <>
      <div className="flex flex-wrap justify-end gap-1.5">
        {images.map((a) => (
          <button key={a.id} type="button" onClick={() => setOpen(a)} title={a.name} className="overflow-hidden rounded-lg border border-line">
            <img src={attachmentUrl(a.id)} alt={a.name} loading="lazy" className="max-h-40 max-w-[240px] object-cover" />
          </button>
        ))}
      </div>
      {open && (
        <div role="dialog" aria-label={open.name} onClick={() => setOpen(null)} className="no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <img src={attachmentUrl(open.id)} alt={open.name} className="max-h-full max-w-full rounded-lg object-contain" />
        </div>
      )}
    </>
  );
}
