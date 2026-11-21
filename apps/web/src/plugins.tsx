import {
  PLUGIN_API_VERSION,
  type Contribution,
  type PanelContribution,
  type PluginHostApi,
  type PluginScope,
  type ProjaiPlugin,
  type SidebarContribution,
} from "@projai/plugin-api";
import { plugins as registered } from "@projai/plugins";
import { ChevronRight } from "lucide-react";
import { Component, useMemo, useState, type ReactNode } from "react";
import { call, useHub } from "./hub.ts";
import { cx, toast } from "./ui.tsx";

/**
 * Plugin host: validates the plugins listed in plugins/index.ts once at
 * startup and renders their contributions into the app's slots. See
 * plugins/README.md for the author-facing docs.
 */

type Resolved<C extends Contribution> = C & { key: string; pluginId: string };

function resolve(list: ProjaiPlugin[]) {
  const seen = new Set<string>();
  const all: Resolved<Contribution>[] = [];
  for (const p of list) {
    if (seen.has(p.id)) {
      console.error(`[plugins] duplicate plugin id "${p.id}"; skipping the second one`);
      continue;
    }
    if (p.apiVersion !== PLUGIN_API_VERSION) {
      console.error(`[plugins] "${p.id}" targets API v${p.apiVersion}, app has v${PLUGIN_API_VERSION}; skipping`);
      continue;
    }
    seen.add(p.id);
    for (const c of p.contributes) all.push({ ...c, key: `${p.id}/${c.id}`, pluginId: p.id });
  }
  all.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  return {
    sidebar: all.filter((c): c is Resolved<SidebarContribution> => c.slot === "sidebar"),
    left: all.filter((c): c is Resolved<PanelContribution> => c.slot === "agent.left"),
    right: all.filter((c): c is Resolved<PanelContribution> => c.slot === "agent.right"),
  };
}

const slots = resolve(registered);
export const hasPlugins = registered.length > 0;

function useHostApi(): PluginHostApi | null {
  const snapshot = useHub((s) => s.snapshot);
  return useMemo(() => (snapshot ? { snapshot, call, toast } : null), [snapshot]);
}

/** Keeps one broken plugin from taking down the app. */
class PluginBoundary extends Component<{ id: string; children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidCatch(error: Error) {
    console.error(`[plugins] ${this.props.id} crashed`, error);
  }
  override render() {
    if (this.state.error) {
      return <p className="px-3 py-2 text-[11.5px] text-bad">Plugin {this.props.id} failed: {this.state.error.message}</p>;
    }
    return this.props.children;
  }
}

/** Plugin sections in the left bar. Renders nothing when no plugin contributes. */
export function SidebarPluginSections({ scope }: { scope: PluginScope }) {
  const host = useHostApi();
  const visible = slots.sidebar.filter((c) => c.when?.(scope) ?? true);
  if (!host || visible.length === 0) return null;
  return (
    <div className="border-t border-line px-1.5 py-1.5">
      {visible.map((c) => (
        <SidebarSection key={c.key} c={c} scope={scope} host={host} />
      ))}
    </div>
  );
}

function SidebarSection({ c, scope, host }: { c: Resolved<SidebarContribution>; scope: PluginScope; host: PluginHostApi }) {
  const [open, setOpen] = useState(true);
  const Body = c.component;
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-[11.5px] font-semibold tracking-wide text-faint uppercase hover:text-muted [&_svg]:size-3.5"
      >
        <ChevronRight className={cx("transition-transform", open && "rotate-90")} />
        {c.icon}
        <span className="truncate">{c.title}</span>
      </button>
      {open && (
        <PluginBoundary id={c.key}>
          <Body scope={scope} host={host} />
        </PluginBoundary>
      )}
    </div>
  );
}

/**
 * Lays out [agent.left panels] [children = the agent window] [agent.right panels].
 * With no contributions it is just the children.
 */
export function AgentWorkbench({ scope, children }: { scope: PluginScope; children: ReactNode }) {
  const host = useHostApi();
  const left = slots.left.filter((c) => c.when?.(scope) ?? true);
  const right = slots.right.filter((c) => c.when?.(scope) ?? true);
  return (
    <div className="flex min-h-0 flex-1">
      {host && left.length > 0 && <PanelColumn side="left" panels={left} scope={scope} host={host} />}
      <div className="min-w-0 flex-1 overflow-y-auto">{children}</div>
      {host && right.length > 0 && <PanelColumn side="right" panels={right} scope={scope} host={host} />}
    </div>
  );
}

function PanelColumn({
  side,
  panels,
  scope,
  host,
}: {
  side: "left" | "right";
  panels: Resolved<PanelContribution>[];
  scope: PluginScope;
  host: PluginHostApi;
}) {
  const [activeKey, setActiveKey] = useState(panels[0]!.key);
  const active = panels.find((p) => p.key === activeKey) ?? panels[0]!;
  const Body = active.component;
  return (
    <aside
      style={{ width: active.width ?? 280 }}
      className={cx("flex shrink-0 flex-col bg-panel", side === "left" ? "border-r border-line" : "border-l border-line")}
    >
      <div className="flex h-8 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line px-1.5">
        {panels.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => setActiveKey(p.key)}
            className={cx(
              "flex h-6 shrink-0 items-center gap-1.5 rounded px-2 text-[11.5px] [&_svg]:size-3.5",
              p.key === active.key ? "bg-raised text-fg" : "text-muted hover:text-fg",
            )}
          >
            {p.icon}
            {p.title}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <PluginBoundary key={active.key} id={active.key}>
          <Body scope={scope} host={host} />
        </PluginBoundary>
      </div>
    </aside>
  );
}
