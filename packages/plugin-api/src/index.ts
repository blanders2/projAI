import type { ComponentType, ReactNode } from "react";
import type { HubMethods, ParamsOf, Project, Repo, ResultOf, Session, Snapshot } from "@projai/contracts";

/**
 * projAI plugin API — v0, UNSTABLE.
 *
 * A plugin is a plain object (see `definePlugin`) that contributes React
 * components to named UI slots. Plugins live in /plugins and are enabled by
 * listing them in plugins/index.ts. Nothing here is loaded at runtime from
 * disk or the network: plugins are compiled into the app.
 *
 * Expect breaking changes until the first real plugin ships; when that
 * happens, bump PLUGIN_API_VERSION and keep this file the single source of
 * truth for what plugins may rely on.
 */
export const PLUGIN_API_VERSION = 0;

/**
 * Where a plugin can put UI.
 *
 *  ┌──────────┬─────────────┬───────────────────────┬──────────────┐
 *  │ sidebar  │ agent.left  │  agent window         │ agent.right  │
 *  │ (left    │ (panel)     │  (core app; today the │ (panel)      │
 *  │  bar)    │             │   project view)       │              │
 *  └──────────┴─────────────┴───────────────────────┴──────────────┘
 */
export type SlotId = "sidebar" | "agent.left" | "agent.right";

/** What the app is currently showing; passed to every plugin component. */
export interface PluginScope {
  project: Project | null;
  /** Set when the user has focused one repo (future). */
  repo: Repo | null;
  /** Set when an agent session is open (milestone 2). */
  session: Session | null;
}

/** Read the app state and call the hub, with the same typed API the app uses. */
export interface PluginHostApi {
  snapshot: Snapshot;
  call<M extends keyof HubMethods & string>(method: M, params: ParamsOf<HubMethods, M>): Promise<ResultOf<HubMethods, M>>;
  /** Show a transient message in the corner. */
  toast(text: string, kind?: "info" | "error"): void;
}

export interface PluginComponentProps {
  scope: PluginScope;
  host: PluginHostApi;
}

interface ContributionBase {
  /** Unique within the plugin. The full id is `${plugin.id}/${id}`. */
  id: string;
  title: string;
  /** Small icon element, e.g. from lucide-react. */
  icon?: ReactNode;
  component: ComponentType<PluginComponentProps>;
  /** Hide the contribution when this returns false (e.g. only with a session open). */
  when?: (scope: PluginScope) => boolean;
  /** Lower comes first. Default 100. */
  order?: number;
}

/** A collapsible section in the left bar, between the projects and Hosts. */
export interface SidebarContribution extends ContributionBase {
  slot: "sidebar";
}

/** A panel beside the agent window. */
export interface PanelContribution extends ContributionBase {
  slot: "agent.left" | "agent.right";
  /** Pixels. Default 280. */
  width?: number;
}

export type Contribution = SidebarContribution | PanelContribution;

export interface ProjaiPlugin {
  /** Stable, kebab-case, unique across plugins. Matches the folder name in /plugins. */
  id: string;
  name: string;
  version: string;
  description?: string;
  /** The API version this plugin was written against. */
  apiVersion: typeof PLUGIN_API_VERSION;
  contributes: Contribution[];
}

/** Identity function that gives plugin authors type checking. */
export function definePlugin(plugin: ProjaiPlugin): ProjaiPlugin {
  return plugin;
}
