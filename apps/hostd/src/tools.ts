import { READ_ONLY_LOCATION_TOOLS, type LocationToolName, type WorkItemToolName } from "@projai/contracts";
import { z } from "zod";

/**
 * The projAI tools Claude gets in sessions of projAI projects, served by the plugin's MCP server ("projai", see
 * mcpStdio.ts). Each call goes to the hub, which works out the session from the folder Claude works in:
 * - work-item tools act on the session's main work item (the hub holds the tracker credentials);
 * - location tools work in the session's locations on other computers (run there through their hostd).
 * Claude Code's own permission prompt guards the ones that change something.
 */

export interface ToolDef {
  name: string;
  description: string;
  schema: z.ZodObject;
  readOnly: boolean;
  /** Which hub method runs it. */
  kind: "workItem" | "location";
}

const location = z.string().describe("Which location, by its label as this session's projAI context lists it");
const relPath = z.string().describe('Path relative to the location\'s folder ("." for the folder itself)');

const workItem = (name: WorkItemToolName, description: string, shape: z.ZodRawShape, readOnly = false): ToolDef => ({
  name,
  description,
  schema: z.object(shape),
  readOnly,
  kind: "workItem",
});
const loc = (name: LocationToolName, description: string, shape: z.ZodRawShape): ToolDef => ({
  name,
  description,
  schema: z.object(shape),
  readOnly: READ_ONLY_LOCATION_TOOLS.includes(name),
  kind: "location",
});

export const TOOLS: ToolDef[] = [
  workItem(
    "read_work_item",
    "Read the bug, feature request or task this projAI session works on (its tracker issue, or the project's own item): title, status, description, link, the statuses it can move to, and the time spent so far.",
    {},
    true,
  ),
  workItem(
    "comment_on_work_item",
    "Post a comment on the session's work item (a GitHub issue comment, a Plan.io note). Use for progress, a change of approach, a blocker, or the final summary.",
    { body: z.string().describe("The comment, in Markdown. Write it for the people following the issue.") },
  ),
  workItem(
    "set_work_item_status",
    "Move the session's work item to another status (e.g. In progress, Resolved; on GitHub: Open or Closed). read_work_item lists the choices.",
    { status: z.string().describe("The status name, exactly as read_work_item lists it.") },
  ),
  workItem("log_time_on_work_item", "Log time spent on the session's work item (Plan.io time entries; GitHub has no time tracking).", {
    hours: z.number().positive().max(24).describe("Hours, e.g. 1.5"),
    comment: z.string().optional().describe("What the time was spent on (also posted as a comment)."),
  }),
  loc(
    "list_files",
    'List files in one of the session\'s locations on another computer (git-tracked and untracked, or every file in a folder), optionally filtered by a glob like "**/*.ts" or "*.md".',
    { location, pattern: z.string().optional().describe('Glob; without a "/" it matches at any depth'), path: relPath.optional() },
  ),
  loc(
    "read_file",
    "Read a file in a location on another computer, with line numbers (up to 2000 lines; use offset and limit for more). A folder lists its entries.",
    { location, path: relPath, offset: z.number().int().positive().optional().describe("First line, from 1"), limit: z.number().int().positive().optional() },
  ),
  loc("search_files", "Search file contents in a location on another computer with a regular expression; returns file:line: text.", {
    location,
    pattern: z.string().describe("JavaScript regular expression"),
    glob: z.string().optional().describe("Only files matching this glob"),
    ignore_case: z.boolean().optional(),
  }),
  loc("write_file", "Create or overwrite a file in a location on another computer. Prefer edit_file for changes to existing files.", {
    location,
    path: relPath,
    content: z.string(),
  }),
  loc(
    "edit_file",
    "Replace text in a file in a location on another computer. old_string must match exactly and be unique unless replace_all is set; read the file first.",
    { location, path: relPath, old_string: z.string(), new_string: z.string(), replace_all: z.boolean().optional() },
  ),
  loc(
    "run_command",
    "Run a shell command in a location's folder on another computer (sh on Linux/macOS, cmd.exe on Windows); returns its output and exit code.",
    { location, command: z.string(), timeout_ms: z.number().int().positive().max(600_000).optional() },
  ),
];

/** The MCP server's name in the plugin: Claude Code calls the tools `mcp__plugin_projai_projai__<name>`. */
export const MCP_SERVER = "projai";
