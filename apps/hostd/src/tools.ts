import type { WorkItemToolName } from "@projai/contracts";
import { z } from "zod";

/**
 * The projAI tools Claude gets in sessions of projAI projects, served by the plugin's MCP server ("projai", see
 * mcpStdio.ts): the issue tools, acting on the session's main issue (a work item in the code). Each call goes to the
 * hub, which holds the tracker credentials and works out the session from the folder Claude works in. Claude Code's
 * own permission prompt guards the ones that change something.
 */

export interface ToolDef {
  name: WorkItemToolName;
  description: string;
  schema: z.ZodObject;
  readOnly: boolean;
}

const issue = (name: WorkItemToolName, description: string, shape: z.ZodRawShape, readOnly = false): ToolDef => ({
  name,
  description,
  schema: z.object(shape),
  readOnly,
});

export const TOOLS: ToolDef[] = [
  issue(
    "read_issue",
    "Read the issue (bug, feature request or task) this projAI session works on, from its tracker or the project's own list: title, status, description, link, the statuses it can move to, and the time spent so far.",
    {},
    true,
  ),
  issue(
    "comment_on_issue",
    "Post a comment on the session's issue (a GitHub issue comment, a Plan.io note). Use for progress, a change of approach, a blocker, or the final summary.",
    { body: z.string().describe("The comment, in Markdown. Write it for the people following the issue.") },
  ),
  issue(
    "set_issue_status",
    "Move the session's issue to another status (e.g. In progress, Resolved; on GitHub: Open or Closed). read_issue lists the choices.",
    { status: z.string().describe("The status name, exactly as read_issue lists it.") },
  ),
  issue("log_time_on_issue", "Log time spent on the session's issue (Plan.io time entries; GitHub has no time tracking).", {
    hours: z.number().positive().max(24).describe("Hours, e.g. 1.5"),
    comment: z.string().optional().describe("What the time was spent on (also posted as a comment)."),
  }),
];

/** The MCP server's name in the plugin: Claude Code calls the tools `mcp__plugin_projai_projai__<name>`. */
export const MCP_SERVER = "projai";
