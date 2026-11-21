# Plugins

Plugins add UI to projAI without touching the core app. **Status: the plugin system exists; no plugins are built
yet.** The API is v0 and will change when the first real plugin is written.

## Where plugins can add things

```
┌──────────┬─────────────┬───────────────────────┬──────────────┐
│ sidebar  │ agent.left  │  agent window         │ agent.right  │
│ (left    │ (panel)     │  (core app; today the │ (panel)      │
│  bar)    │             │   project view)       │              │
└──────────┴─────────────┴───────────────────────┴──────────────┘
```

| Slot | Renders | Contribution type |
|---|---|---|
| `sidebar` | A collapsible section in the left bar, between the projects and Hosts | `SidebarContribution` |
| `agent.left` | A panel left of the agent window (tabs if several) | `PanelContribution` |
| `agent.right` | A panel right of the agent window (tabs if several) | `PanelContribution` |

Every contribution component receives:

- `scope`: what is on screen (`project`, `repo`, `session`; each may be null)
- `host`: `snapshot` (all app state), `call(method, params)` (the typed hub API), `toast(text)`

A contribution can set `when(scope)` to show only in some contexts, `order` to sort, and `width` (panels).

## Layout of this folder

```
plugins/
  index.ts          the list of ENABLED plugins (empty for now)
  _template/        a copyable example that uses every slot (not enabled)
  <plugin-id>/      one folder per plugin, folder name == plugin id
    index.tsx       default-exports definePlugin({...})
```

This folder is the `@projai/plugins` workspace package. The web app imports `plugins` from it, and
`packages/plugin-api` defines the types.

## Writing one

1. Copy `_template/` to `plugins/<your-id>/` (kebab-case) and set `id` to the folder name.
2. Write components that take `PluginComponentProps`. Style them with Tailwind classes; the app's theme tokens
   (`text-muted`, `bg-raised`, `border-line`, ...) are available.
3. Add it to `plugins/index.ts`.
4. `pnpm typecheck`, then `pnpm build && pnpm start`.

## Rules

- Plugins are compiled into the app. Nothing loads plugins from disk or the network at runtime.
- Only import from `@projai/plugin-api`, `@projai/contracts`, React, and small UI libraries such as `lucide-react`.
  Never import from `apps/*`: the app's internals can change at any time.
- A plugin that throws is caught and shows an error in its own slot. It does not crash the app.
- If you need something the API does not offer, extend `packages/plugin-api` deliberately rather than reaching
  around it.

## Not built yet

These are expected later and not designed yet: plugin settings, enable/disable from the UI, hub-side (server)
plugin hooks, hostd-side plugin methods on remote machines, and loading third-party plugins.
