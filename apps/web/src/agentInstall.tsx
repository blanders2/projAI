import { AGENTS, type AgentAvailability, type AgentKind } from "@projai/contracts";
import { Download, Loader2 } from "lucide-react";
import { useState } from "react";
import { call } from "./hub.ts";
import { cx, toast } from "./ui.tsx";

/**
 * Installs an agent CLI on a computer with its vendor's installer (Claude Code, Grok Build) or npm (Gemini CLI,
 * OpenCode), on Linux, macOS or Windows, without admin rights. Signing in is still done once on that computer.
 */
export function InstallAgentButton({
  hostId,
  hostName,
  kind,
  onInstalled,
  className,
}: {
  hostId: string;
  hostName: string;
  kind: AgentKind;
  onInstalled: (agents: AgentAvailability[]) => void;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ command: string; output: string } | null>(null);
  const label = AGENTS[kind].label;
  const install = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const r = await call("agents.install", { hostId, agent: kind });
      onInstalled(r.agents);
      const found = r.agents.find((a) => a.kind === kind)?.available ?? false;
      if (r.ok && found) toast(`Installed ${label} on ${hostName}. ${AGENTS[kind].signIn}.`);
      else if (r.ok) setFailure({ command: r.command, output: `${r.output}\n\nThe installer finished, but projAI can't find it on ${hostName} yet. Reconnect the computer (Settings → Computers) and look again.` });
      else setFailure({ command: r.command, output: r.output });
    } catch (e) {
      setFailure({ command: "", output: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  };
  return (
    <span className={cx("flex min-w-0 flex-col items-start gap-1", className)}>
      <button
        type="button"
        disabled={busy}
        onClick={(e) => {
          e.stopPropagation();
          void install();
        }}
        title={busy ? "This can take a minute or two" : `Install ${label} on ${hostName}`}
        className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-[11.5px] text-muted hover:border-faint hover:text-fg disabled:opacity-60"
      >
        {busy ? <Loader2 className="size-3 animate-spin" /> : <Download className="size-3" />}
        {busy ? "Installing…" : "Install"}
      </button>
      {failure && (
        <details className="w-full text-[11px]" open>
          <summary className="cursor-default text-bad">Didn't install{failure.command ? `: ${failure.command}` : ""}</summary>
          <pre className="mt-1 max-h-32 overflow-auto rounded bg-bg p-1.5 font-mono text-[10.5px] whitespace-pre-wrap text-muted">{failure.output}</pre>
        </details>
      )}
    </span>
  );
}
