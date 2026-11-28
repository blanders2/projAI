import type { AgentKind } from "./model.ts";

/**
 * The agents' CLIs. projAI doesn't drive them: it opens them (Claude also in its desktop app) in the session's folder
 * and follows them (see native.ts). `command` is found on PATH; override per computer with PROJAI_AGENT_<KIND>, e.g.
 *   PROJAI_AGENT_GROK="/opt/grok/bin/grok"
 */
export interface AgentSpec {
  kind: AgentKind;
  label: string;
  command: string;
  hint: string;
  /** How projAI installs it on a computer (the vendor's own installer, or npm), and how to sign in after. */
  install: { script: { posix: string; windows: string } } | { npm: string };
  signIn: string;
}

export const AGENTS: Record<AgentKind, AgentSpec> = {
  claude: {
    kind: "claude",
    label: "Claude Code",
    command: "claude",
    hint: "Install Claude Code (https://claude.com/claude-code) and run `claude` once to log in",
    // Anthropic's native installer (code.claude.com/docs/en/setup).
    install: { script: { posix: "https://claude.ai/install.sh", windows: "https://claude.ai/install.ps1" } },
    signIn: "Run `claude` once on that computer and sign in with /login",
  },
  gemini: {
    kind: "gemini",
    label: "Gemini CLI",
    command: "gemini",
    hint: "npm install -g @google/gemini-cli, then run `gemini` once to sign in",
    install: { npm: "@google/gemini-cli" },
    signIn: "Run `gemini` once on that computer and sign in",
  },
  opencode: {
    kind: "opencode",
    label: "OpenCode",
    command: "opencode",
    hint: "npm install -g opencode-ai, then run `opencode auth login`",
    install: { npm: "opencode-ai" },
    signIn: "Run `opencode auth login` on that computer",
  },
  grok: {
    kind: "grok",
    label: "Grok Build",
    command: "grok",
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
