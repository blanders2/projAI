# Architecture

## Goals

- **Projects first.** A project is a named group of repositories plus the agent sessions working in them.
- **Repos anywhere.** A repository is a checkout on a *host*: this computer, or any Linux/Windows machine over SSH.
  One project can mix hosts.
- **Know what's stale.** Every repo shows branch, upstream, ahead/behind and uncommitted changes, refreshed
  automatically.
- **Jump in.** Open any repo in VS Code (Remote - SSH for remote hosts) or a shell.
- **Own the sessions.** Start, watch, and resume Claude Code, OpenCode, Gemini CLI and Grok Build sessions from
  one sidebar.

## Shape

```
 ┌──────────────── Desktop (Electron) or browser ─────────────────┐
 │  apps/web  React · Vite · TanStack Router · Tailwind · Base UI │
 └──────────────────────────────┬─────────────────────────────────┘
                     WebSocket /ws (JSON-RPC + "snapshot" pushes)
 ┌──────────────────────────────▼─────────────────────────────────┐
 │ apps/hub   Node · node:sqlite (~/.projai/hub.db) · ws          │
 │   Store ─ HostManager ─ RepoStatusTracker ─ SessionManager     │
 └───────┬───────────────────────────────┬────────────────────────┘
   child process stdio             `ssh -T host node .projai/hostd-<hash>.cjs`
 ┌───────▼────────┐              ┌───────▼────────┐
 │ apps/hostd     │              │ apps/hostd     │   one per machine,
 │ (this machine) │              │ (Linux/Windows)│   single bundled file
 └───────┬────────┘              └───────┬────────┘
     ACP over stdio (JSON-RPC 2.0), one process per session
   gemini --acp · opencode acp · claude-agent-acp · grok agent stdio
```

### Packages

| Path | What it is |
|---|---|
| `packages/contracts` | Zod schemas for the data model, the RPC method tables (hub↔UI, hub↔hostd), a dependency-free RPC peer, and pure git/VS Code/shell helpers. Consumed as TypeScript source by everything else. |
| `apps/hostd` | Per-machine daemon. Newline-delimited JSON-RPC on stdin/stdout, logs on stderr, exits when stdin closes. Bundled with esbuild into one `hostd.cjs` (Node 20+) so the hub can copy it anywhere. |
| `apps/hub` | The brain. Owns the SQLite store, keeps one hostd connection per host (reconnects with backoff), polls repo status, runs open-in actions, serves the built UI and the WebSocket API. |
| `apps/web` | The UI. Subscribes to the hub's snapshot and renders the T3-style sidebar (projects → repos → sessions) and views. |
| `apps/desktop` | Electron shell. Runs the hub in-process on a random loopback port and loads the UI from it. Frameless, T3-style: no menu row, native window buttons drawn over the app's top bar. |
| `packages/plugin-api` | Types for UI plugins: slots, contributions, the host API given to plugin components. |
| `plugins/` | UI plugins, one folder each, enabled via `plugins/index.ts` (none yet). See `plugins/README.md`. |

### Decisions

- **System `ssh`, not an SSH library.** Using the OpenSSH client means `~/.ssh/config` aliases, keys, agents,
  `ProxyJump` and Windows' built-in OpenSSH all work the same way they do for VS Code Remote - SSH. `BatchMode=yes`
  is set so a missing key fails fast instead of hanging on a password prompt.
- **hostd over stdio, no listening ports.** Nothing on a remote machine is exposed to the network. The hub uploads
  `hostd-<sha256 prefix>.cjs` to `~/.projai/` only when that exact build is missing, using home-relative paths so
  the same commands work on Linux and Windows SSH servers.
- **Snapshot push.** After any change the hub pushes the whole (small) state to every client, debounced at 50ms.
  Simple and race-free; revisit when session transcripts make it large (stream those separately).
- **`node:sqlite`.** Built into Node 22+ and into Electron's Node (verified: Electron 45 ships Node 24.22), so there
  is no native module to rebuild per platform.
- **Plain TypeScript, not Effect.** T3 Code is built on Effect; we deliberately are not, to keep the codebase small
  and approachable.
- **Status polling.** `git status` every 30s per connected repo; `git fetch --prune` every 5 minutes (and on
  connect / manual refresh), with `GIT_TERMINAL_PROMPT=0` so fetches never block on credentials. A failed fetch keeps
  the last counts and shows the error.
- **Agents speak ACP.** Every supported CLI has an Agent Client Protocol mode (verified: `gemini --acp` and
  `opencode acp` from their `--help`; Zed's `claude-agent-acp` adapter for Claude Code; `grok agent stdio` from
  T3 Code's Grok provider). hostd implements the client side with a ~150-line JSON-RPC layer and takes only *types*
  from `@agentclientprotocol/sdk`, so the bundle stays small. projAI advertises no fs/terminal client capabilities,
  so agents use their own file and shell tools.
- **Agents run where the code is.** hostd spawns the agent in the repo folder on the repo's machine. Commands come
  from `packages/contracts/src/agents.ts`; override per machine with `PROJAI_AGENT_<KIND>` (e.g.
  `PROJAI_AGENT_GEMINI="/opt/gemini/bin/gemini --acp"`, or a JSON array).
- **Transcripts are event logs.** The hub stores each session as ordered events: our own (`user`, `permission`,
  `turn_end`, `error`, ...) plus the agent's raw ACP `session/update` payloads, so nothing is lost and newer update
  kinds don't break anything. Streamed text chunks are merged into one row as they arrive. The pure
  `reduceTranscript` turns events into display items; the UI loads a transcript when a session is opened and then
  applies `sessionEvents` pushes (upsert by seq).
- **Resume via `session/load`.** An agent process lives only as long as its hostd connection (and the hub). When a
  session is stopped, or after a restart, sending a message relaunches the agent and reloads the agent's own session
  (replayed history is ignored, since the transcript already has it). Agents without `loadSession` can't resume.
- **Loopback-only hub.** Binds 127.0.0.1 and rejects WebSocket upgrades from non-local origins. Remote access to the
  hub itself (phone, other laptop) is a later feature and will need real auth.

## Data model

`Host` (local | ssh target, platform) · `Project` · `Repo` (project, host, native path) ·
`RepoStatus` (in memory: branch, upstream, ahead, behind, dirty, fetchedAt, fetchError) ·
`Session` (project, repo, agent, status, ACP session id, canResume) · `session_events` (seq, ts, event JSON).

Session status: `starting → idle ⇄ running ⇄ awaiting-approval`, and `stopped` (no agent process; resumable) or
`error` (could not start).

## Roadmap

1. **Milestone 1 (done):** hosts, projects, repos, live git status, open in VS Code / shell, desktop app.
2. **Milestone 2 (done):** agent sessions over ACP: start, chat with streaming, tool calls with diffs, plans,
   permission prompts, cancel, end, resume; sessions in the sidebar.
3. **Import existing sessions** each CLI already has (ACP `session/list` where agents support it), so the sidebar
   shows history, not just new work. Also: model and mode pickers (`session/set_mode`, config options), full
   markdown rendering, attachments, agents that keep running when the app closes.
4. **Embedded terminal** (xterm.js over a hostd PTY: node-pty on Linux, ConPTY on Windows).
5. **Worktrees per session**, diff review, commit/push/PR.
6. Remote access to the hub with auth; packaging and auto-update.
7. Plugins: the slots exist (`sidebar`, `agent.left`, `agent.right`) with no plugins built. Later: settings,
   enable/disable in the UI, hub- and hostd-side hooks.

## Known limitations

- Remote hosts need Node.js on the non-interactive `PATH` (nvm users: make sure `ssh host node --version` works).
- "Open in shell" for Windows remote hosts assumes OpenSSH's default `cmd.exe` shell.
- SSH hosts have only been exercised through unit tests so far; the build container has no SSH client.
- Agent processes stop when the hub stops or the SSH link drops; the session is then resumable, not still running.
- Verified against real CLIs in the build container only up to the model call (no credentials or model network
  access there): Gemini CLI 0.70 (handshake, then a clear sign-in error), OpenCode 1.19.6 (session created, prompt
  sent), claude-agent-acp 0.23.1 (session created). Grok Build has not been run.
