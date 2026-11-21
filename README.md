# projAI

One place to manage coding-agent sessions (Claude Code, OpenCode, Gemini CLI, Grok Build) across all your
projects and machines. Projects group repositories that can live on any computer — local, or Linux/Windows over
SSH — and show whether each checkout is up to date. Layout and stack follow [T3 Code](https://github.com/pingdotgg/t3code).

**Status: milestone 2.** Hosts, projects, repositories with live git status, open in VS Code / shell, desktop app,
and agent sessions (streaming chat, tool calls with diffs, permission prompts, cancel, resume). See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#roadmap). UI plugins go in [plugins/](plugins/README.md) (slots exist,
none built yet).

## Requirements

- Node.js 22.13+ and pnpm 10
- `git` on every machine that holds repos
- For remote hosts: an OpenSSH client locally, key or agent auth to the host (no password prompts), and Node.js
  on the remote `PATH` for non-interactive sessions (`ssh host node --version` must work)
- For "Open in VS Code" on remote hosts: the `code` CLI and the Remote - SSH extension
- Agents, installed and signed in on the machine that holds the repo (projAI runs them in ACP mode):

  | Agent | Install | Run as |
  |---|---|---|
  | Claude Code | `npm i -g @zed-industries/claude-agent-acp` (falls back to `npx` if missing) | `claude-agent-acp` |
  | Gemini CLI | `npm i -g @google/gemini-cli`, run `gemini` once to sign in | `gemini --acp` |
  | OpenCode | `npm i -g opencode-ai`, `opencode auth login` | `opencode acp` |
  | Grok Build | xAI's Grok Build CLI | `grok agent stdio` |

## Run it

```bash
pnpm install
```

Desktop app (the normal way to use projAI). The first start downloads Electron's binary, since Electron 44+ no
longer does that at install time:

```bash
pnpm build && pnpm start
```

Browser instead of a desktop window, serving the built UI on http://127.0.0.1:4317:

```bash
pnpm start:web
```

Development with hot reload (hub on :4317, UI on http://localhost:5317):

```bash
pnpm dev
```

Tests (unit + an end-to-end test that runs a real hub and hostd against throwaway git repos):

```bash
pnpm test
```

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PROJAI_HOME` | `~/.projai` | Where `hub.db` lives |
| `PROJAI_PORT` | `4317` | Hub HTTP/WebSocket port (binds 127.0.0.1 only) |
| `PROJAI_EDITOR` | `code` | Editor CLI for "Open in VS Code" |
| `PROJAI_TERMINAL` | per-OS | Terminal launcher prefix for "Open in shell", e.g. `kitty -e` or `wezterm start --` |
| `PROJAI_AGENT_<KIND>` | see above | Command for an agent on that machine, e.g. `PROJAI_AGENT_GEMINI="/opt/bin/gemini --acp"` (or a JSON array) |
| `PROJAI_HUB` | `http://127.0.0.1:4317` | Hub address the Vite dev server proxies to |
