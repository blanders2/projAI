import { collapseContext, lineDiff, type ToolContent, type TranscriptItem } from "@projai/contracts";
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
  ShieldAlert,
  SquareTerminal,
  Trash2,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { call } from "../hub.ts";
import { attempt, Button, cx } from "../ui.tsx";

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

export function TranscriptView({ items, sessionId }: { items: TranscriptItem[]; sessionId: string }) {
  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-3 px-5 py-5">
      {items.map((item) => (
        <Item key={item.key} item={item} sessionId={sessionId} />
      ))}
    </div>
  );
}

function Item({ item, sessionId }: { item: TranscriptItem; sessionId: string }) {
  switch (item.type) {
    case "user":
      return (
        <div className="flex justify-end">
          <div className="max-w-[85%] rounded-xl rounded-br-sm bg-raised px-3.5 py-2 whitespace-pre-wrap">{item.text}</div>
        </div>
      );
    case "agent":
      return <RichText text={item.text} />;
    case "thought":
      return <Thought text={item.text} />;
    case "tool":
      return <ToolCall item={item} />;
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
    case "turn_end":
      return item.stopReason === "end_turn" ? null : (
        <p className="text-center text-[11.5px] text-faint">Turn ended: {item.stopReason.replace(/_/g, " ")}</p>
      );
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
  const hasDetail = item.content.length > 0 || item.locations.length > 0;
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
        <ToolStatus status={item.status} />
        {hasDetail && <ChevronRight className={cx("size-3.5 shrink-0 text-faint transition-transform", open && "rotate-90")} />}
      </button>
      {open && hasDetail && (
        <div className="flex flex-col gap-2 border-t border-line px-3 py-2">
          {item.locations.length > 0 && <div className="font-mono text-[11px] text-faint">{item.locations.join("  ")}</div>}
          {item.content.map((c, i) => (
            <ToolContentView key={i} c={c} />
          ))}
        </div>
      )}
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
