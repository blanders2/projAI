import type { ControlChoice, SessionControls } from "@projai/contracts";

/**
 * Model and mode pickers for ACP agents, from what they report: session modes
 * (`modes`: currentModeId + availableModes) and config options (a "select"
 * option with category "model", "thought_level" for effort, or "mode" when there are no session modes).
 */

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : null);

export interface AcpControlState {
  modes: { currentModeId: string; availableModes: Obj[] } | null;
  configOptions: Obj[] | null;
}

/** Select options can be flat or grouped. */
function selectChoices(opt: Obj): ControlChoice[] {
  const out: ControlChoice[] = [];
  for (const o of (Array.isArray(opt.options) ? opt.options : []) as Obj[]) {
    if (Array.isArray(o.options)) {
      for (const g of o.options as Obj[]) out.push({ id: String(g.value), name: str(g.name) ?? String(g.value), description: str(g.description) });
    } else out.push({ id: String(o.value), name: str(o.name) ?? String(o.value), description: str(o.description) });
  }
  return out;
}

export function configOption(state: AcpControlState, category: "model" | "mode" | "thought_level"): Obj | null {
  return (state.configOptions ?? []).find((o) => o.category === category && o.type === "select") ?? null;
}

export function acpControls(state: AcpControlState): SessionControls | null {
  const modelOpt = configOption(state, "model");
  const modeOpt = state.modes ? null : configOption(state, "mode");
  const modes: ControlChoice[] = state.modes
    ? state.modes.availableModes.map((m) => ({ id: String(m.id), name: str(m.name) ?? String(m.id), description: str(m.description) }))
    : modeOpt
      ? selectChoices(modeOpt)
      : [];
  const models = modelOpt ? selectChoices(modelOpt) : [];
  const effortOpt = configOption(state, "thought_level");
  const efforts = effortOpt ? selectChoices(effortOpt) : [];
  if (!modes.length && !models.length && !efforts.length) return null;
  return {
    models,
    model: modelOpt ? str(modelOpt.currentValue) : null,
    modes,
    mode: state.modes ? state.modes.currentModeId : modeOpt ? str(modeOpt.currentValue) : null,
    ...(effortOpt ? { efforts, effort: str(effortOpt.currentValue) } : {}),
  };
}

/** Reads `modes` / `configOptions` from a session/new, session/load or set_config_option response. */
export function readState(prev: AcpControlState, res: unknown): AcpControlState {
  const r = (res ?? {}) as Obj;
  const modes = r.modes as { currentModeId?: unknown; availableModes?: unknown } | null | undefined;
  return {
    modes:
      modes && typeof modes.currentModeId === "string" && Array.isArray(modes.availableModes)
        ? { currentModeId: modes.currentModeId, availableModes: modes.availableModes as Obj[] }
        : prev.modes,
    configOptions: Array.isArray(r.configOptions) ? (r.configOptions as Obj[]) : prev.configOptions,
  };
}
