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
  /** How projAI installs it on a computer (the vendor's own installer, or npm), and how to sign in after. */
  install: { script: { posix: string; windows: string } } | { npm: string };
  signIn: string;
}

export const AGENTS: Record<AgentKind, AgentSpec> = {
  claude: {
    kind: "claude",
    label: "Claude Code",
    // Not ACP: hostd drives your installed `claude` through Anthropic's Claude Agent SDK (apps/hostd/src/claude.ts).
    candidates: [["claude"]],
    hint: "Install Claude Code (https://claude.com/claude-code) and run `claude` once to log in",
    // Anthropic's native installer (code.claude.com/docs/en/setup).
    install: { script: { posix: "https://claude.ai/install.sh", windows: "https://claude.ai/install.ps1" } },
    signIn: "Run `claude` once on that computer and sign in with /login",
  },
  gemini: {
    kind: "gemini",
    label: "Gemini CLI",
    candidates: [["gemini", "--acp"]],
    hint: "npm install -g @google/gemini-cli, then run `gemini` once to sign in",
    install: { npm: "@google/gemini-cli" },
    signIn: "Run `gemini` once on that computer and sign in",
  },
  opencode: {
    kind: "opencode",
    label: "OpenCode",
    candidates: [["opencode", "acp"]],
    hint: "npm install -g opencode-ai, then run `opencode auth login`",
    install: { npm: "opencode-ai" },
    signIn: "Run `opencode auth login` on that computer",
  },
  grok: {
    kind: "grok",
    label: "Grok Build",
    candidates: [["grok", "agent", "stdio"]],
    hint: "Install xAI's Grok Build CLI and sign in",
    // xAI's installer (docs.x.ai/build/overview).
    install: { script: { posix: "https://x.ai/cli/install.sh", windows: "https://x.ai/cli/install.ps1" } },
    signIn: "Run `grok` once on that computer and sign in",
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

/**
 * The command that installs an agent on a computer with this platform, as an argv (no shell parsing needed on our
 * side) and as you'd type it. Vendor scripts are piped to bash (Linux, macOS) or run by PowerShell (Windows), as
 * their docs say; npm packages go into `npmPrefix` so no admin rights are needed.
 */
export function installCommand(
  kind: AgentKind,
  platform: string,
  npm: { node: string; npmCli: string | null; prefix: string },
): { argv: string[]; display: string } {
  const spec = AGENTS[kind];
  if ("npm" in spec.install) {
    const args = ["install", "--global", "--prefix", npm.prefix, spec.install.npm];
    const argv = npm.npmCli ? [npm.node, npm.npmCli, ...args] : [platform === "win32" ? "npm.cmd" : "npm", ...args];
    return { argv, display: `npm ${args.join(" ")}` };
  }
  if (platform === "win32") {
    const command = `irm ${spec.install.script.windows} | iex`;
    return { argv: ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command], display: command };
  }
  const url = spec.install.script.posix;
  // curl if there is one, else wget.
  const script = `if command -v curl >/dev/null 2>&1; then curl -fsSL ${url}; else wget -qO- ${url}; fi | bash`;
  return { argv: ["/bin/sh", "-c", script], display: `curl -fsSL ${url} | bash` };
}
