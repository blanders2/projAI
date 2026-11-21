import type { ProjaiPlugin } from "@projai/plugin-api";

/**
 * Enabled plugins, in load order. Empty on purpose: the plugin system is in
 * place but no plugins are built yet. To enable one:
 *
 *   import myPlugin from "./my-plugin/index.tsx";
 *   export const plugins: ProjaiPlugin[] = [myPlugin];
 *
 * See plugins/README.md and plugins/_template/.
 */
export const plugins: ProjaiPlugin[] = [];
