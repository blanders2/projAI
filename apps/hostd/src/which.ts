import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { AGENTS, parseCommandOverride, type AgentAvailability, type AgentKind } from "@projai/contracts";

const isWindows = process.platform === "win32";

/** Finds an executable on PATH (with PATHEXT on Windows). */
export function which(cmd: string): string | null {
  const exts = isWindows ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean) : [""];
  const isFile = (p: string) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (cmd.includes("/") || cmd.includes("\\")) {
    for (const e of ["", ...exts]) if (isFile(cmd + e)) return cmd + e;
    return null;
  }
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    for (const e of exts) {
      const full = path.join(dir, cmd + e);
      if (isFile(full)) return full;
    }
  }
  return null;
}

/**
 * An agent's CLI on this computer, as an absolute command (a terminal over ssh gets the bare PATH, so the path found
 * here is what runs). PROJAI_AGENT_<KIND> overrides it (e.g. tests' fake agents).
 */
export function resolveAgentCommand(kind: AgentKind): AgentAvailability {
  const spec = AGENTS[kind];
  const override = parseCommandOverride(process.env[`PROJAI_AGENT_${kind.toUpperCase()}`]);
  if (override) return { kind, available: which(override[0]!) !== null || existsSync(override[0]!), command: override, hint: spec.hint };
  const found = which(spec.command);
  return found ? { kind, available: true, command: [found], hint: null } : { kind, available: false, command: [spec.command], hint: spec.hint };
}

export function detectAgents(): AgentAvailability[] {
  return (Object.keys(AGENTS) as AgentKind[]).map(resolveAgentCommand);
}
