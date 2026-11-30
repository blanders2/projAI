# Architecture

## Goals

- **One computer runs everything.** projAI organizes and changes files and agent sessions on many computers on
  your network from a single one, reaching the others over SSH (and remote sessions).
- **A project console.** Beyond code: projAI recognizes the project's important files wherever they live (a
  schematic, a board layout, a datasheet) and gives you a link that opens them.
- **Projects first.** A project is a set of repository instances spread across local and remote computers, plus
  folders, the agent sessions working in them, and (later) trackers. See [Vocabulary](#vocabulary).
- **Repos anywhere.** A repository is a checkout on a *host*: this computer, or any Linux/Windows machine over SSH.
  One project can mix hosts.
- **Know what's stale.** Every repo shows branch, upstream, ahead/behind and uncommitted changes, refreshed
  automatically.
- **Jump in.** Open any repo in VS Code (Remote - SSH for remote hosts) or a shell.
- **Own the sessions.** Start, watch, and resume Claude Code, OpenCode, Gemini CLI and Grok Build sessions from
  one sidebar.

## Vocabulary

The words projAI uses, in the UI, docs and code reviews. Where the code still uses an older name, it is given in
brackets; renaming code to match is part of the roadmap, not a requirement for new work.

| Term | Meaning | Status |
|---|---|---|
| **Computer** [`Host`] | A machine projAI can reach: this one (local), or another Linux/Windows machine over SSH. | Built ("Computers" in the UI; `Host` in code) |
| **Project** | The top-level container: a set of repository instances spread across local and remote computers, defined folders, sessions, and (later) trackers. Everything below belongs to exactly one project. A project is either a *tracker project*, named after its tracker's project (roadmap 11), or a *custom project* you name yourself. | Built (custom projects only) |
| **Repository** | One codebase as a concept, identified by its git remote (e.g. `github.com/blanders2/projAI`). A project can hold several. Not stored: the project's instances whose remotes normalize to the same key (`groupRepositories` in contracts); an instance with no remote is a repository of its own. | Built (roadmap 9) |
| **Repository instance** [`Repo`] | A repository checked out on one computer at one path, with its own branch and sync status. One repository can have instances on several computers. | Built |
| **Folder** | A directory on a computer that belongs to the project but is not a git repository (docs, data, configs, deploy directories). | Built (roadmap 10) |
| **Location** | Either a repository instance or a folder: somewhere you can open a shell or VS Code, or run a session. | Built: `Repo` with `kind` "git" or "folder" |
| **Session** | An agent conversation (Claude Code, OpenCode, Gemini CLI, Grok Build) running in one location, on that location's computer. It belongs to the project, and is listed, pinned, renamed and completed within it. | Built |
| **Chat** | A session in no project (`projectId` and `repoId` null, `isChat` in contracts). Only the sidebar's + starts one (`sessions.createChat`). It runs on the hub's computer in a folder of its own, `<dataDir>/chats/<id>` (its `agentCwd`, deleted with the chat). It is listed in the sidebar's first section (completed ones at the bottom, folded until opened) and has no issues, worktrees or compare. A new Claude conversation in its folder (e.g. after /clear) stays the same chat, and its folder never counts as a project folder, even inside one such as a "Home" of ~. | Built |
| **Tracker** | An external project management source attached to a project (repository instances and sessions can then be associated with its work items, but don't have to be): a GitHub repository's issues, a GitHub Projects board (items from one or more repositories), or a Plan.io project (each subproject on its own). | Built, read-only (roadmap 11) |
| **Artifact** | A file of a known kind found in a location, such as a schematic, with ways to open or preview it (roadmap 13). The kinds are defined by detection rules. | Built: rules, Files section, preview, open with local copies, netlists for agents (roadmap 13) |
| **Issue** (code: `WorkItem`; called "work item" in this document's history) | A bug, feature request or task: pulled in from a tracker, or a project's own (for projects without a tracker). Any session, and any repository instance, can be associated with issues, and sessions can be started from one; time spent is tracked, and Claude can comment on, log time to and close it with the `projai` plugin's issue tools (`read_issue`, `comment_on_issue`, `set_issue_status`, `log_time_on_issue`) and `issue` skill (roadmap 12). | Built: list, own issues, associations (roadmap 11); sessions from issues, reports, time and the agent tools (12) |

Relationships:

```
Project
 ├── Repository ──── Repository instance  (computer + path)   ┐
 ├── Folder                               (computer + path)   ├─ Locations
 ├── Session ─────── runs in one Location                     ┘
 │      └────────── associated with Work items (any number, one main)
 │  (Repository instances, and later folders, can be associated with Work items too)
 ├── Work items      the project's own bugs and tasks
 └── Tracker ─────── Work items  (GitHub issues, Plan.io issues)
Computer  ── holds instances and folders of any number of projects
```

Open questions (decide before building the stage that needs them):

- Should you be able to group or split instances by hand when their remotes don't match (e.g. a fork and its
  upstream, or a mirror)? Today grouping is automatic only.

Decided:

- **A repository is identified by its git remote** (`origin`, else the first remote), normalized so the SSH and
  HTTPS spellings match; an instance with no remote is its own repository.
- **A session works in one location.** Sessions spanning several locations were built (roadmap 14) and then removed
  once sessions moved to the agents' own apps: Claude's folder list and projAI's couldn't be kept in step.
- **Sessions can run in folders**, not only repository instances (roadmap 10).
- **No editing inside projAI.** Files change through agent sessions, or you open them in VS Code (Remote - SSH for
  other computers) or compare them in your diff tool, such as Beyond Compare (roadmap 15). projAI has no file
  editor.
- **Trackers attach to projects.** Repository instances and sessions *can* be associated with the work items of
  the project's trackers (roadmap 11); it's optional, and most may have none.
- **Plan.io:** every project, subprojects included, is its own projAI project, and you pick which appear.
  **GitHub:** a tracker project is either a repository or a Projects board.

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
   installs the `projai` Claude plugin on its computer; passes on what its hooks note
   (~/.projai/events) and answers its MCP server (local socket ~/.projai/hostd.sock)

 Sessions run in the agents' own apps, opened from projAI on this computer:
   Claude's desktop app (claude://code/new?folder=…, or ?ssh_host=…&ssh_folder=… for other computers) or `claude`
   in your terminal (`ssh -t` for other computers);
   grok / gemini / opencode in your terminal
```

### Packages

| Path | What it is |
|---|---|
| `packages/contracts` | Zod schemas for the data model, the RPC method tables (hub↔UI, hub↔hostd), a dependency-free RPC peer, and pure git/VS Code/shell helpers. Consumed as TypeScript source by everything else. |
| `apps/hostd` | Per-machine daemon. Newline-delimited JSON-RPC on stdin/stdout, logs on stderr, exits when stdin closes. Bundled with esbuild into one `hostd.cjs` (Node 20+) so the hub can copy it anywhere. |
| `apps/hub` | The brain. Owns the SQLite store, keeps one hostd connection per host (reconnects with backoff), polls repo status, runs open-in actions, serves the built UI and the WebSocket API. |
| `apps/web` | The UI. Subscribes to the hub's snapshot and renders the sidebar (active sessions of every project, then projects → repos) and views. |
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
- **Sessions run in the agents' own apps (November 2026; replaces the next bullets).** After building sessions inside
  projAI (ACP for Gemini/OpenCode/Grok, the Agent SDK for Claude, with streaming, steering, a queue, rewind, pickers,
  usage and approvals), the user decided the native apps are simply better, and re-creating every feature Claude
  ships isn't worth it. projAI now organizes sessions, opens them in the agents' own apps and follows them; see
  "Sessions in the agents' own apps" below. The bullets from here to "Transcripts" describe the earlier design, kept
  for history; that code was removed.
- **Agents speak ACP, except Claude.** Gemini, OpenCode and Grok have Agent Client Protocol modes (verified:
  `gemini --acp` and `opencode acp` from their `--help`; `grok agent stdio` from T3 Code's Grok provider). hostd
  implements the client side with a ~150-line JSON-RPC layer and takes only *types* from `@agentclientprotocol/sdk`.
  projAI advertises no fs/terminal client capabilities, so agents use their own file and shell tools.
- **Claude Code runs through Anthropic's Agent SDK, using the installed `claude`** (user decision; T3 Code and
  Orca do the same). One long-lived `claude` process per session in streaming-input mode, with the Claude Code
  system prompt preset and user/project/local settings, so it behaves like the terminal (skills, MCP servers,
  `CLAUDE.md`, claude.ai connectors). `canUseTool` drives projAI's permission prompts (Allow / Always allow /
  Reject); `interrupt()` cancels; projAI assigns the session UUID and passes it back as `resume`. Messages are mapped
  to the same `session/update` shapes as ACP agents: streamed text and thinking deltas (full messages only when no
  deltas arrived), tool calls with titles, kinds and diffs, `TodoWrite` as the plan, tool results (clipped; reads
  and edits don't repeat file contents), slash commands; subagent internals stay inside their tool card. The SDK is
  bundled into hostd (about 2 MB total) without its per-platform Claude Code binaries. Verified against real
  Claude Code 2.1.332: start, skills, streaming, a Write permission prompt with its diff, and the file written.
- **Claude extras the terminal had** (rebuilt in projAI's UI because the SDK has no terminal interface):
  - *Questions:* Claude's `AskUserQuestion` tool arrives through `canUseTool`; projAI shows a question card
    (single/multi-select plus "Other") and answers by allowing the tool with `updatedInput.answers` keyed by
    question text, as the SDK documents. Dismissing denies it. Sessions show "Needs you" and push a notification.
  - *Info commands:* `system/local_command_output` messages become `command_output` transcript items. (Claude
    Code 2.1.332 answers `/context` as ordinary assistant text, which also shows.)
  - *Rewind:* every prompt gets a UUID (sent as the SDK user message `uuid`), and each turn records a checkpoint,
    the UUID of its last conversation entry. Code: file checkpointing is on for every Claude session;
    `rewindFiles(messageId)` restores files (dry run first, since only the preview reliably lists them).
    Conversation: a new process resumes as a fork (`resume` + `resumeSessionAt` = the kept turn's checkpoint +
    `forkSession`) under a new session id; rewinding to the first message starts an empty one. The hub records a
    `rewind` event; `reduceTranscript` hides everything from the target message on, and `planRewind` (contracts)
    finds the fork point while honoring earlier rewinds. Verified with real Claude Code 2.1.332. Like Claude Code
    itself, only edits made through Claude's file tools are restored, not changes from shell commands.
- **Model and mode pickers for every agent.** A session's `controls` (models, modes, current choice) are stored
  with the session and reapplied when it resumes. Claude: `supportedModels()`, `setModel()`, `setPermissionMode()`
  over four modes (Ask before edits / Accept edits / Plan / Bypass); `status` messages keep the mode in sync when
  Claude changes it itself; leaving plan mode (`ExitPlanMode`) shows the plan with Claude Code's three choices,
  and approving switches to auto-accept or ask-before-edits. ACP agents: session modes (`session/set_mode`) and the
  config option with category `"model"` (`session/set_config_option`), followed via `current_mode_update` /
  `config_option_update`. hostd reports changes as a `controls_update`, which the hub stores and does not put in
  the transcript. Shift+Tab cycles modes, as in Claude Code.
- **Subagents, background tasks, compaction (Claude).** Messages with a `parent_tool_use_id` (a subagent's own
  turns) become `subagent_update` updates wrapping the step (text, tool call, tool status; no tool inputs or
  outputs, to keep transcripts small); `reduceTranscript` adds them to the parent tool card's `steps`. Claude Code's
  `task_started` / `task_progress` / `task_notification` / `task_updated` messages become one `task_update` shape
  (status, summary, tokens, tool uses, duration, background flag), shown on the tool card that started the task,
  or as a task card when there is none; tasks Claude Code marks ambient or `skip_transcript` are skipped, as it
  asks. `compact_boundary` becomes a `compacted` update, shown as a notice with the token counts.
- **Effort and MCP.** `SessionControls` has optional `efforts`/`effort`. Claude: the current model's
  `supportedEffortLevels` from `supportedModels()` plus "Default", set with `applyFlagSettings({ effortLevel })`
  (session-only, like `/effort` without saving; `null` returns to the model default), passed as the `effort`
  option when a session resumes, and recomputed when the model changes. ACP agents: a config option with category
  `thought_level`. MCP (Claude only): `mcpServerStatus()`, `reconnectMcpServer()`, `toggleMcpServer()` behind
  `sessions.mcpStatus` / `sessions.mcpAction`; the panel needs the agent running.
- **Usage: context, cost, limits.** Agent-neutral `SessionUsage` on the session (not in the transcript). Claude:
  `getContextUsage()` after each turn (reported as an ACP-shaped `usage_update`), per-turn stats from the result
  message (`total_cost_usd` is a running total per process, measured; the turn cost is the difference, and the hub
  keeps its own session total across restarts), and `rate_limit_event` mapped to a `rate_limit_update`
  (ok / warning / limited, window, utilization, reset time). ACP agents: their `usage_update` (used, size, running
  cost). Costs are shown as API-equivalent ("≈"); subscription plans aren't charged per token.
- **Settings.** The gear at the bottom of the sidebar opens Settings (`/settings/<section>`): General (default
  agent for new sessions, how often git status is checked and fetched, about), Notifications (this device's
  switch, and which events notify: an agent needs you, finishes, or fails), Computers, Agents (what each computer
  has installed, with install hints) and Remote access (hidden on paired devices). Hub-wide settings
  (`HubSettings`) are stored in the hub's `settings` table, sent in the snapshot, and changed with
  `settings.update`; the status poller picks up new intervals at once. Notifications for finished and failed turns
  go through the same push path as approvals (and this computer's own notifications when push isn't used). The old
  `/hosts` and `/remote` addresses redirect into Settings.
- **Organizing sessions.** A session belongs to one project (through its repo), and every list shows a project's
  sessions only. `groupSessions` (contracts) orders them: pinned first in the order they were pinned (`pinnedAt`),
  then open ones newest first, then completed ones (`completedAt`) in a collapsed "Completed" group. Renaming sets
  `renamed`, after which neither the first message nor the agent's `session_info_update` changes the title.
  Completing a session ends its idle agent (it stays resumable) and unpins it, and is refused mid-turn. Sending a
  message reopens it. `pinnedAt` is per session, so a later global pinned section can reuse it.
- **Typing ahead.** Sending while the agent is busy queues the message on the session (`queue`, persisted). After
  a turn that ends normally the hub sends the next one; a stopped or failed turn (or an agent exit) pauses the
  queue (`queuePaused`) so nothing runs unexpectedly. Each queued message can be removed or sent now, and sending
  one by hand resumes the queue. Works the same for every agent.
- **Images and @-mentions.** Images (paste, drop, or the paperclip) are uploaded first (`attachments.upload`,
  PNG/JPEG/GIF/WebP up to 5 MB; the UI shrinks bigger ones to 2048 px JPEG) and stored as files in
  `<dataDir>/attachments/<uuid>.<ext>`, served at `/api/attachments/<id>` (remote listener: paired devices only).
  The `user` event and queued messages carry only `Attachment` references; the hub reads the bytes when the
  message goes out, and deletes them with the session. `@path` (or `@"path with spaces"`) in the text mentions a
  file or folder: the composer autocompletes from `repos.searchFiles` (hostd: `git ls-files --cached --others
  --exclude-standard`, or a folder walk outside git, plus fuzzy ranking in contracts `mentions.ts`), and when the
  message is sent hostd reads each mentioned path relative to the repo (text up to 256 KB, images, folder listings;
  missing paths are ignored). Claude gets image blocks plus `<file path="…">` text blocks; ACP agents get `image`
  and embedded `resource` blocks when their `promptCapabilities` allow, otherwise `resource_link`s. Sessions record
  `acceptsImages` from the agent at start, and the paperclip only appears when it's true.
- **Claude Code conversations from the terminal.** With Claude selected, the New session dialog lists the Claude
  Code sessions saved for that repo folder on its machine (`claude.sessions`: the Agent SDK's `listSessions`, read
  from `~/.claude/projects`; no model calls). Opening one (`sessions.importClaude`) creates a stopped projAI session
  whose agent session id is the Claude session id, and converts its history (`getSessionMessages`) into transcript
  events with the live driver's mappings (`historyEvents` in claudeMap.ts), keeping message UUIDs and turn
  checkpoints so rewind works. The next message resumes that same Claude session. projAI's own Claude sessions
  appear in the list as "In projAI". If you keep using the conversation in the terminal too, projAI's copy of the
  history doesn't refresh; both continue the same session file, so avoid using it in both places at once.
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
- **Two listeners, never one with a switch.** The local listener (127.0.0.1:4317) is trusted: it is this computer,
  and pages must come from a local origin. Remote access is a *separate* listener (4318) that requires a paired
  device's key on every WebSocket, so a remote-access bug or misconfiguration can't open the trusted one. Static app
  files and `/api/pair`, `/api/whoami`, `/api/health` are the only things it serves without a key.
- **Pairing.** The desktop creates a one-time, 10-minute, 8-character code (shown as a QR code whose URL carries the
  code in the fragment, so it never reaches server logs). Redeeming it returns a random 256-bit key in an HttpOnly,
  SameSite=Strict cookie (Secure over HTTPS); only its SHA-256 is stored. 20 wrong codes in 10 minutes block pairing
  for a while. Unpairing deletes the key and closes that device's connections (WebSocket close code 4401).
- **Remote devices are almost full clients.** They may use everything except `LOCAL_ONLY_METHODS`
  (`packages/contracts/src/api.ts`): remote-access settings, pairing, and launching editors/terminals on the
  desktop.
- **Tailscale, not a relay.** Modes: `tailscale-serve` keeps the remote listener on loopback and lets
  `tailscale serve` publish it at `https://<machine>.<tailnet>.ts.net` (TLS by Tailscale); `tailnet-ip` binds the
  machine's Tailscale IPv4 directly (plain HTTP inside WireGuard). projAI only runs `tailscale serve` when the user
  picks that mode and turns it off when they leave it. Not verified against a real tailnet yet; tests use a fake CLI.
- **Notifications.** When a session starts waiting for approval, the hub sends Web Push (RFC 8030/8291 via the
  `web-push` library, VAPID key pair created once and kept in settings) to every registered browser; payloads are
  encrypted per browser, a per-session `Topic` collapses stale ones, TTL is an hour, and subscriptions the push
  service reports gone (404/410) are deleted. Subscriptions belong to a paired device and disappear when it is
  unpaired. `apps/web/public/sw.js` shows them and opens the session on tap. The desktop app has no push service
  (Electron), so the page itself shows a notification when it sees the status change and you are not looking at
  that session; browsers that already get push skip this to avoid duplicates.
- **Background service.** `projai service install` writes a systemd user unit (Linux) that runs the built hub and
  captures `PATH` and `SSH_AUTH_SOCK`, because services start with a bare environment. API keys are deliberately not
  copied into the unit. The desktop app probes `127.0.0.1:4317/api/health` and attaches to a running hub; otherwise
  it runs the hub in-process on the same port, so two hubs can never share one database.

## Data model

Code names (see [Vocabulary](#vocabulary) for the product terms): `Host` = computer, `Repo` = repository instance.

`Host` (local | ssh target, platform) · `Project` · `Repo` (project, host, native path) ·
`RepoStatus` (in memory: branch, upstream, ahead, behind, dirty, fetchedAt, fetchError) ·
`Session` (project, repo, agent, status, the agent's own session id, the folder it reported) · `session_events` (seq,
ts, event JSON: your prompts and turn ends from Claude's hooks; older sessions also have their in-app transcripts).

Session status, from Claude's hooks: `starting` (opened, waiting for Claude to report it) → `idle` ⇄ `running` ⇄
`awaiting-approval`, and `stopped` (not open anywhere projAI knows of; Open continues it) or `error`. Other agents are
`idle` once opened: projAI doesn't see inside them.

## Sessions in the agents' own apps

The user's decision (November 2026): Claude's own apps are better than anything projAI can rebuild around the Agent
SDK, so projAI keeps the organization and hands the session to the agent.

- **Opening** (`sessions.open`, this computer only). Claude on this computer opens in Claude's desktop app,
  `claude://code/new?folder=<location>&q=<first message>` (the app asks you to confirm the folder each time); a session
  that already has Claude's id uses `claude://code/continue?session=<id>` (not documented by Anthropic: the app's own
  `.desktop` file uses `session=last`). Other Linux/macOS computers open in the app too, over its own SSH connection:
  `claude://code/new?ssh_host=<sshTarget>&ssh_folder=<location>&q=…` (`claudeSshNewLink`; the app takes `[user@]host`
  and an absolute Unix folder without `..`, quotes or backslashes, else the terminal), and the app keeps those
  sessions in its local session files, so `continue` works for them as well. `HubSettings.claudeOpenIn = "terminal"`,
  the menu's other choice, Windows computers and the other agents open the agent's CLI in your terminal (Settings → Terminal), through `ssh -t` and
  `remoteRunCommand` for other computers. The command comes from hostd on the session's computer (`native.prepare`:
  its executable found there plus `launchArgs`): Claude and Grok get a session id chosen by projAI (`--session-id`,
  later `--resume`), and Grok the skills as `--rules`.
- **The `projai` Claude plugin**, installed for your user on each computer by hostd with Claude Code's own
  `claude plugin marketplace add <dir>` and `claude plugin install projai@projai` (`integration.ts`), kept up to date
  by the hub on connect and when skills change (`IntegrationService`), and removed when Settings turns it off. It lives
  in `~/.projai/claude-plugin`: the shared skills plus the issue skill, `hooks/hooks.json`, `.mcp.json`, `hook.cjs`
  and a copy of hostd. Its version is a hash of its files. It works in every Claude session on that computer, desktop
  app or terminal, started from projAI or not, and does nothing outside projAI's folders.
- **Hooks → status.** Each hook runs `hook.cjs`, which appends one JSON line to `~/.projai/events/<day>.jsonl` and
  always exits 0. hostd's `EventPump` sends new lines to the hub (`native.events`), remembering what was taken in
  `.offsets.json`, so events from while projAI was closed arrive later (they update status but don't notify). The hub
  finds the session (by Claude's id; else a session projAI just opened in that folder, which the desktop app names
  itself; else it adopts the session as a new one of the project whose location holds the folder) and applies
  `hookEffect`: status, your prompts and turn ends recorded with their real times (for `sessionTime` and the work-item
  report; not displayed), and push for permission prompts (and finished turns if you want).
- **Context and tools.** At SessionStart the hook script also asks hostd over the bridge (a Unix socket, or a named
  pipe on Windows) for the session's context; when the session has an issue, the hub's answer names the project and
  the issue, and Claude gets it as `additionalContext` (nothing otherwise). The plugin's MCP server (`hostd mcp`)
  offers the issue tools in project folders only; each call goes bridge → hostd → hub, which picks the session working in that
  folder (`sessionAt`). Claude's own permission prompt guards the writes. Without a running projAI they say so.
- **History.** The conversation is Claude's (`~/.claude/projects` on its computer), and projAI never displays it (the
  user's decision: session content is shown only in the agent's own app). Work-item logs and the report's summary read
  it with the Agent SDK's `getSessionMessages` (`sessions.history`).
- **What projAI no longer does:** stream or store conversations, steer, queue, rewind, switch models or modes, show
  context/usage, answer permission prompts or questions, or send images and @-mentions. All of that is in the agents'
  apps. From the phone you see status, get notifications, and manage sessions, but can't type to the agent.
- **Not verified with the real apps yet:** the `continue?session=` link, and that the desktop app's sessions run the
  plugin's hooks and MCP server like the CLI does. Grok has no hooks or MCP from projAI yet, so projAI only opens it.

## Roadmap

1. **Milestone 1 (done):** hosts, projects, repos, live git status, open in VS Code / shell, desktop app.
2. **Milestone 2 (done):** agent sessions over ACP: start, chat with streaming, tool calls with diffs, plans,
   permission prompts, cancel, end, resume; sessions in the sidebar.
3. **Import existing sessions** each CLI already has. Done for Claude Code (terminal sessions per repo). Next: ACP
   `session/list` where agents support it. Done: model and mode pickers, images and @-mentions. Still open: full
   markdown rendering, agents that keep running when the app closes.
4. **Embedded terminal** (xterm.js over a hostd PTY: node-pty on Linux, ConPTY on Windows).
5. **Worktrees per session**, diff review, commit/push/PR. Now split up: a branch and checkout per session or work
   item is done by worktrees (stage 17); diff review by stage 15 (in your diff tool). Commit, push and pull requests from
   projAI are still open (agents do them today, with your approval).
6. **Phone access (done):** remote listener with device pairing, Tailscale HTTPS or direct, background service,
   phone layout, home-screen manifest, push notifications for approvals. Next: macOS/Windows background
   services, packaging and auto-update.
7. Plugins: the slots exist (`sidebar`, `agent.left`, `agent.right`) with no plugins built. Later: settings,
   enable/disable in the UI, hub- and hostd-side hooks.

Organizing projects (see [Vocabulary](#vocabulary)), in stages:

8. **Vocabulary in the product (done).** The UI says Computers (sidebar, list, dialogs), repository instance where
   it matters, and computer instead of machine or host. Code names are unchanged.
9. **Repositories and their instances (done).** hostd's status (now `vcs.status`) also reports the checked-out commit and the
   remote URL; the hub stores each instance's remote (`repos.remote_url`, updated when it changes), and the project
   page groups instances into repository cards: name and remote, then one row per instance with its computer,
   branch, upstream, commit, ahead/behind and path. `compareInstances` (contracts) sums them up: all at the same
   commit, different commits on a branch (with which instance is behind or ahead of its upstream), or different
   branches; computers that haven't reported yet are named rather than blocking the rest. Commits on different
   computers can't be compared directly, so "newer" comes from each instance's upstream counts after a fetch.
   Existing repos need no migration: their remote is filled in on the next status check. "Add repository" is now
   "Add instance", and a checkout with a remote already in the project joins that repository.
10. **Folders (done).** Add non-git directories to a project, with open in shell / VS Code, and sessions: a session can
    run in a folder just as in a repository instance. Built as a location kind: `Repo.kind` is `"git"` or `"folder"`
    (`repos.kind` column), so sessions, actions and @-mentions work unchanged; `repos.add` with `kind: "folder"` checks
    the folder exists and is not itself a git checkout, and the status poller skips folders. The project page has a
    Folders section, the sidebar lists folders after repository instances, and the folder picker has a mode where
    the folder you browse to is the selection. The agent starts in the folder on its computer and
    everything that doesn't depend on git works the same: streaming, permissions, models and modes, images,
    @-mentions (from a folder walk instead of `git ls-files`, which hostd already falls back to), Claude rewind
    (Claude Code's own file checkpoints don't need git), and opening Claude Code conversations had in that folder in
    the terminal. What differs: no git status or sync dot on the folder, and no branch or worktree per session
    (stage 17); diffs come from the agent's edits, not from git. The New session dialog offers folders next to
    repository instances, and session rows show the folder in place of the repository.
11. **Trackers (read-only) (done, first cut).** What's built: tracker accounts in Settings → Trackers (GitHub: a
    token, or the GitHub CLI's login on the hub computer; GitHub Enterprise via its address; Plan.io site + API key),
    stored in the hub's database (made readable by
    you only) and never sent to clients; adding and removing them is local-only. A picker lists an account's
    repositories and Projects boards (GraphQL; skipped if the token can't read projects) or Plan.io projects with
    their parents. "New project → From GitHub / Plan.io" creates a tracker project (`Project.nameTrackerId`) that
    follows renames (checked when its items are listed and every 15 minutes) and can't be renamed in projAI;
    "Link tracker" attaches one to any project, optionally adopting its name; unlinking leaves a custom project. The
    project page lists work items (`workItems.list`: fetched from the trackers, cached a minute, per-tracker errors
    shown without hiding the rest; pull requests and Plan.io subprojects' issues left out) with search, source
    filter and closed items on request; the project's own items (bug / feature / task, open or closed) live in the
    `work_items` table. Associations (`work_item_links`) tie a work item to a session (first = main, ★; can be
    changed) or to a repository instance or folder (with a note and the branch at that moment, shown against the
    current branch); they keep a copy of the item's ref, title and status, refreshed whenever items are listed, so
    chips work offline. Entry points: the session's ⋯ menu ("Associate with work item…" with search or a pasted
    issue address / #number, and "This is a bug…"), the link button on instances and folders, and each work
    item's ⋯ menu. Not yet: filing a project's own item on a tracker, and capturing from a single message.
    Original plan: Link a project to GitHub (issues of a repository, through the GitHub API or `gh`) and
    Plan.io (Redmine-based: its REST API with a per-user API key, kept on the hub, never sent to the UI). Show each
    project's open bugs and feature requests as work items, with filters and links back.
    - *Tracker projects and custom projects.* A project created from a tracker ("New project from GitHub /
      Plan.io": pick the Plan.io project or GitHub repository) takes that tracker project's name, and keeps
      following it: a rename on the tracker renames the project in projAI, and the name can't be edited in projAI
      (the dialog says to rename it on the tracker). Its tracker identifier (e.g. the Plan.io project identifier or
      `owner/repo`) shows next to the name. Custom projects stay as today: named by you, with or without trackers.
      Linking a tracker to an existing custom project offers to adopt the tracker's name, turning it into a
      tracker project; unlinking the tracker turns it back into a custom project with its last name. If a project
      has several trackers, the one it was created from (or that you choose) provides the name. The sidebar marks
      tracker projects with the tracker's icon.
    - *You choose which tracker projects appear.* Connecting a tracker account (e.g. a Plan.io API key) does not
      add every project it can see: a picker lists them (searchable, with their parents) and only the ones you pick
      become projAI projects. Projects you later gain access to are not added on their own. A tracker project can
      be removed from projAI (or hidden) without touching the tracker, and picked again later.
    - *GitHub: a repository or a Projects board, your choice per project.* The picker lists both. A repository
      project is named `owner/repo` (or the repository name) and its work items are that repository's issues. A
      GitHub Projects board project is named after the board and its work items are the board's items, which can
      come from several repositories (each shown with its repository), plus the board's draft items; the board's
      Status field is the item status. Boards need GitHub's GraphQL API and a token with read access to projects
      (`read:project`); repositories work with the REST API or `gh`.
    - *Plan.io subprojects* are projects of their own: each one you pick becomes its own projAI project, shown with
      its parent's name for context (e.g. "Power board · Hardware"), not merged into the parent.
    - *Associate sessions with work items.* Any session, including ones already running or finished, can be
      associated with a bug or issue: from the session's ⋯ menu ("Associate with work item…": search the project's
      work items, or paste an issue URL or `#123`), or from the work item ("Associate session…"). A session can be
      associated with several work items (one fix closing two bugs); the first is its main one, which time and
      status changes go to later, and you can change which is main. Associations show both ways: work-item chips in
      the session header and on session rows, and the sessions list on each work item. Removing an association never
      changes the tracker. This only needs read access, so it comes with this stage, before anything writes back.
    - *Associate repository instances with work items.* A bug or feature request can also be tied to where it
      lives: "this bug reproduces on the lab-server checkout", "this feature is being built in the laptop's
      instance". From an instance's ⋯ menu on the project page ("Associate with work item…") or from the work item
      ("Associate repository instance…"), with an optional short note (e.g. "reproduces here", "deployed build").
      The association records the instance's branch at that moment and shows its current branch and sync status
      next to it, so you can see if the checkout has moved on. The instance card shows chips for its work items,
      and each work item lists its instances with computer, path, branch and status. Instances whose sessions are
      associated with the item are listed too, marked "via session". Folders get the same once they exist.
    - *The project's own work items.* For a project without a tracker (or a bug nobody filed yet), add a work item
      in projAI itself: title, description, kind (bug, feature, task), status. It can be associated with sessions
      like any other, and later moved to a tracker ("File on GitHub / Plan.io"), keeping its sessions.
    - *Quick capture from a session.* "This is a bug" on a session (or on a message in it) creates a project work
      item prefilled from that context and associates the two in one step.
12. **Work items drive sessions (done, except a branch per item).** What's built:
    - *Writes to trackers* (each one reviewed or approved first): GitHub comments, open/closed, and a Projects
      board's Status field (GraphQL); Plan.io notes, status (`/issue_statuses.json`) and time entries with an
      activity. The project's own items keep comments in their description and time in projAI. Each tracker has a
      workflow (`ProjectTracker.workflow`: the "in progress" and "done" statuses, time activity, rounding), guessed
      from status names until you save it (the gear on the tracker chip).
    - *Start a session on it* (work item ⋯ menu): the New session dialog picks an associated location, or an
      instance of the tracker's GitHub repository, prefills the first message (`workItemPrompt`), offers the "in
      progress" status, names the session after the item and associates it as the main item.
    - *Post an update / wrap up* (`ReportDialog`): a comment drafted from the agent's last reply, a status change
      (the workflow's suggestion preselected), and time; "Mark complete" on a session with a work item opens it as
      the wrap-up. Nothing is sent until you press the button; each part reports its own outcome.
    - *Time*: `sessionTime` (contracts) from the transcript's timestamps: the agent from each message to its turn's
      end, you from a turn's end to your next message (each gap capped at 15 minutes); `workItems.time` sums the
      sessions an item is the main item of, per session and day, against what was logged (`time_logs`). Plan.io
      gets time entries; GitHub, which has no time tracking, gets the time in the comment.
    - *Agent tools and skill (Claude)*: sessions with a work item get an in-process MCP server "projai" in hostd
      (`read_work_item`, `comment_on_work_item`, `set_work_item_status`, `log_time_on_work_item`), switched on or
      off mid-session with `setMcpServers` as associations change. Each call goes hostd → hub (`workItem.tool`, a
      hostd-to-hub request) and acts on the session's main item; reads are allowed, writes go through projAI's
      permission prompt showing the exact text. A local Claude Code plugin (`~/.projai/claude-plugin`, skill
      `work-item`, invoked as `/projai:work-item`) tells Claude how to use them.
    - *Triage*: filters for assignee and "being worked on / no sessions yet", with each session's status on its chip.
    A branch per item is now done by worktrees (stage 17). Not yet: the tools for ACP agents (they
    need a stdio MCP server), and the time entry's own comment field separate from the comment.
    Original plan: the loop from "someone filed a bug" to "it's fixed and the tracker says so",
    without leaving projAI. Built in steps, each useful on its own:
    1. *Start from a work item.* A "Start session" button on any work item opens the New session dialog with the
       location chosen for it (an instance associated with the item if there is one, otherwise an instance of the
       repository its tracker belongs to, on the computer you pick) and the
       first message prefilled from the item: title, description, labels, recent comments and its link. You can
       edit the message before it goes out.
    2. *Keep the link.* A session started from a work item is associated with it (as in stage 11), with that item
       as its main one. One work item can have several sessions (a first attempt, a follow-up).
    3. *A branch per work item* (done, stage 17). A session started from an item can get its own branch and
       worktree, named from the item (e.g. `fix/123-login-timeout`), so parallel work on different items doesn't
       collide.
    4. *Report back.* From the session, post a comment to the item: a summary of what changed (written by the
       agent, which you review before posting), plus links to the commit or pull request. For GitHub, a PR made
       from the session says `Fixes #123`. For Plan.io, a note on the issue (Redmine journal).
    5. *Status follows the work.* Optionally move the item along as you work: "In progress" when its first session
       starts, and "Resolved" (or closing the GitHub issue) when you mark the session complete. Always shown as a
       suggestion you confirm, never automatic by default; which statuses map to these steps is set per tracker,
       since every Plan.io project has its own workflow.
    6. *Triage view.* A project's work items in one list across its trackers: filter by tracker, status, label and
       assignee; see which items have sessions and how they're going; start several sessions on different items in
       parallel and watch them from the sidebar (or your phone).
    7. *Time tracking.* projAI measures the time spent on each work item from its sessions: time the agent was
       working (turn durations) and time you were active in the session, kept separately so neither is inflated.
       The work item shows the total per session and per day. Plan.io gets it as time entries (Redmine
       `time_entries`: hours, activity, a comment, the date), which you confirm before they're logged, with the
       activity and rounding set per tracker. GitHub has no time tracking, so there the total goes into the
       summary comment instead.
    8. *A work-item skill for the agents.* The agents themselves can read and update the item they are working on,
       through tools projAI provides plus a skill that says how to use them:
       - **Tools** (an MCP server projAI attaches to sessions started from a work item): read the work item and its
         comments, post a comment, change its status, log time, and close it. They act only on the session's own
         work item. Tracker API keys stay on the hub: hostd serves the tools to the agent (in-process for Claude
         through the Agent SDK's `mcpServers` option, as a stdio MCP server for ACP agents via `session/new`'s
         `mcpServers`) and forwards each call to the hub, which talks to GitHub or Plan.io.
       - **Approval:** every tool that writes to the tracker goes through projAI's normal permission prompt (so it
         reaches your phone too), showing exactly what will be posted, changed or logged; reading is allowed
         without asking.
       - **Skill:** a Claude Code skill (a `SKILL.md` projAI installs for these sessions) and the equivalent first
         instructions for other agents: read the item before starting, comment when the approach changes or work
         is blocked, log time at the end of a work session, and when done post a summary with links, then propose
         resolving or closing the item. It can also be invoked by hand, e.g. `/work-item done` or
         `/work-item log 1.5h`.
       - Marking the session complete in projAI offers the same wrap-up (summary, time, status) if the agent
         hasn't done it.

    Open questions for this stage: when a session has several work items, should time be split between them or go
    only to the main one; should a status change ever happen without asking; should comments be posted as
    you or marked as written by an agent; should time be logged per session, per day, or only when you ask; and
    should the work-item tools be offered in sessions not started from a work item (picking an item first).

Project console:

13. **Detected files (artifacts) with open links (done, except per-project rules and plugin-contributed
    rules).** What's built:
    - *Rules* (`packages/contracts/src/artifacts.ts`): globs, members (files of the same artifact in its folder),
      an optional check of the first 512 bytes, a preview command, an agent-text command and an "open with"
      command, with placeholders `{file} {dir} {stem} {target} {out}`. Built in: KiCad project / schematic / board
      (previews and netlists through `kicad-cli`), Altium project / schematic / board, Eagle schematic / board
      (`<eagle` check), LTspice (`Version 4` check) and OrCAD. Earlier rules claim files first, so a KiCad
      project is one artifact, not one per sheet. Settings → Files turns built-ins on or off and edits your own
      (`artifacts.setRules`, stored in the hub's settings table).
    - *Scanning* in hostd (`artifacts.scan`): the same file listing as @-mentions (git-tracked and untracked, or a
      bounded walk for folders); only paths, sizes and times reach the hub. The hub rescans every location 3 s
      after start and every 10 minutes, when a location is added, when rules change, and on Rescan.
    - *Files section* on the project page: every artifact across locations and computers, with its location and
      computer, Preview and Open.
    - *Preview* (`artifacts.preview`): hostd runs the rule's command into a temporary folder on the computer that
      holds the file and returns SVG/PNG/JPEG; the hub caches them by modification time under
      `<dataDir>/previews` and serves them at `/api/previews/...` with a sandboxing CSP (paired devices need their
      cookie), so it works on the phone. Several sheets show as tabs. A missing tool says "kicad-cli isn't
      installed on this computer".
    - *Open* (`artifacts.open`, local only): files on this computer open in place (the rule's command or the
      system default: `open`, `start`, `xdg-open`). Files on another computer are copied, with their whole folder,
      into `<dataDir>/copies/<computer>/...` through hostd (`fs.readTree`) with a manifest of hashes; the list shows
      a "local copy" badge. *Send back* (`artifacts.sendBack`) writes only the files you changed and refuses, unless
      forced, when the original changed meanwhile; *Discard copy* removes it.
    - *Agents:* @-mentioning a file a rule has an agent-text command for (a KiCad schematic) gives the agent the
      export (a netlist) instead of the file; if the tool is missing, the file goes as before.
    Not yet: per-project rules, rules contributed by plugins, artifacts in the sidebar, and comparing a copy against
    the original in a diff tool (stage 15). Tested with a fake `kicad-cli`; the copy path for other computers with a
    stand-in host connection (no SSH here).
    Original plan: projAI notices that certain files are present in a project's
    locations, such as a schematic, and offers a link that opens them. In steps:
    1. *Detection rules.* A rule names a kind of file and how to recognize it: glob patterns (e.g. KiCad
       `*.kicad_sch` / `*.kicad_pro`, Altium `*.SchDoc` / `*.PrjPcb`, Eagle `*.sch`, LTspice `*.asc`), optionally
       a check of the first bytes, and an icon. projAI ships rules for common schematic and PCB formats; you can
       add your own, globally or per project. Multi-file formats are grouped: a KiCad project is one artifact
       (its `.kicad_pro`), not one per sheet.
    2. *Scanning on the computer that holds the files.* hostd scans each location (git-tracked and untracked files
       for repository instances, a bounded walk for folders, skipping build and dependency directories), caches the
       result, and rescans along with the status polling or on demand. Only paths and sizes reach the hub; files
       stay where they are.
    3. *Where they show.* Each location lists its artifacts ("Schematic: power-board.kicad_pro") with an Open link,
       and the project page has a Files section gathering them across all locations and computers.
    4. *Opening.* Per kind, the ways that make sense:
       - **Open on this computer** with the default app (or one set per rule). Local files open in place. Files
         on another computer are first copied (scp, the whole project for multi-file formats) into a local working
         copy, clearly labelled as a copy; sending changes back is a separate, explicit step that warns if the
         original changed meanwhile.
       - **Preview in projAI:** where the format's tool has a command-line export, render on the computer that
         holds the files (e.g. `kicad-cli sch export svg` / `pdf`) and show the result in the browser, so it works
         on the phone too. Previews refresh when the file changes.
       - **Open folder / VS Code / shell** at the artifact, using the existing actions.

       Launching programs stays local-only (`LOCAL_ONLY_METHODS`); previews are available to paired devices.
    5. *Agents know about them.* A session's context can include the location's artifacts, so you can mention a
       schematic and the agent gets an exported netlist or BOM rather than an unreadable file.

    This may be built as a new plugin capability (rules, scanners and openers contributed by plugins), since the
    useful set depends on your tools.

    Open questions: which formats and tools you use (KiCad, Altium, Eagle, OrCAD, LTspice, others); whether
    editing a remote schematic through a local copy is wanted, or opening it on the computer that holds it (which
    needs a desktop session there, e.g. remote desktop); and whether artifacts should also appear in the sidebar.

Working across computers:

14. **Sessions across several locations (built, then removed).** Removed when sessions moved to the agents' own apps:
    Claude's desktop app keeps its own folder list, which projAI can't change (no tool removes a folder, and the CLI
    can't add one mid-session), so the two lists drifted apart. A session now works in its one location; the history
    reader still recognizes the old location tools. What had been built (with the in-app sessions):
    - `Session.locations`: other repository instances or folders of the project, chosen when the session starts
      ("Also work in" in the New session dialog) or later (session menu → Locations, or the header's location chips).
      Changing them between turns ends a running agent, which resumes with them at the next message; the transcript
      records the change. Removing a location from the project drops it from its sessions.
    - *Same computer:* extra working directories: the Agent SDK's `additionalDirectories` for Claude, ACP's
      `additionalDirectories` where the agent advertises `sessionCapabilities.additionalDirectories`.
    - *What the agent is told* (`locationContext` in contracts): each location's label, path and computer, appended
      to Claude's system prompt (the `claude_code` preset is kept), or ACP's `systemPrompt` where supported, otherwise
      sent along with the next message as a `<projai-locations>` block.
    - *Other computers (Claude):* an in-process MCP server `projai_locations` in hostd (`locationTools.ts`):
      `list_files`, `read_file`, `search_files` (run without asking), `write_file`, `edit_file`, `run_command` (asked
      through projAI's permission prompt, titled e.g. "Edit routes.ts in api on lab-server", edits shown as diffs).
      Each call goes hostd → hub (`location.tool`) → hostd on the other computer (`locationFiles.ts`), over the SSH
      links the hub already has; paths may not leave the location. ACP agents can only add same-computer locations
      until they get a stdio MCP server (as with the work-item tools).
    - *@-mentions:* `@label:path` names a file in another location (the composer completes labels and searches every
      location); same-computer ones are read by absolute path, other computers' ones are read there and sent along.
    - Labels (`locationLabels`): the location's name, with the computer added where two share one.
    - The project page's session rows list all of a session's locations; rewind restores code in the main location
      only, which the rewind dialog says.
    Not yet: location tools for ACP agents, and showing a session under each location in a per-location list (sessions
    are listed per project). Tested with the scripted ACP agent (same computer) and a stand-in connection for the other
    computer (no ssh in the build container); real Claude wasn't run.
    Original plan: a session has a main location, where its agent runs, and can add others
    from the same project (repository instances or folders), on the same computer or other ones, e.g. frontend on
    the laptop and backend on the lab server.
    - *Same computer:* passed to the agent as extra working directories (the Agent SDK's `additionalDirectories`
      for Claude; ACP's `additionalDirectories` for agents that support it, otherwise listed in the first message).
    - *Other computers:* the agent gets projAI tools for them (an MCP server, as in stage 12) to read, search,
      edit files and run commands there. Each call goes from hostd on the agent's computer, through the hub, to
      hostd on the other computer; nothing new is opened between computers, and the SSH links the hub already has
      are used. Edits and commands there go through the same permission prompts, labelled with the computer
      (e.g. "Edit api/routes.ts on lab-server").
    - The session header lists all its locations with their computers; tool cards and diffs say which computer and
      location they touched; @-mentions can pick files from any of the session's locations; and the session shows
      on each location's list. Locations can be added or removed while the session is stopped (or between turns).
    - Rewind of code covers the main location only (Claude's file checkpoints live there), which the rewind dialog
      says when a session has others.

15. **Open and compare, don't edit (done).** What's built:
    - *Diff tool* (Settings → General, `HubSettings.diffTool`): presets for Beyond Compare, Meld, WinMerge, KDiff3 and
      VS Code (files only), or your own command with `{left} {right} {leftLabel} {rightLabel}`; "Automatic" uses
      the first preset found on PATH. It runs on the computer running projAI (`compare.*` are local-only).
    - *A session's changes* (Details panel → Changes): the main location's commit is recorded when the session
      starts (`Session.baseRevision`); hostd lists what changed since (`vcs.changes`, untracked included, commits made
      during the session too). Compare one file (its version at the start, from `vcs.show`, against now: the real
      file on this computer) or all of them (two folders with just the changed files). Sessions from before this, or
      without a recorded commit, compare against the last commit.
    - *Two instances of a repository* (the compare button on a repository with several instances): whole folders
      or one file; instances on this computer in place, others copied here (`fs.readFiles`, git-listed files, at most
      200 MB).
    - *An artifact's local copy against its original* (the compare button on a local copy).
    - Copies go in `<dataDir>/compare/<run>/`, folders named after their location and computer, removed after a
      day; the diff tool's titles say what each side is ("api/src/a.ts (at abc1234) on lab-server"). Edits to those
      copies aren't sent back. (`CompareService` in the hub, `compare.ts` in hostd and contracts.)
    Tested with a stand-in diff tool that records what it was given, and a stand-in for the other computer.
    Original plan: projAI never edits files itself: you open them in VS Code (Remote - SSH for
    other computers, as today) or compare them in a diff tool you choose: Beyond Compare (`bcompare`), Meld,
    WinMerge, `code --diff`, or any command with `{left}` / `{right}` placeholders, set per computer you run projAI
    on. Compare actions:
    - *Two instances of a repository* (stage 9), whole folders or one file, e.g. the laptop's checkout against the
      lab server's.
    - *A session's changes:* a file the agent edited against its version before the session (or the last commit).
    - *An artifact's local copy against the original* before sending changes back (stage 13).
    Files on other computers are first copied (scp) into a temporary folder, labelled with their computer and path,
    and changes made in the diff tool to those copies are not sent back automatically. Launching the diff tool is
    local-only, like opening VS Code.

Version control beyond git:

16. **A version-control layer (done).** Everything projAI does with checkouts goes through one interface in hostd,
    `Vcs` in `apps/hostd/src/vcs/types.ts`, with git in `vcs/git.ts` and the list of systems in `vcs/index.ts`, so the
    hub and UI don't care which system a location uses:
    - *detect* (is a folder in a checkout, and which; `vcs.detect`, used when a location is added) and the root
      *marker* (`.git`) that folder listings use to flag checkouts (`DirEntry.vcs`);
    - *status* (`vcs.status`, `VcsStatus`): branch (or a path in the repository), revision, changed files,
      ahead/behind where they apply, the remote for display and the *identity* that groups instances into a
      repository (git: the normalized remote). The hub stores both on the instance (`Repo.remoteUrl`,
      `Repo.identity`; `repositoryKey` in contracts);
    - *the file list* (@-mentions, Files, Compare's folders);
    - *changes since a revision* and *a file at a revision* (`vcs.changes`, `vcs.show`: session Changes and Compare);
    - *a separate checkout* (`vcs.checkoutAdd/State/Remove`: git worktrees, stage 17).
    `Repo.kind` is a `VcsKind` (`"git"` today) or `"folder"`, detected when an instance is added; the hub and UI ask
    `isVersioned(repo)` rather than `kind === "git"`, and name things with `VCS_INFO` ("commit", "worktree", which
    SVN will call "revision" and "checkout"). Sessions record `Session.baseRevision`. hostd methods carry the
    system (`vcs: "git"`), so nothing is re-detected per call. Signing in to GitHub (`git.sshCheck`) stays git-only.
    Tested through the interface alone in `apps/hostd/test/vcs.test.ts`, which SVN will copy.

17. **Worktrees (done).** A session or a work item can get its own checkout, so several sessions in one repository
    instance can work on different branches at once. They replace the work-item workspaces (fresh clones) built
    after stage 14; see [Worktrees and session logs](#worktrees-and-session-logs). For SVN (stage 18) a "worktree"
    will simply be another checkout, behind stage 16's layer.

18. **SVN (done).** Subversion checkouts are repository instances like git ones, through stage 16's layer:
    `apps/hostd/src/vcs/svn.ts` implements `Vcs` with the `svn` command on each computer (`--xml` output, read by the
    pure parsers in contracts `svn.ts`, so hostd needs no library), always `--non-interactive`.
    - *Adding:* a checkout is detected (`svn info`) and joins the project with `kind: "svn"`. Its identity is the
      repository's UUID (`svn:<uuid>`), so checkouts of the same repository group together whatever URL they use;
      the remote shown is the repository's root URL, and its name comes from that.
    - *Status:* the "branch" is the checkout's path in the repository (`trunk`, `branches/foo`, any layout). The
      revision is the highest in the working copy (`svnversion`, since folders lag behind their files after a commit;
      `svn info` if it's missing). Uncommitted changes come from `svn status` (externals ignored). There's no "ahead"
      (no local commits); "behind" comes from asking the server on the fetch interval (`svn info` of the URL, then
      `svn log` of the revisions we don't have) and is forgotten once you update.
    - *Session changes and Compare:* the session's start revision (`Session.baseRevision`), `svn diff --summarize -r N`
      (committed since, plus local changes) and `svn status` for new files and folders; a file at a revision from
      `svn cat -r N`.
    - *Worktrees* are other checkouts (`svn checkout` of the branch's URL), next to the instance like git's. A branch
      that already exists is checked out (the name as a path, `branches/foo`, or under `branches/`, with "/" in the
      name made "-": `fix/123-crash` → `branches/fix-123-crash`). A missing one would be a commit on the server
      (`svn copy` of the checkout's URL at its revision), seen by everyone, so projAI asks first: hostd refuses without
      `serverBranch`, `worktrees.create` reports `needsServerBranch` with the URL, and the UI confirms and tries again.
      Removing one deletes the checkout's folder (only a checkout's top folder, and with uncommitted changes only once
      you agree); the branch stays on the server.
    - *Agents* work in SVN checkouts as they are and run `svn` like any command (an agent's `svn commit` goes to the
      server, so it goes through the agent's permission prompts as usual); Claude's rewind uses its own checkpoints.
    - *Signing in* is svn's own: `svn+ssh://` uses the computer's SSH keys (as git does), `https://` the credentials
      svn has cached (`~/.subversion/auth`), set up once on each computer by running `svn` there. projAI stores none.
19. **Sessions in the agents' own apps (in progress, branch `big-change`).** projAI stops driving agents and opens
    them instead: Claude's desktop app or CLI, Grok/Gemini/OpenCode CLIs, followed through the `projai` Claude plugin
    (see "Sessions in the agents' own apps"). Done: the plugin (skills, hooks, MCP tools), opening, claiming and adopting
    sessions, status and push from hooks, logs from Claude's history, the session page, Settings. Not yet: checking the
    desktop app's `continue` link and plugin behaviour with the real app; Grok hooks/MCP.
    - *Computers* need `svn` on PATH (Linux/macOS packages; on Windows the command-line tools from TortoiseSVN's
      installer, or SlikSVN). Without it, SVN checkouts there aren't recognized and calls say svn isn't installed.
    Tested against real repositories made with `svnadmin create` over `file://` (`apps/hostd/test/vcs.test.ts`,
    `apps/hub/test/svn.e2e.test.ts`; both skip where svn isn't installed) and the parsers in `svn.test.ts`.
    Not yet: showing externals (`svn:externals`), updating or committing from projAI (agents or your own tools do
    that), and installing svn from Settings → Agents.

## Worktrees and session logs

Roadmap 17. A worktree is a separate checkout of a repository instance on its own branch, made with
`git worktree add` on the computer that holds the instance: instant, no download, sharing the instance's history.

- **Create:** New session → "In a new worktree" (git locations; the branch defaults to `session/<yyyymmddhhmm>`, or
  the item's branch when started from a work item), or a work item's ⋯ → Create worktrees… (a computer, a branch,
  `fix/123-…` for bugs and `feature/123-…` otherwise, and the project's instances on that computer), which
  then opens the New session dialog in the first one. hostd
  (`vcs.checkoutAdd`, git's in `vcs/git.ts`) checks out the branch if it exists locally, else tracks it from `origin`, else
  creates it. The folder is `<instance>.worktrees/<branch>` next to the instance, or
  `<worktreeRoot>/<project>/<branch>/<instance>` when Settings → General → Worktrees sets a root (`worktreePath` in
  contracts `worktrees.ts`). A worktree of a worktree is made from the original instance.
- **In the project:** each worktree is an instance of the same repository with `Repo.worktreeOf` pointing at its
  parent (shown with a "worktree" chip on the project page, and in the session's Details panel with its branch and
  parent), associated with the work item if it came from one. `WorktreeService` on the hub does the bookkeeping.
- **Remove** (the instance's remove button, the Details panel, or a work item's ⋯ → Done): refused while a session in
  it is working; `vcs.checkoutState` counts uncommitted files and commits on no remote, and if there are any you're
  asked before it goes ahead (`force`). Its sessions are completed (their logs saved, below), then
  `git worktree remove` runs; the branch stays, and the instance is kept archived (`Repo.archived`) for its sessions.
- **A work item is done** (⋯ → Done: save logs, remove worktrees…, or the "Done with it" checkbox in Post an update /
  Wrap up, preselected when the item moves to a closed status): every session linked to it gets its log saved, and its
  worktrees are removed; ones with unsaved work are listed, and removed only if you confirm.

**Session logs.** Sessions linked to a work item keep a log, for later reference, without filling up the computers
where the work happens: logs are written only on the computer running the hub, never on the agents' computers.
`LogService` (`logService.ts`) saves one when such a session is completed or deleted, when its worktree is removed,
or when its item is finished (saving again replaces it). Each is the transcript as Markdown (`transcriptMarkdown`:
your messages, the replies, the tools used, plans, approvals; no thinking), gzip-compressed (Markdown shrinks to about a
third), in `<dataDir>/logs/<project>/<item>/`, listed in the `session_logs` table and the snapshot
(`sessionLogs`). Settings → Logs sets the limits (`HubSettings.logs`: at most 200 MB by default, and optionally a
number of days); when they're exceeded the oldest logs are dropped first. Logs can be downloaded
(`/api/logs/<id>`, plain Markdown; paired devices need their cookie) or deleted there, and from the work item in the
Details panel. Claude Code's own transcripts (`~/.claude/projects` on each computer) are Claude's, not projAI's, and
aren't touched.

Tested end to end with bare repositories on disk standing in for remotes (`apps/hub/test/worktrees.e2e.test.ts`) and
for the limits (`apps/hub/test/logLimits.test.ts`). Remote computers use the same hostd calls over ssh, which can't
be run in the cloud container.

## Starting from a work item: research and plan first

A session started from a work item (its ⋯ → Start a session, or after Create worktrees…) begins one of three
ways, chosen in the New session dialog with the default in Settings → General (`HubSettings.workItemStart`):

- **Research and plan** (default): the first message (`workItemPrompt(item, "plan")`) asks the agent to research the
  item and the code, triage it (clear? reproducible? affected areas, likely cause, severity, questions) and propose a
  plan, changing nothing (no edits, no state-changing commands, commits or tracker posts) until you approve. The agent
  is also put in its planning mode (`planningMode`): Claude's plan mode, which can't edit, and whose "plan is ready"
  approval lets it start; ACP agents get a mode named for planning or read-only/ask if they offer one. The tracker
  status isn't moved to "in progress" by default.
- **Start working**: the earlier behaviour ("Please work on this …"), with the "in progress" move offered.
- **Don't send anything**: the session waits for your first message.

## Issue pages

Since the conversation lives in the agent's app, the session page had room to spare, and most of what it showed
belongs to the issue rather than one session (time, worktrees, reports). So an issue has a page
(`/issues/<key>`, `IssueView`), and clicking a session that has an issue opens its **main issue's page with that
session selected** (`?session=<id>`; the session route redirects, so notifications and every list work unchanged):

- **The issue:** title, status, tracker, kind, assignee, labels and description, current from the tracker
  (`workItems.get`; when it can't be reached, the copy the associations keep, with a note). Its ⋯ menu
  (`IssueActionsMenu`, also on the project page's issue rows): start a session, worktrees, post an update, time,
  associations, close or delete the project's own.
- **Sessions:** every session associated with it (pinned, open, then completed), each with its location, computer,
  time and status. The selected one shows what it is doing and its Open/Continue button, and its Details panel
  (where it runs, changes, worktree, session info) is on the right. A session whose main issue is another one says so.
- **Time** (agent and you, per day, logged) and **worktrees and locations** associated with the issue.

Sessions without an issue keep the session page, with "Link to an issue". Not yet: the tracker's comments (only the
description is fetched).

## The sidebar: active issues, then projects

The sidebar has two sections, each folding up (`HubSettings.sidebar.collapsed`, so every device shows the same):

- **Issues**: every project's issues that have sessions not completed, each with those sessions under it, then the
  active sessions without an issue under "No issue" (`activeIssues` in contracts). A session is listed under its main
  issue only; issues with a session waiting for you (a permission prompt) come first, marked with an amber dot. An
  issue opens its page, a session its issue's page with it selected. Folded up, the header shows the amber dot when
  an agent is waiting for you. Completed sessions are on their issue's and project's pages.
- **Projects**: the project tree below (groups, projects, their instances and folders). A project is where you find
  work items and associate them with sessions and instances; its page lists all its sessions, completed ones too.

## Project groups in the sidebar

Projects can be put in named groups (the sidebar's + → New group, or a project's ⋯ → Move to group), shown first,
then the projects without a group. Groups and projects fold up with their chevrons; the state is stored on the hub
(`ProjectGroup.collapsed`, `Project.collapsed`), so the desktop and a paired phone show the same sidebar. Deleting a group
keeps its projects. Projects also move by dragging their row onto a group (its header works when it's folded up) or onto
the "Drop here for no group" strip that appears while dragging (HTML drag and drop, so not on phones, where the ⋯ menu
does the same).

## Installing agents

"Not installed" agents have an Install button (New session dialog, Settings → Agents) that installs them on that
computer without admin rights (`agents.install` → hostd `install.ts`; the commands are `installCommand` in contracts):

- Claude Code and Grok Build: the vendor's installer, `curl -fsSL https://claude.ai/install.sh | bash` (or
  `https://x.ai/cli/install.sh`; wget if there's no curl) on Linux and macOS, `irm https://claude.ai/install.ps1 | iex`
  (or `https://x.ai/cli/install.ps1`) in PowerShell on Windows.
- Gemini CLI and OpenCode: npm, with the npm that comes with hostd's Node, into `~/.projai/npm`.
- `PROJAI_INSTALL_<AGENT>` on a computer replaces the command (a mirror, an internal package; tests use it).
- Signing in is still done once on that computer (`AGENTS[kind].signIn` is shown after installing).

hostd usually runs from a non-interactive `ssh` command, whose PATH lacks what installers add. At start (and after an
install) it appends your login shell's PATH (`$SHELL -lc`) or, on Windows, the user and system PATH from the
registry, plus `~/.local/bin`, `~/.projai/npm(/bin)`, `%APPDATA%\npm` and the like, so agents installed for your user
are found and can find their own tools.

Stopping an agent frees its session at once (hostd forgets the process before it has exited and doesn't report a
deliberate stop), so it can resume right away.

## Skill directories

Settings → Skills lists folders of agent skills (each skill a folder with a `SKILL.md` whose front matter has `name`
and `description`, or a folder that is itself one skill) on any computer (`HubSettings.skillDirs`). Every session
gets them, in every project and with every agent:

- The hub reads them on the computers that hold them (hostd `skills.read`, files up to 1 MB, 8 MB in all; skills
  with a name already taken are left out and noted) into one bundle, cached for 20 s (`SkillService` in `skills.ts`).
- `agent.start` carries the bundle; hostd installs it once per content hash in `~/.projai/skills/<hash>/`, laid out
  as a Claude Code plugin (`.claude-plugin/plugin.json` named `projai-skills`, plus `skills/`).
- Claude loads it with the Agent SDK's `plugins` option (next to the work-item plugin), so the skills work as
  native skills (`/projai-skills:<name>` by hand). ACP agents have no common skill mechanism: they're told each
  skill's name, description and SKILL.md path on their computer (`skillsContext`)
  (system prompt where supported, else with the next message), and read it with their own tools.
- A directory that can't be read (computer offline, folder gone) is noted in the session's transcript.

## Signing in to GitHub

GitHub's API (issues, comments, Projects boards) accepts only tokens, never SSH keys; SSH keys are for git. So:

- **Tracker accounts** can use the GitHub CLI instead of a pasted token (`TrackerAccount.auth: "gh-cli"`). The hub
  runs `gh auth token --hostname <host>` when it needs a token (`apps/hub/src/ghCli.ts`; found on PATH or in the
  usual install places, since apps started from a dock lack your shell's PATH), keeps it in memory for five minutes,
  and stores nothing. `gh auth login` can also create and upload an SSH key for git.
- **Git over SSH** already uses each computer's own `ssh` and keys, since projAI runs the system `git` there.
  Settings → Computers checks it per computer (`hosts.checkGitSsh` → hostd `git.sshCheck`, `ssh -T git@github.com`
  with `BatchMode=yes`; read by `parseSshCheck` in contracts): the GitHub user the key belongs to, or what to fix
  (no key on the account, a passphrase without ssh-agent, an unknown host key), and the instances on that computer
  whose remote is HTTPS (they use a credential helper, not the key), with the `git remote set-url` to switch.

Covered by unit tests of the helpers (contracts `githubAuth.test.ts`); the end-to-end test with a fake `gh` and `ssh` was removed
(its temporary repositories made git ask for your GitHub password).

## Known limitations

- Remote hosts need Node.js on the non-interactive `PATH` (nvm users: make sure `ssh host node --version` works).
- "Open in shell" for Windows remote hosts assumes OpenSSH's default `cmd.exe` shell.
- SSH hosts have only been exercised through unit tests so far; the build container has no SSH client.
- Agent processes stop when the hub stops or the SSH link drops; the session is then resumable, not still running.
  The background service keeps the hub (and local agents) running when the desktop window is closed.
- The background service is Linux-only so far and could not be exercised in the build container (no systemd);
  the generated unit file is unit-tested.
- Verified against real CLIs in the build container only up to the model call (no credentials or model network
  access there): Gemini CLI 0.70 (handshake, then a clear sign-in error), OpenCode 1.19.6 (session created, prompt
  sent), Claude Code 2.1.332 via the Agent SDK (full turns incl. permission prompt and edit). Grok Build has not been run.
