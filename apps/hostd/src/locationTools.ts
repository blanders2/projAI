import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { LOCATION_SERVER, READ_ONLY_LOCATION_TOOLS, type LocationToolName, type SessionLocation } from "@projai/contracts";
import { z } from "zod";

/**
 * The location tools Claude gets when its session has locations on other computers: an in-process MCP server
 * whose calls go to the hub, which runs them through hostd on the computer holding the location. Writes, edits
 * and commands go through projAI's permission prompt first (see claude.ts).
 */

export type LocationForward = (tool: LocationToolName, input: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>;

export const locationToolId = (name: LocationToolName) => `mcp__${LOCATION_SERVER}__${name}`;
export const READ_ONLY_LOCATION_IDS = new Set(READ_ONLY_LOCATION_TOOLS.map(locationToolId));

export function locationServer(locations: readonly SessionLocation[], forward: LocationForward) {
  const labels = locations.map((l) => l.label) as [string, ...string[]];
  const where = locations.map((l) => `${l.label} (${l.path} on ${l.computer})`).join(", ");
  const location = z.enum(labels).describe(`Which location: ${where}`);
  const run = (name: LocationToolName) => async (args: Record<string, unknown>) => {
    try {
      const r = await forward(name, args);
      return { content: [{ type: "text" as const, text: r.text }], isError: r.isError };
    } catch (err) {
      return { content: [{ type: "text" as const, text: `projAI could not do that: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  };
  const path = z.string().describe("Path relative to the location's folder (\".\" for the folder itself)");
  return createSdkMcpServer({
    name: LOCATION_SERVER,
    version: "1.0.0",
    tools: [
      tool(
        "list_files",
        "List files in a location on another computer (git-tracked and untracked, or every file in a folder), optionally filtered by a glob like \"**/*.ts\" or \"*.md\".",
        { location, pattern: z.string().optional().describe("Glob; without a \"/\" it matches at any depth"), path: path.optional() },
        run("list_files"),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        "read_file",
        "Read a file in a location on another computer, with line numbers (up to 2000 lines; use offset and limit for more). A folder lists its entries.",
        { location, path, offset: z.number().int().positive().optional().describe("First line, from 1"), limit: z.number().int().positive().optional() },
        run("read_file"),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        "search_files",
        "Search file contents in a location on another computer with a regular expression; returns file:line: text.",
        {
          location,
          pattern: z.string().describe("JavaScript regular expression"),
          glob: z.string().optional().describe("Only files matching this glob"),
          ignore_case: z.boolean().optional(),
        },
        run("search_files"),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        "write_file",
        "Create or overwrite a file in a location on another computer. Prefer edit_file for changes to existing files. The user approves it.",
        { location, path, content: z.string() },
        run("write_file"),
      ),
      tool(
        "edit_file",
        "Replace text in a file in a location on another computer. old_string must match exactly and be unique unless replace_all is set; read the file first. The user approves it.",
        { location, path, old_string: z.string(), new_string: z.string(), replace_all: z.boolean().optional() },
        run("edit_file"),
      ),
      tool(
        "run_command",
        "Run a shell command in a location's folder on another computer (sh on Linux/macOS, cmd.exe on Windows); returns its output and exit code. The user approves it.",
        { location, command: z.string(), timeout_ms: z.number().int().positive().max(600_000).optional() },
        run("run_command"),
      ),
    ],
  });
}
