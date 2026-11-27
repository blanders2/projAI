# projAI

Desktop app for managing coding-agent sessions (Claude Code, OpenCode, Gemini CLI, Grok Build) organized by
project. A project groups git repositories that can live on any machine, local or Linux/Windows over SSH. Layout
and stack follow T3 Code (https://github.com/pingdotgg/t3code), but this is a fresh codebase in **plain
TypeScript. Do not introduce Effect.**

Read `docs/ARCHITECTURE.md` for the design and roadmap. Current state: milestones 1 and 2 are done: hosts,
projects, repos with live git status, open in VS Code / shell, Electron shell, plugin slots, agent sessions over
ACP (Agent Client Protocol), and phone access (paired devices over Tailscale, background service, phone layout,
push notifications for approvals).

## Vocabulary

Use these terms (full table, relationships and open questions in `docs/ARCHITECTURE.md#vocabulary`):
**Computer** (code: `Host`), **Project** (repository instances across computers, folders, sessions, later
trackers), **Repository** (a codebase, by git remote), **Repository instance** (code: `Repo`; a repository on one
computer at one path), **Folder** (a non-git directory in a project), **Location** (an instance or folder),
**Session** (an agent conversation in a main location, optionally also working in others; belongs to the project), **Tracker** (GitHub or Plan.io,
planned), **Work item** (a bug/feature request from a tracker) and **Artifact** (a detected file of a known kind,
e.g. a schematic, with open/preview links). Built: the vocabulary in the UI ("Computers") and repositories, which
are derived (not stored) by grouping a project's instances on their normalized git remote (`groupRepositories`,
`compareInstances` in contracts), and folders: a `Repo` with `kind: "folder"` (no git status; sessions, actions and
@-mentions work the same), and read-only trackers (roadmap 11): accounts in Settings → Trackers (secrets stay in the
hub DB, `TrackerStore` in `trackerStore.ts`, clients in `trackerClients.ts`, logic in `trackerService.ts`), tracker
projects that follow their tracker's name (`Project.nameTrackerId`), work items (`workItems.*`; tracker items are
fetched on demand, the project's own are in the snapshot) and associations (`workItemLinks` in the snapshot).
Work items drive sessions (roadmap 12): writes to trackers (comment, status, Plan.io time) always reviewed in a
dialog or approved in a permission prompt; per-tracker workflow; `sessionTime` in contracts; Claude's work-item tools
are an in-process MCP server in hostd (`workItemTools.ts`) whose calls go hostd → hub (`HubFromHostdMethods`,
`workItem.tool`). Tests use fake GitHub / Plan.io servers (`apps/hub/test/fixtures/fakeTrackers.ts`).
GitHub accounts can use the GitHub CLI's login instead of a token (`auth: "gh-cli"`, `ghCli.ts`, nothing stored), and
Settings → Computers checks git over SSH per computer (`hosts.checkGitSsh`); see "Signing in to GitHub" in the docs.
Artifacts (roadmap 13): rules in contracts (`artifacts.ts`, built-ins plus your own in Settings → Files), scanning and
rendering in hostd (`apps/hostd/src/artifacts.ts`), `ArtifactService` on the hub (previews cached in
`<dataDir>/previews`, served at `/api/previews` with a sandbox CSP; working copies of other computers' files in
`<dataDir>/copies` with a hash manifest, sent back only on request); tests use `fixtures/fake-kicad-cli.mjs`.
Sessions across several locations (roadmap 14): `Session.locations`, `sessions.setLocations`; same-computer ones are
extra directories, other computers' ones reach Claude through the `projai_locations` MCP server in hostd
(`locationTools.ts` → hub `location.tool` → hostd `locationFiles.ts` there); pure helpers in contracts `locations.ts`.
Worktrees (roadmap 17, replacing work-item workspaces): `git worktree add` per session or work item (`worktrees.*`,
hostd `vcs.checkout*`, `WorktreeService`, `Repo.worktreeOf`, `worktreePath` in contracts `worktrees.ts`); removed
worktrees keep their instance archived (`Repo.archived`: hidden from lists, polling and scans). Sessions linked to work
items keep a gzip Markdown log on the hub's computer only (`LogService`, `logs.*`, `/api/logs/<id>`), pruned oldest
first to `HubSettings.logs` (Settings → Logs). Skill directories (Settings → Skills, `HubSettings.skillDirs`): read on their computers by `SkillService`, installed per
agent computer by hostd `skills.ts` as a `projai-skills` plugin for Claude; ACP agents get `skillsContext` paths.
Agents can be installed from projAI on Linux, macOS and Windows computers (`agents.install`, hostd `install.ts`,
`installCommand` in contracts); hostd adds the login-shell/registry PATH and installer folders to its own PATH.
Sidebar: a Sessions section (active sessions of every project) above the Projects section; project groups
(`projectGroups.*`, `Project.groupId`) and folding of sections (`HubSettings.sidebar`), groups and projects (`collapsed`)
are kept on the hub, so every device shows the same sidebar.
Compare in your diff tool (roadmap 15): `CompareService` (hub), `compare.*` (local-only), `Session.baseRevision`,
`HubSettings.diffTool`, presets and placeholders in contracts `compare.ts`; tests use `fixtures/fake-diff.mjs`.
Version-control layer (roadmap 16): hostd talks to checkouts only through the `Vcs` interface (`apps/hostd/src/vcs/`,
git in `vcs/git.ts`; hostd methods `vcs.*` carry the `VcsKind`); `Repo.kind` is a `VcsKind` or `"folder"`, statuses are
`VcsStatus` (`revision`, `identity`), and the hub and UI use `isVersioned`, `repositoryKey` and `VCS_INFO` (contracts
`vcs.ts`) instead of checking for git. New systems are a `vcs/<kind>.ts` plus a `VcsKind`.
SVN (roadmap 18): `vcs/svn.ts` (the `svn` command, `--non-interactive`, `--xml` read by contracts `svn.ts`); identity
`svn:<uuid>`, branch = path in the repository, no "ahead"; a missing branch for a worktree is a server commit, made
only with `serverBranch` after the UI asks (`needsServerBranch` from `worktrees.create`, `createWorktrees.ts`).
Decided: projAI
never edits files itself (VS Code or a diff tool such as Beyond Compare instead); trackers attach to projects, and
instances and sessions can (optionally) be associated with their work items.

## Layout

```
packages/contracts   zod data model, RPC method tables, RPC peer, pure git/VS Code helpers (TS source, no build)
packages/plugin-api  types for UI plugins (TS source, no build)
apps/hostd           per-machine daemon, JSON-RPC over stdio, bundled to one file and copied to remote hosts;
                     runs agent CLIs as ACP clients (src/agents.ts, src/jsonrpc.ts) and Claude Code via the
                     Agent SDK (src/claude.ts)
apps/hub             server: node:sqlite store, host connections, repo status polling, SessionManager, WebSocket API;
                     remote access (frontend.ts listeners, deviceAuth.ts pairing, remoteAccess.ts, tailscale.ts),
                     background service (service.ts), Web Push (push.ts)
apps/web             React 19 + Vite + TanStack Router + Tailwind v4 + Base UI + zustand
apps/desktop         Electron: runs the hub in-process, frameless window (T3-style title bar)
plugins              UI plugins, one folder each; plugins/index.ts lists the enabled ones
```

## Commands

- `pnpm install`: Node >= 22.13 is required (enforced via `.npmrc` engine-strict)
- `pnpm build && pnpm start`: build everything and open the desktop app
- `pnpm start:web`: serve the built UI at http://127.0.0.1:4317 instead
- `pnpm dev`: hub with reload on :4317 plus the Vite UI on :5317
- `pnpm typecheck`: run before every commit
- `pnpm service:install` / `service:uninstall` / `service:status`: the hub as a systemd user service (Linux)
- `node scripts/icons.mjs`: renders the app icons (PWA, Apple touch, notifications, Linux menu, Electron window) from
  `apps/web/public/icon.svg` (needs Playwright with Chromium)
- `pnpm app:install` / `app:uninstall`: projAI in the Linux app menu (`scripts/app-entry.mjs`; the window's
  WM_CLASS `projai` (lowercase: Chromium lowercases it) is set in `apps/desktop/src/main.ts` and must match
  `StartupWMClass`)
- CI (`.github/workflows/ci.yml`): typecheck, build and `pnpm test` on Ubuntu and Windows for every push. Results
  can't be read from the cloud container (no working `gh` login); ask the user for the run's log.
- `pnpm test`: vitest; end-to-end tests run a real hub and hostd against temp git repos, and drive a scripted ACP
  agent (`apps/hub/test/fixtures/fake-agent.mjs`, built on the official SDK) through every session feature
- Try the UI without real agents: start the hub with
  `PROJAI_AGENT_GEMINI="node $PWD/apps/hub/test/fixtures/fake-agent.mjs"` (absolute: agents start in the repo
  folder), then pick "Gemini CLI". Prompts: `use tool`,
  `wait`, `crash`, or anything else.

## Conventions

- **Contracts first.** Every hub or hostd method is declared in `packages/contracts/src/api.ts` (zod params and
  result) before it is implemented. Servers validate params against the table; clients get types from it.
- **The hub owns state and the UI renders the snapshot.** Mutations go through hub methods, and the hub pushes a
  fresh `snapshot` to every client. Transcripts are the one exception: they are too big for the snapshot, so the
  UI loads an open session's events and applies `sessionEvents` pushes (`useTranscript` in `apps/web/src/hub.ts`).
  Don't add other client-side caches of server state.
- **Agents: ACP, except Claude.** Gemini, OpenCode and Grok (and any new agent) run in ACP mode: add them in
  `packages/contracts/src/agents.ts` (command candidates plus an install hint). **Claude Code does not use ACP**, by
  the user's decision: hostd drives the user's installed `claude` through `@anthropic-ai/claude-agent-sdk`
  (`apps/hostd/src/claude.ts`, mapping in `claudeMap.ts`), translating SDK messages into the same `session/update`
  shapes, so the hub, transcript and UI stay agent-agnostic. Don't reintroduce `claude-agent-acp`. Keep raw updates
  in the transcript and teach `reduceTranscript` new update kinds; unknown kinds must be ignored, not errors.
- **Model/mode pickers are agent-neutral** (`SessionControls`): Claude fills them from the SDK, ACP agents from
  session modes and the `"model"` config option (`apps/hostd/src/acpControls.ts`). Agents report changes with a
  `controls_update` update, which the hub stores on the session instead of the transcript.
- **Usage and the queue live on the session, not the transcript** (`usage`, `queue`, `queuePaused`). Agents report
  context/cost as `usage_update` and limits as `rate_limit_update`; the hub stores them and doesn't record them.
  The queue only auto-sends after a normal turn end; never auto-send after a stop, failure or exit.
- **Steering (Claude only):** a message sent while a Claude session works goes straight in (`agent.steer`; Claude
  Code folds it into the running turn) and is recorded with `steered: true`; Alt+Enter or `queue: true` queues it
  instead. Stop interrupts with `cancelQueued` so unread steered messages die with the turn. Turns nobody prompted
  (Monitor events, background tasks, a steer that missed its turn) are reported as `agent.selfTurn`; the hub sets
  the session running/idle from them unless one of your prompts is in flight (`prompting`).
- **Real Claude calls cost the user's plan quota** (the container's account was at 92% of its 5-hour limit when
  usage display was built). Prefer the scripted `query` tests; ask before any real-Claude verification.
- **Claude-only features live in the Claude driver** (questions via `canUseTool("AskUserQuestion")`, info command
  output, rewind via file checkpoints and forked resumes). Every prompt carries a `messageId` and every
  `turn_end` a `checkpoint`; don't drop them. Rewind planning is the pure `planRewind` in contracts.
  Terminal sessions are imported with the SDK's `listSessions`/`getSessionMessages` (local files, no model calls),
  mapped by `historyEvents` in `claudeMap.ts`; keep it in step with the live mapping in `claude.ts`.
- **Subagents and tasks:** subagent messages arrive as `subagent_update` (wrapping a step) and Claude Code's task
  messages as `task_update`; the reducer attaches both to the parent tool card (`steps`, `task`). Effort is an
  optional `efforts`/`effort` pair on `SessionControls` (Claude: `applyFlagSettings`; ACP: `thought_level` option).
- **Settings** (gear, bottom left; `apps/web/src/SettingsView.tsx`) has sections General, Notifications, Computers,
  Agents, Trackers, Files, Skills, Logs and Remote access. Hub-wide preferences are `HubSettings` in the snapshot (`settings.update` to change; the
  hub stores them in its `settings` table). Add new preferences there rather than in browser storage, and add a
  section to `SECTIONS` for new configuration UI. Zustand selectors must not return a fresh `[]`/`{}` (use a shared
  constant), or React re-renders forever.
- **Session Details panel** (`apps/web/src/session/DetailsPanel.tsx`): the collapsible column right of the transcript
  (a drawer on phones) with project, where it runs, other locations, work items, worktree and session info. New
  per-session features go in as a section in `DETAIL_SECTIONS` (return null to hide it); its open/folded state is
  `HubSettings.sessionPanel`.
- **Session lists** are ordered by `groupSessions` (contracts): pinned, open, then completed. Use it for any new
  session list. The sidebar's Sessions section lists every project's active (not completed) sessions, waiting-for-you ones
  first (`activeSessions`); the project
  tree below it shows projects, instances and folders only; a project's page lists all its sessions. `renamed` sessions keep their title; completing ends an idle agent and unpins.
- **Attachments:** images are uploaded to the hub (`attachments.upload`, files in `<dataDir>/attachments`) and
  messages carry only references; the hub reads them at send time. `@path` mentions are parsed from the text
  (`parseMentions` in contracts) and read by hostd on the repo's machine. ACP agents only get image or embedded
  blocks their `promptCapabilities` allow. Tests: `CLAUDE_CONFIG_DIR` points the SDK at a fake session file.
- **The Agent SDK is bundled into hostd** (CJS, with an `import.meta.url` shim in the build script). Its
  per-platform Claude Code binaries (~380 MB each) are stripped by `.pnpmfile.cjs`; projAI always passes
  `pathToClaudeCodeExecutable`. Keep `systemPrompt: { type: "preset", preset: "claude_code" }` and
  `settingSources: ["user", "project", "local"]`, or Claude stops behaving like the user's terminal `claude`.
- **Remote access is a separate listener.** Never relax the local listener's checks to make remote work. New hub
  methods are available to paired devices by default; add them to `LOCAL_ONLY_METHODS` if they change remote access
  or act on the desktop itself (launching programs). UI for such features is hidden when `client.remote` is true.
- **No `window.prompt()`**: Electron doesn't implement it (it throws "prompt() is not supported"). Ask for text with
  `askText` (ui.tsx, an in-app dialog); `confirm()` works.
- **Phone layout.** Every top bar starts with `<MenuButton />` (opens the sidebar drawer below the `md`
  breakpoint). Keep views usable at 360px wide.
- **hostd stays small and dependency-light.** It is uploaded to every remote host. Anything platform-specific
  (Windows paths, `cmd.exe`) is handled there or in contracts helpers, with a test.
- **Remote hosts are reached with the system `ssh`/`scp`** (`BatchMode=yes`), never an SSH library, so the user's
  `~/.ssh/config` applies.
- Keep pure logic in `packages/contracts` so it can be unit-tested without spawning processes.
- Imports use explicit `.ts`/`.tsx` extensions. Workspace packages are consumed as TS source and bundled by
  esbuild or Vite.
- UI: dark neutral palette tokens in `apps/web/src/styles.css` (`bg-panel`, `bg-raised`, `border-line`,
  `text-muted`, `text-faint`, `text-ok`, `text-warn`, `text-bad`, `text-accent`). Top bars are `h-11` and carry
  the `titlebar` class (with `titlebar-leading` or `titlebar-trailing`) so the desktop window can be dragged by
  them. Anything that overlaps them (dialogs, popovers) needs `no-drag`.

## Plugins

Plugins add UI to three slots: **`sidebar`** (sections in the left bar), **`agent.left`** and **`agent.right`**
(panels either side of the agent window). The capability is in place, but **no plugins are built yet, by design.
Don't build plugins unless asked.**

- Plugin code lives in `plugins/<plugin-id>/index.tsx` and default-exports `definePlugin({...})`.
  `plugins/_template/` is the reference; it is not enabled.
- Enable a plugin by adding it to `plugins/index.ts`, which is the only registry. It is empty today.
- Types and the stable surface are in `packages/plugin-api/src/index.ts` (API v0, unstable). Plugins import only
  from `@projai/plugin-api`, `@projai/contracts`, React and small UI libraries. Never from `apps/*`.
- The app side is `apps/web/src/plugins.tsx`: registry validation, per-plugin error boundaries,
  `SidebarPluginSections`, and `AgentWorkbench`. The workbench wraps the agent window
  (`apps/web/src/session/SessionView.tsx`, with the real `scope.session`) and the project view with the left and
  right panels.
- Full author docs: `plugins/README.md`.

## Working in the cloud container

- There is no `ssh` client here, so SSH hosts can only be tested with unit tests. Say so when reporting.
- SVN tests need `svn`/`svnadmin` (`apt-get install -y subversion`); without them they're skipped, not failed.
- Real agent CLIs can be installed in a scratch folder (`npm i @google/gemini-cli opencode-ai
  @anthropic-ai/claude-code`). Gemini/OpenCode have no credentials here, so they stop at the first model call.
  **Claude is different:** this container's environment and network give child processes working Claude access, so
  a real `claude` started by tests makes real model calls on the user's account. Keep real-Claude runs to a few
  deliberate, tiny prompts and say so; automated tests use the scripted `query` in `apps/hostd/test/claude.test.ts`.
- No Tailscale and no systemd here: remote access is tested with `apps/hub/test/fixtures/fake-tailscale.mjs`
  (`PROJAI_TAILSCALE` points at it; it reports node "box.tail123.ts.net" at 127.0.0.1), and phone views with
  Playwright device emulation against the remote listener on 127.0.0.1:4318.
- Push: hub delivery is tested against a local HTTPS fake push service with real decryption
  (`apps/hub/test/push.e2e.test.ts`). The service worker can be exercised with Chromium's
  `ServiceWorker.deliverPushMessage` over CDP, but only in a headed browser (`xvfb-run`; headless denies
  notification permission). Real push services are unreachable from here.
- Hub dependencies that are CommonJS and `require()` Node built-ins (e.g. `web-push`) must stay `--external` in the
  hub's ESM bundle (`apps/hub/package.json`), or `dist/hub.js` fails at startup even though tests pass.
- Electron runs headless with `xvfb-run -a` and needs `--no-sandbox` as root. Playwright's `_electron` can drive
  it, and `import -window root` captures the real window including the native title-bar buttons.
