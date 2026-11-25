import { Menu } from "@base-ui/react/menu";
import type { ControlChoice, SessionControls } from "@projai/contracts";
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
export function ControlsBar({ sessionId, controls, disabled }: { sessionId: string; controls: SessionControls; disabled: boolean }) {
  const model = controls.models.find((m) => m.id === controls.model);
  const mode = controls.modes.find((m) => m.id === controls.mode);
  return (
    <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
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
    </div>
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
