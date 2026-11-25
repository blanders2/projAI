import type { AgentKind } from "./model.ts";

/**
 * How each agent CLI is started in ACP (Agent Client Protocol) mode.
 * Verified against the CLIs' own --help (gemini 0.70, opencode 1.19) and
 * T3 Code's Grok provider; Claude Code goes through the ACP project's adapter
 * (claude-agent-acp, originally by Zed), which wraps the Claude Agent SDK.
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
    // The adapter bundles its own Claude Code build (Agent SDK). It moved from @zed-industries/claude-agent-acp
    // (deprecated, stuck on Claude Code 2.1.83) to @agentclientprotocol/claude-agent-acp; the binary name is the same.
    candidates: [["claude-agent-acp"], ["npx", "-y", "@agentclientprotocol/claude-agent-acp@latest"]],
    hint: "npm install -g @agentclientprotocol/claude-agent-acp (uses your Claude Code login or ANTHROPIC_API_KEY)",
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
