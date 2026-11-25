import type { AgentKind } from "./model.ts";

/**
 * How each agent CLI is started. Gemini, OpenCode and Grok run in ACP (Agent
 * Client Protocol) mode, verified against the CLIs' own --help (gemini 0.70,
 * opencode 1.19) and T3 Code's Grok provider. Claude Code is the exception:
 * hostd runs the installed `claude` through the Claude Agent SDK, like T3 Code
 * and Orca do; its candidates here are only used to find that executable.
 *
 * `candidates` are tried in order; the first whose executable is on PATH wins.
 * Override per host with PROJAI_AGENT_<KIND>, e.g.
 *   PROJAI_AGENT_GEMINI="/opt/gemini/bin/gemini --acp"
 */
export interface AgentSpec {
  kind: AgentKind;
  label: string;
  candidates: string[][];
  hint: string;
}

export const AGENTS: Record<AgentKind, AgentSpec> = {
  claude: {
    kind: "claude",
    label: "Claude Code",
    // Not ACP: hostd drives your installed `claude` through Anthropic's Claude Agent SDK (apps/hostd/src/claude.ts).
    candidates: [["claude"]],
    hint: "Install Claude Code (https://claude.com/claude-code) and run `claude` once to log in",
  },
  gemini: {
    kind: "gemini",
    label: "Gemini CLI",
    candidates: [["gemini", "--acp"]],
    hint: "npm install -g @google/gemini-cli, then run `gemini` once to sign in",
  },
  opencode: {
    kind: "opencode",
    label: "OpenCode",
    candidates: [["opencode", "acp"]],
    hint: "npm install -g opencode-ai, then run `opencode auth login`",
  },
  grok: {
    kind: "grok",
    label: "Grok Build",
    candidates: [["grok", "agent", "stdio"]],
    hint: "Install xAI's Grok Build CLI and sign in",
  },
};

export const AGENT_KINDS = Object.keys(AGENTS) as AgentKind[];

/** Parses an override like `node /x/agent.js --acp` or a JSON array of strings. */
export function parseCommandOverride(value: string | undefined): string[] | null {
  const v = value?.trim();
  if (!v) return null;
  if (v.startsWith("[")) {
    try {
      const arr = JSON.parse(v) as unknown;
      if (Array.isArray(arr) && arr.length > 0 && arr.every((x) => typeof x === "string")) return arr as string[];
    } catch {
      /* fall through to whitespace split */
    }
  }
  return v.split(/\s+/);
}
