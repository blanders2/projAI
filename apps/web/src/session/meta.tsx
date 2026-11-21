import { AGENTS, type AgentKind, type SessionStatus } from "@projai/contracts";
import { Loader2 } from "lucide-react";
import { cx } from "../ui.tsx";

/** One-letter monogram per agent; plain text so no third-party logos are needed. */
const MONO: Record<AgentKind, { letter: string; className: string }> = {
  claude: { letter: "C", className: "bg-[oklch(0.68_0.13_45)]/20 text-[oklch(0.78_0.13_45)]" },
  gemini: { letter: "G", className: "bg-[oklch(0.65_0.15_250)]/20 text-[oklch(0.78_0.12_250)]" },
  opencode: { letter: "O", className: "bg-fg/10 text-fg" },
  grok: { letter: "X", className: "bg-fg/10 text-muted" },
};

export function AgentBadge({ agent, className }: { agent: AgentKind; className?: string }) {
  const m = MONO[agent];
  return (
    <span
      title={AGENTS[agent].label}
      className={cx("inline-flex size-4 shrink-0 items-center justify-center rounded text-[9.5px] font-bold", m.className, className)}
    >
      {m.letter}
    </span>
  );
}

export const agentLabel = (agent: AgentKind) => AGENTS[agent].label;

const STATUS_LABEL: Record<SessionStatus, string> = {
  starting: "Starting",
  idle: "Ready",
  running: "Working",
  "awaiting-approval": "Needs approval",
  stopped: "Stopped",
  error: "Failed",
};

/** Small indicator for lists: spinner while working, dot otherwise. */
export function SessionStatusIcon({ status }: { status: SessionStatus }) {
  if (status === "running" || status === "starting") {
    return <Loader2 aria-label={STATUS_LABEL[status]} className="size-3 shrink-0 animate-spin text-accent" />;
  }
  return (
    <span
      title={STATUS_LABEL[status]}
      className={cx(
        "inline-block size-1.5 shrink-0 rounded-full",
        status === "awaiting-approval" && "animate-pulse bg-warn",
        status === "idle" && "bg-ok",
        status === "stopped" && "bg-faint",
        status === "error" && "bg-bad",
      )}
    />
  );
}

export function SessionStatusPill({ status }: { status: SessionStatus }) {
  return (
    <span
      className={cx(
        "inline-flex h-5 items-center gap-1.5 rounded-full px-2 text-[11px] font-medium",
        status === "running" || status === "starting" ? "bg-accent/15 text-accent" : "",
        status === "awaiting-approval" && "bg-warn/15 text-warn",
        status === "idle" && "bg-ok/15 text-ok",
        status === "stopped" && "bg-raised text-muted",
        status === "error" && "bg-bad/15 text-bad",
      )}
    >
      <SessionStatusIcon status={status} />
      {STATUS_LABEL[status]}
    </span>
  );
}
