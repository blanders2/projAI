import { definePlugin, PLUGIN_API_VERSION, type PluginComponentProps } from "@projai/plugin-api";
import { Puzzle } from "lucide-react";

/**
 * Template plugin. Copy this folder to plugins/<your-id>/, change the id,
 * and add it to plugins/index.ts. It is NOT enabled.
 *
 * It contributes one thing to each slot so you can see where they render.
 */

function SidebarSection({ scope, host }: PluginComponentProps) {
  return (
    <div className="px-2 py-1 text-[12px] text-muted">
      {host.snapshot.projects.length} project(s)
      {scope.project ? ` · viewing ${scope.project.name}` : ""}
    </div>
  );
}

function LeftPanel({ scope }: PluginComponentProps) {
  return <div className="p-3 text-[12px] text-muted">Left of the agent window. Project: {scope.project?.name ?? "none"}</div>;
}

function RightPanel({ scope, host }: PluginComponentProps) {
  const repos = host.snapshot.repos.filter((r) => r.projectId === scope.project?.id);
  return (
    <div className="flex flex-col gap-1 p-3 text-[12px] text-muted">
      <span>Right of the agent window.</span>
      {repos.map((r) => (
        <button key={r.id} type="button" className="text-left hover:text-fg" onClick={() => host.toast(`Hello from ${r.name}`)}>
          {r.name}
        </button>
      ))}
    </div>
  );
}

export default definePlugin({
  id: "template",
  name: "Template",
  version: "0.0.0",
  description: "Shows where each slot renders.",
  apiVersion: PLUGIN_API_VERSION,
  contributes: [
    { slot: "sidebar", id: "info", title: "Template", icon: <Puzzle />, component: SidebarSection },
    { slot: "agent.left", id: "left", title: "Template (left)", component: LeftPanel, when: (s) => s.project !== null },
    { slot: "agent.right", id: "right", title: "Template (right)", component: RightPanel, width: 260, when: (s) => s.project !== null },
  ],
});
