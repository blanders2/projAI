# projAI

One place to manage coding-agent sessions (Claude Code, OpenCode, Gemini CLI, Grok Build) and files across all
the computers on your network, from a single one. A **project** is a set of repository instances spread across
local and remote computers (Linux/Windows over SSH), defined folders, the sessions working in them, and later
GitHub / Plan.io trackers for bugs and feature requests (see the [vocabulary](docs/ARCHITECTURE.md#vocabulary)).
Each repository instance shows whether it is up to date. Layout and stack follow [T3 Code](https://github.com/pingdotgg/t3code).

**Status: milestone 2+.** Claude sessions also support answering Claude's questions, info commands like
`/context`, rewinding the conversation and/or code (`/rewind`, or ↺ on your messages), and model and mode pickers
above the message box (Shift+Tab cycles modes; Plan mode ends with a plan for you to approve). Gemini, OpenCode
and Grok get the same pickers when they report models or modes. Next to them: context use, the session's cost at
API prices, and usage-limit warnings; each reply shows its time, tokens and cost. You can keep typing while an
agent works: messages queue and go out when the current turn ends. Paste, drop or attach images, and type `@` to
mention files from the repo. With Claude selected, the New session dialog also lists the Claude Code conversations
you had in that folder (e.g. in the terminal) so you can continue them in projAI. Subagents show their steps and
progress inside their tool card, background commands show when they finish, and compactions are noted. There is
an effort (thinking level) picker where the model or agent offers one, and an MCP panel for Claude sessions.
Each project's sessions can be renamed, pinned to the top, and marked complete (the ⋯ menu on a session, or
double-click its title to rename). Hosts, projects, repositories with live git status, open in VS Code / shell, desktop app,
agent sessions (streaming chat, tool calls with diffs, permission prompts, cancel, resume), and use from your phone
over Tailscale with an optional background service. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#roadmap). UI plugins go in [plugins/](plugins/README.md) (slots exist,
none built yet).

## Requirements

- Node.js 22.13+ and pnpm 10
- `git` on every machine that holds repos
- For remote hosts: an OpenSSH client locally, key or agent auth to the host (no password prompts), and Node.js
  on the remote `PATH` for non-interactive sessions (`ssh host node --version` must work)
- For "Open in VS Code" on remote hosts: the `code` CLI and the Remote - SSH extension
- Agents, installed and signed in on the machine that holds the repo:

  | Agent | Install | Run as |
  |---|---|---|
  | Claude Code | [Claude Code](https://claude.com/claude-code); run `claude` once to log in | your `claude`, via Anthropic's Agent SDK |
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

Add it to your app menu (Linux), so it opens like any other app. The entry runs this checkout, so it picks up
new builds; remove it with `pnpm app:uninstall`:

```bash
pnpm app:install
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

### How Claude Code runs

projAI runs **your installed `claude`** (whatever `which claude` finds on the repo's machine) through Anthropic's
Claude Agent SDK, the way T3 Code and Orca do. No ACP and no adapter for Claude. It's the same version as your
terminal, with the same login, settings, `CLAUDE.md`, skills, MCP servers and claude.ai connectors. To use a
different binary, set `CLAUDE_CODE_EXECUTABLE=/path/to/claude` (for the background service, export it and re-run
`pnpm service:install`). The other agents run in their ACP mode. If you installed the `claude-agent-acp` adapter
for an earlier projAI version, you can remove it (`npm uninstall -g @agentclientprotocol/claude-agent-acp
@zed-industries/claude-agent-acp`).

## Use it from your phone

1. Install [Tailscale](https://tailscale.com/download) on the computer and the phone, signed in to the same
   account. For the HTTPS mode (recommended, and needed for "Add to Home Screen" to work as an app), turn on MagicDNS
   and HTTPS certificates in the Tailscale admin console (DNS page).
2. Optional but recommended, so agents and phone access keep working with the window closed (Linux):

   ```bash
   pnpm build && pnpm service:install
   ```

   This installs a systemd *user* service (`systemctl --user status projai`). It records your current `PATH` and
   ssh agent so it can find `claude`, `gemini`, etc. Re-run it after installing new agent CLIs, and run
   `systemctl --user restart projai` after rebuilding. The desktop app attaches to the service when it's running.
   Remove it with `pnpm service:uninstall`.
3. In projAI: **Remote access** (bottom of the sidebar) → choose **Tailscale, HTTPS** → **Pair a phone**, and scan
   the QR code with the phone. Each phone gets its own key; unpair it there at any time.

On Linux, `tailscale serve` needs root unless you make yourself the operator once:
`sudo tailscale set --operator=$USER`. If projAI can't run it, the page shows the command to run yourself.

Paired devices can do everything except change remote-access settings and open programs on the computer.

### Notifications when an agent needs approval

- **Phone:** tap **Turn on notifications** at the bottom of the sidebar (it sends a test). This uses Web Push, so it
  works with the app closed. It needs the **Tailscale, HTTPS** mode; on iPhone, first add projAI to the Home
  Screen (Share → Add to Home Screen) and turn notifications on from there (iOS 16.4+).
- **Desktop app:** on by default; you get a system notification when a session starts waiting and you're not
  looking at it. Toggle it in the same place.
- Tapping a notification opens that session; opening the session clears it. Notifications are end-to-end
  encrypted to your browser; the push service (Google/Apple/Mozilla) only relays them.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PROJAI_HOME` | `~/.projai` | Where `hub.db` lives |
| `PROJAI_PORT` | `4317` | Hub HTTP/WebSocket port (binds 127.0.0.1 only) |
| `PROJAI_REMOTE_PORT` | `4318` | Port of the remote (paired devices) listener |
| `PROJAI_TAILSCALE` | `tailscale` | Path to the Tailscale CLI |
| `PROJAI_VAPID_SUBJECT` | `mailto:projai@example.com` | Contact sent to push services with each notification |
| `PROJAI_EDITOR` | `code` | Editor CLI for "Open in VS Code" |
| `PROJAI_TERMINAL` | per-OS | Terminal launcher prefix for "Open in shell", e.g. `kitty -e` or `wezterm start --` |
| `PROJAI_AGENT_<KIND>` | see above | Command for an agent on that machine, e.g. `PROJAI_AGENT_GEMINI="/opt/bin/gemini --acp"` (or a JSON array) |
| `PROJAI_HUB` | `http://127.0.0.1:4317` | Hub address the Vite dev server proxies to |
