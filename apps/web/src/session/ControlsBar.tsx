import { Menu } from "@base-ui/react/menu";
import type { ControlChoice, SessionControls, SessionUsage } from "@projai/contracts";
import { Check, ChevronDown, Cpu, ShieldCheck } from "lucide-react";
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
}: {
  sessionId: string;
  controls: SessionControls | null;
  usage: SessionUsage | null;
  disabled: boolean;
}) {
  if (!usage && !(controls && (controls.models.length || controls.modes.length))) return null;
  return (
    <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
      {controls && <Pickers sessionId={sessionId} controls={controls} disabled={disabled} />}
      {usage && <UsageIndicators usage={usage} />}
    </div>
  );
}

function Pickers({ sessionId, controls, disabled }: { sessionId: string; controls: SessionControls; disabled: boolean }) {
  const model = controls.models.find((m) => m.id === controls.model);
  const mode = controls.modes.find((m) => m.id === controls.mode);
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
