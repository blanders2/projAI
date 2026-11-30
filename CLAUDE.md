# projAI

Desktop app for managing coding-agent sessions (Claude Code, OpenCode, Gemini CLI, Grok Build) organized by
project. A project groups git repositories that can live on any machine, local or Linux/Windows over SSH. Layout
and stack follow T3 Code (https://github.com/pingdotgg/t3code), but this is a fresh codebase in **plain
TypeScript. Do not introduce Effect.**

Read `docs/ARCHITECTURE.md` for the design and roadmap. Current state: milestones 1 and 2 are done: hosts,
projects, repos with live git status, open in VS Code / shell, Electron shell, plugin slots, and phone access (paired
devices over Tailscale, background service, phone layout, push notifications for approvals).

**Sessions run in the agents' own apps** (decided after building in-app sessions): projAI organizes, opens and
follows them, and never drives an agent itself. Claude opens in Claude's desktop app (`claude://code/new`; other
Linux/macOS computers over the app's own SSH connection, `claudeSshNewLink`) or the `claude` CLI in your terminal
(`ssh -t` for other computers); Grok, Gemini and OpenCode open their CLI in a terminal.
projAI's integration is a Claude plugin, `projai`, that hostd installs per computer (`apps/hostd/src/integration.ts`,
with `claude plugin marketplace add` / `claude plugin install`): the shared skills, hooks that note what every Claude
session does (`hook.cjs` → `~/.projai/events/*.jsonl` → hostd's `EventPump` → hub `native.events`), and the `projai`
MCP server (`hostd mcp`, `mcpStdio.ts`, tools in `tools.ts`) with the issue tools. The hook
script and MCP server reach the running hostd over a local socket (`bridge.ts`), which asks the hub. Pure helpers in
contracts `native.ts`.

## Vocabulary

Use these terms (full table, relationships and open questions in `docs/ARCHITECTURE.md#vocabulary`):
**Computer** (code: `Host`), **Project** (repository instances across computers, folders, sessions, later
trackers), **Repository** (a codebase, by git remote), **Repository instance** (code: `Repo`; a repository on one
computer at one path), **Folder** (a non-git directory in a project), **Location** (an instance or folder),
**Session** (an agent conversation in one location; belongs to the project), **Chat** (a session in no project:
`projectId`/`repoId` null, `isChat`; started only from the sidebar's +, in its own folder `<dataDir>/chats/<id>` on the
hub's computer, kept as its `agentCwd`; no issues, worktrees or compare), **Tracker** (GitHub or Plan.io,
planned), **Issue** (code: `WorkItem`, `workItems.*`; a bug/feature request/task from a tracker or the project's own
list; say "issue" in everything users or Claude see: the UI, the plugin's `read_issue` / `comment_on_issue` /
`set_issue_status` / `log_time_on_issue` tools, the `issue` skill, session context) and **Artifact** (a detected file of a known kind,
e.g. a schematic, with open/preview links). Built: the vocabulary in the UI ("Computers") and repositories, which
are derived (not stored) by grouping a project's instances on their normalized git remote (`groupRepositories`,
`compareInstances` in contracts), and folders: a `Repo` with `kind: "folder"` (no git status; sessions, actions and
@-mentions work the same), and read-only trackers (roadmap 11): accounts in Settings → Trackers (secrets stay in the
hub DB, `TrackerStore` in `trackerStore.ts`, clients in `trackerClients.ts`, logic in `trackerService.ts`), tracker
projects that follow their tracker's name (`Project.nameTrackerId`), work items (`workItems.*`; tracker items are
fetched on demand, the project's own are in the snapshot) and associations (`workItemLinks` in the snapshot).
Work items drive sessions (roadmap 12): writes to trackers (comment, status, Plan.io time) always reviewed in a
dialog or approved in Claude's permission prompt; per-tracker workflow; `sessionTime` in contracts (from the hook-recorded
prompts and turn ends); Claude's work-item tools are in the plugin's `projai` MCP server (`tools.ts`), whose calls go
bridge → hostd → hub (`HubFromHostdMethods` `workItem.tool`, by the folder Claude works in: `SessionManager.sessionAt`).
Tests use fake GitHub / Plan.io servers (`apps/hub/test/fixtures/fakeTrackers.ts`).
GitHub accounts can use the GitHub CLI's login instead of a token (`auth: "gh-cli"`, `ghCli.ts`, nothing stored), and
Settings → Computers checks git over SSH per computer (`hosts.checkGitSsh`); see "Signing in to GitHub" in the docs.
Artifacts (roadmap 13): rules in contracts (`artifacts.ts`, built-ins plus your own in Settings → Files), scanning and
rendering in hostd (`apps/hostd/src/artifacts.ts`), `ArtifactService` on the hub (previews cached in
`<dataDir>/previews`, served at `/api/previews` with a sandbox CSP; working copies of other computers' files in
`<dataDir>/copies` with a hash manifest, sent back only on request); tests use `fixtures/fake-kicad-cli.mjs`.
Sessions across several locations (roadmap 14) were **removed** by the user's decision: Claude's own folder list and
projAI's couldn't be kept in step (Claude has no way to drop a folder, and the CLI can't add one mid-session). A session
works in its one location; contracts `locations.ts` keeps only what reading old history and Compare need.
Worktrees (roadmap 17, replacing work-item workspaces): `git worktree add` per session or work item (`worktrees.*`,
hostd `vcs.checkout*`, `WorktreeService`, `Repo.worktreeOf`, `worktreePath` in contracts `worktrees.ts`); removed
worktrees keep their instance archived (`Repo.archived`: hidden from lists, polling and scans). Sessions linked to work
items keep a gzip Markdown log on the hub's computer only (`LogService`, `logs.*`, `/api/logs/<id>`; the conversation is
read from Claude's own history, `sessions.history` → hostd `claude.history`), pruned oldest first to `HubSettings.logs`
(Settings → Logs). Skill directories (Settings → Skills, `HubSettings.skillDirs`): read on their computers by
`SkillService`, carried by the `projai` plugin to every computer (`IntegrationService` reinstalls when they change);
Grok gets their paths as `--rules`.
Agents can be installed from projAI on Linux, macOS and Windows computers (`agents.install`, hostd `install.ts`,
`installCommand` in contracts); hostd adds the login-shell/registry PATH and installer folders to its own PATH.
Sidebar: an Issues section (active issues of every project with their sessions, then sessions without an issue) above the Projects section; project groups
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
                     installs projAI's Claude plugin (integration.ts), passes hook events on (native.ts), answers the
                     plugin over a local socket (bridge.ts); `hostd mcp` is the plugin's MCP server (mcpStdio.ts)
apps/hub             server: node:sqlite store, host connections, repo status polling, SessionManager (opens sessions,
                     follows hook events), IntegrationService, WebSocket API;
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
- `pnpm test`: vitest; end-to-end tests run a real hub and hostd (the built bundle: `pnpm build` first) against temp
  repos, with a fake `claude` (`apps/hub/test/fixtures/fake-claude.mjs`: the `plugin` commands, and sessions that run
  the installed plugin's hooks) opened through a fake terminal and opener; helpers in `fixtures/nativeSessions.ts`
  (`useFakeClaude`, `runTurn`). vitest sets `PROJAI_AUTO_INTEGRATION=0`; tests must also set `PROJAI_HOSTD_HOME` (via
  `useFakeClaude`) before they run Claude sessions, so nothing touches the real `~/.claude` or `~/.projai`.
- Try the UI next to the real hub: run `node apps/hub/dist/hub.js` with `PROJAI_PORT`, `PROJAI_REMOTE_PORT`,
  `PROJAI_HOME`, `PROJAI_HOSTD_HOME` (or its hostd takes over the real bridge socket and events) and
  `PROJAI_AUTO_INTEGRATION=0`.

## Conventions

- **Contracts first.** Every hub or hostd method is declared in `packages/contracts/src/api.ts` (zod params and
  result) before it is implemented. Servers validate params against the table; clients get types from it.
- **The hub owns state and the UI renders the snapshot.** Mutations go through hub methods, and the hub pushes a
  fresh `snapshot` to every client. Don't add client-side caches of server state.
- **projAI never drives an agent.** No Agent SDK `query`, no ACP: by the user's decision the native apps are better,
  and rebuilding their steering, context, rewind and pickers isn't worth it. Agents are in
  `packages/contracts/src/agents.ts` (`command` plus an install hint); how each CLI is started is `launchArgs` in
  contracts `native.ts`. Opening is local-only (`sessions.open`): `claude://` links via `openUrl`, CLIs via
  `openInTerminal` (`actions.ts`). Hub methods for opening and the plugin go in `LOCAL_ONLY_METHODS`.
- **What projAI knows of a session comes from Claude's hooks** (`hookEffect` in contracts): SessionStart → idle,
  UserPromptSubmit → running (recorded as `user`, which also titles it), Notification `permission_prompt` →
  awaiting-approval (push), Stop → idle (`turn_end`, push if wanted), SessionEnd → stopped. A hook event belongs to the
  session with that `agentSessionId`, else to one projAI just opened in that folder (a claim, for the desktop app,
  which picks its own ids), else to a new session of the project whose location holds the folder (sessions you start
  yourself are adopted; the deepest location wins, `locationOf`). Old events replayed after projAI was closed update
  status but don't notify. Sessions outlive the hub: don't mark them stopped on restart.
- **The plugin applies to every Claude session on a computer**, so it must stay harmless outside projAI: the hook
  script always exits 0 and only appends a line (plus a short bridge call at SessionStart); the MCP server lists no
  tools outside project folders. hostd copies itself into the plugin (`hostd.cjs`) so the MCP server survives hostd
  updates; the plugin's version is a hash of its files, so any change is installed with `claude plugin update`.
- **Real Claude calls cost the user's plan quota.** Tests use the fake `claude`; ask before any real-Claude
  verification, and let the user click anything that opens their real Claude app.
- Claude Code conversations are read with the Agent SDK's `listSessions`/`getSessionMessages` (local files, no model
  calls; the SDK is in hostd only for this), mapped by `historyEvents` in `claudeMap.ts`: for adding terminal
  conversations (`sessions.importClaude`), logs and report summaries.
- **Settings** (gear, bottom left; `apps/web/src/SettingsView.tsx`) has sections General, Notifications, Computers,
  Agents, Trackers, Files, Skills, Logs and Remote access. Hub-wide preferences are `HubSettings` in the snapshot (`settings.update` to change; the
  hub stores them in its `settings` table). Add new preferences there rather than in browser storage, and add a
  section to `SECTIONS` for new configuration UI. Zustand selectors must not return a fresh `[]`/`{}` (use a shared
  constant), or React re-renders forever.
- **Issue page** (`apps/web/src/issue/IssueView.tsx`, `/issues/<key>?session=<id>`): the issue (fetched with
  `workItems.get`), its sessions with one selected (its status and Open button in its row, its Details panel on the
  right), time and worktrees. **A session with an issue is shown on its main issue's page** (`mainIssueLink`): the
  session route redirects there, so every link to a session works. Issue-wide features go here; the ⋯ menu is
  `IssueActionsMenu` (trackers.tsx), shared with the project page's issue rows.
- **Session page** (`apps/web/src/session/SessionView.tsx`): for sessions without an issue (with "Link to an issue"):
  Open/Continue (in the usual place, the other in a menu; hidden on phones) and what the session is doing. **projAI doesn't display session content** (messages,
  conversation): by the user's decision that is shown only in the agent's own app. The hub still records your prompts
  and turn ends (`session_events`) for work-item time, and reads Claude's history for logs and report summaries.
- **Session Details panel** (`apps/web/src/session/DetailsPanel.tsx`): the collapsible column right of the session and issue pages
  (a drawer on phones) with project, where it runs, issues, worktree and session info. New
  per-session features go in as a section in `DETAIL_SECTIONS` (return null to hide it); its open/folded state is
  `HubSettings.sessionPanel`.
- **Session lists** are ordered by `groupSessions` (contracts): pinned, open, then completed. Use it for any new
  session list. The sidebar's Issues section lists every project's active (not completed) sessions grouped under their main
  issue, then those without one, waiting-for-you ones first (`activeIssues`); the project
  tree below it shows projects, instances and folders only; a project's page lists all its sessions. `renamed` sessions keep their title; completing unpins.
- **The Agent SDK is bundled into hostd** (CJS, with an `import.meta.url` shim in the build script), for reading
  history only. Its per-platform Claude Code binaries (~380 MB each) are stripped by `.pnpmfile.cjs`. Tests:
  `CLAUDE_CONFIG_DIR` points it at fake session files.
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
  deliberate, tiny prompts and say so; automated tests use the fake `claude` in `apps/hub/test/fixtures/`.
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
