import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import type { ControlChoice, McpServer, SessionControls, SessionUsage } from "@projai/contracts";
import { Brain, Check, ChevronDown, Cpu, Loader2, Plug, RefreshCw, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { call } from "../hub.ts";
import { attempt, cx } from "../ui.tsx";

/** Modes Shift+Tab cycles through: Claude Code's three everyday ones, or all of an ACP agent's. */
export function cycleModes(controls: SessionControls): string[] {
  const ids = controls.modes.map((m) => m.id);
  const everyday = ["default", "acceptEdits", "plan"].filter((m) => ids.includes(m));
  return everyday.length === 3 ? everyday : ids;
}

export async function setMode(sessionId: string, mode: string) {
  await attempt(() => call("sessions.setMode", { sessionId, mode }));
}

/** Model and mode pickers above the message box (only what the agent offers). */
export function ControlsBar({
  sessionId,
  controls,
  usage,
  disabled,
  mcp,
}: {
  sessionId: string;
  controls: SessionControls | null;
  usage: SessionUsage | null;
  disabled: boolean;
  /** Claude sessions: the MCP status button (`running`: the agent is up, so status can be read). */
  mcp: { running: boolean } | null;
}) {
  if (!usage && !mcp && !(controls && (controls.models.length || controls.modes.length || controls.efforts?.length))) return null;
  return (
    <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
      {controls && <Pickers sessionId={sessionId} controls={controls} disabled={disabled} />}
      {mcp && <McpButton sessionId={sessionId} running={mcp.running} />}
      {usage && <UsageIndicators usage={usage} />}
    </div>
  );
}

function Pickers({ sessionId, controls, disabled }: { sessionId: string; controls: SessionControls; disabled: boolean }) {
  const model = controls.models.find((m) => m.id === controls.model);
  const mode = controls.modes.find((m) => m.id === controls.mode);
  const efforts = controls.efforts ?? [];
  const effort = efforts.find((e) => e.id === controls.effort);
  return (
    <>
      {controls.models.length > 0 && (
        <Picker
          icon={<Cpu />}
          label={model?.name ?? controls.model ?? "Model"}
          title="Model"
          choices={controls.models}
          current={controls.model}
          disabled={disabled}
          onPick={(id) => void attempt(() => call("sessions.setModel", { sessionId, model: id }))}
        />
      )}
      {controls.modes.length > 0 && (
        <Picker
          icon={<ShieldCheck />}
          label={mode?.name ?? controls.mode ?? "Mode"}
          title="Mode (Shift+Tab to cycle)"
          choices={controls.modes}
          current={controls.mode}
          disabled={disabled}
          tone={controls.mode === "plan" ? "accent" : controls.mode === "bypassPermissions" ? "bad" : controls.mode === "acceptEdits" ? "warn" : undefined}
          onPick={(id) => void setMode(sessionId, id)}
        />
      )}
      {efforts.length > 0 && (
        <Picker
          icon={<Brain />}
          label={effort?.name ?? controls.effort ?? "Effort"}
          title="Thinking effort"
          choices={efforts}
          current={controls.effort ?? null}
          disabled={disabled}
          onPick={(id) => void attempt(() => call("sessions.setEffort", { sessionId, effort: id }))}
        />
      )}
    </>
  );
}

function Picker({
  icon,
  label,
  title,
  choices,
  current,
  disabled,
  tone,
  onPick,
}: {
  icon: React.ReactNode;
  label: string;
  title: string;
  choices: ControlChoice[];
  current: string | null;
  disabled: boolean;
  tone?: "accent" | "warn" | "bad";
  onPick: (id: string) => void;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger
        disabled={disabled}
        title={title}
        className={cx(
          "inline-flex h-6 max-w-[220px] items-center gap-1 rounded-md border px-2 text-[11.5px] disabled:opacity-50 [&_svg]:size-3 [&_svg]:shrink-0",
          tone === "accent" && "border-accent/40 bg-accent/10 text-accent",
          tone === "warn" && "border-warn/40 bg-warn/10 text-warn",
          tone === "bad" && "border-bad/40 bg-bad/10 text-bad",
          !tone && "border-line text-muted hover:text-fg",
        )}
      >
        {icon}
        <span className="truncate">{label}</span>
        <ChevronDown />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="top" align="start" sideOffset={4} className="no-drag z-50">
          <Menu.Popup className="no-drag max-h-[60vh] w-[300px] overflow-y-auto rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
            {choices.map((c) => (
              <Menu.Item
                key={c.id}
                onClick={() => c.id !== current && onPick(c.id)}
                className="flex cursor-default items-start gap-2 rounded-md px-2.5 py-1.5 outline-none data-[highlighted]:bg-raised"
              >
                <Check className={cx("mt-0.5 size-3.5 shrink-0", c.id === current ? "text-accent" : "invisible")} />
                <span className="min-w-0">
                  <span className="block truncate text-[12.5px]">{c.name}</span>
                  {c.description && <span className="block text-[11px] text-faint">{c.description}</span>}
                </span>
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

const MCP_TONE: Record<string, string> = { connected: "bg-ok", failed: "bg-bad", "needs-auth": "bg-warn", pending: "bg-faint", disabled: "bg-faint" };
const MCP_LABEL: Record<string, string> = { connected: "Connected", failed: "Failed", "needs-auth": "Needs sign-in", pending: "Connecting", disabled: "Disabled" };

/** The MCP servers Claude Code loaded for this session, like /mcp: status, tools, reconnect, enable/disable. */
function McpButton({ sessionId, running }: { sessionId: string; running: boolean }) {
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => {
    setError(null);
    call("sessions.mcpStatus", { sessionId })
      .then((r) => setServers(r.servers))
      .catch((e: Error) => setError(e.message));
  };
  const act = async (server: string, action: "reconnect" | "enable" | "disable") => {
    setBusy(server);
    const r = await attempt(() => call("sessions.mcpAction", { sessionId, server, action }));
    if (r) setServers(r.servers);
    setBusy(null);
  };
  const problems = servers?.filter((s) => s.status === "failed" || s.status === "needs-auth").length ?? 0;
  return (
    <Popover.Root
      onOpenChange={(open) => {
        if (open && running) load();
      }}
    >
      <Popover.Trigger
        title="MCP servers"
        className={cx(
          "inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11.5px] [&_svg]:size-3",
          problems ? "border-warn/40 bg-warn/10 text-warn" : "border-line text-muted hover:text-fg",
        )}
      >
        <Plug />
        MCP{servers ? ` ${servers.length}` : ""}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="start" sideOffset={4} className="no-drag z-50">
          <Popover.Popup className="no-drag max-h-[60vh] w-[340px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
            <div className="flex items-center justify-between px-2.5 py-1.5">
              <span className="text-[11px] font-semibold tracking-wide text-faint uppercase">MCP servers</span>
              {running && (
                <button type="button" title="Refresh" onClick={load} className="text-faint hover:text-fg">
                  <RefreshCw className="size-3" />
                </button>
              )}
            </div>
            {!running ? (
              <p className="px-2.5 pb-2 text-[12px] text-faint">Claude Code isn't running for this session. Send a message to start it, then look again.</p>
            ) : error ? (
              <p className="px-2.5 pb-2 text-[12px] text-bad">{error}</p>
            ) : !servers ? (
              <p className="flex items-center gap-2 px-2.5 pb-2 text-[12px] text-faint">
                <Loader2 className="size-3 animate-spin" /> Asking Claude Code…
              </p>
            ) : servers.length === 0 ? (
              <p className="px-2.5 pb-2 text-[12px] text-faint">No MCP servers configured for this folder.</p>
            ) : (
              servers.map((s) => (
                <div key={s.name} className="rounded-md px-2.5 py-1.5 hover:bg-raised">
                  <div className="flex items-center gap-2">
                    <span className={cx("inline-block size-1.5 shrink-0 rounded-full", MCP_TONE[s.status] ?? "bg-faint")} />
                    <span className="min-w-0 flex-1 truncate text-[12.5px]">{s.name}</span>
                    {busy === s.name ? (
                      <Loader2 className="size-3 animate-spin text-faint" />
                    ) : (
                      <>
                        {s.status !== "disabled" && (
                          <button type="button" onClick={() => void act(s.name, "reconnect")} className="text-[11px] text-faint hover:text-fg">
                            Reconnect
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void act(s.name, s.status === "disabled" ? "enable" : "disable")}
                          className="text-[11px] text-faint hover:text-fg"
                        >
                          {s.status === "disabled" ? "Enable" : "Disable"}
                        </button>
                      </>
                    )}
                  </div>
                  <div className="pl-3.5 text-[11px] text-faint">
                    {MCP_LABEL[s.status] ?? s.status}
                    {s.scope ? ` · ${s.scope}` : ""}
                    {s.status === "connected" ? ` · ${s.tools.length} tool${s.tools.length === 1 ? "" : "s"}` : ""}
                  </div>
                  {s.error && <div className="pl-3.5 text-[11px] break-words text-bad">{s.error}</div>}
                </div>
              ))
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const fmtTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
export const fmtMoney = (m: { amount: number; currency: string }) =>
  m.currency === "USD" ? `$${m.amount < 0.01 ? m.amount.toFixed(4) : m.amount.toFixed(2)}` : `${m.amount.toFixed(2)} ${m.currency}`;
const WINDOW_LABEL: Record<string, string> = {
  five_hour: "5-hour limit",
  seven_day: "Weekly limit",
  seven_day_opus: "Weekly Opus limit",
  seven_day_sonnet: "Weekly Sonnet limit",
  overage: "Extra usage",
};

/** Context window, session cost and usage-limit warnings (only what the agent reports). */
export function UsageIndicators({ usage }: { usage: SessionUsage }) {
  const pct = usage.contextUsed !== null && usage.contextSize ? Math.min(100, (usage.contextUsed / usage.contextSize) * 100) : null;
  const rl = usage.rateLimit;
  return (
    <div className="ml-auto flex items-center gap-2 text-[11px] text-faint">
      {rl && rl.status !== "ok" && (
        <span
          className={cx("rounded-md border px-1.5 py-0.5", rl.status === "limited" ? "border-bad/40 bg-bad/10 text-bad" : "border-warn/40 bg-warn/10 text-warn")}
          title="Your plan's usage limit, as reported by the agent"
        >
          {rl.status === "limited" ? "Limit reached" : (WINDOW_LABEL[rl.window ?? ""] ?? "Usage limit")}
          {rl.utilization !== null && rl.status !== "limited" ? ` ${Math.round(rl.utilization * 100)}%` : ""}
          {rl.resetsAt ? ` · resets ${new Date(rl.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}
        </span>
      )}
      {pct !== null && (
        <span className="flex items-center gap-1.5" title={`Context: ${fmtTokens(usage.contextUsed!)} of ${fmtTokens(usage.contextSize!)} tokens`}>
          <span className="h-1.5 w-12 overflow-hidden rounded-full bg-raised">
            <span
              className={cx("block h-full rounded-full", pct > 85 ? "bg-bad" : pct > 60 ? "bg-warn" : "bg-accent")}
              style={{ width: `${Math.max(2, pct)}%` }}
            />
          </span>
          {Math.round(pct)}%
        </span>
      )}
      {usage.cost && (
        <span title="Cost of this session at API prices. Subscription plans aren't charged per token.">≈{fmtMoney(usage.cost)}</span>
      )}
    </div>
  );
}
