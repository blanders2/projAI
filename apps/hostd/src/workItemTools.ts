import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import type { WorkItemToolName } from "@projai/contracts";
import { z } from "zod";

/**
 * The work-item tools Claude gets in sessions associated with a projAI work item, as an in-process MCP server
 * ("projai"). Each call is forwarded to the hub (which holds the tracker credentials) and acts on the session's
 * main work item. Writes go through projAI's permission prompt first (see claude.ts).
 */

export type WorkItemForward = (tool: WorkItemToolName, input: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>;

export const WORK_ITEM_SERVER = "projai";
/** Tool names as Claude Code sees them. */
export const toolId = (name: WorkItemToolName) => `mcp__${WORK_ITEM_SERVER}__${name}`;
/** Reading the work item needs no approval; everything else changes the tracker. */
export const READ_ONLY_TOOL = toolId("read_work_item");

export function workItemServer(forward: WorkItemForward) {
  const run = (name: WorkItemToolName) => async (args: Record<string, unknown>) => {
    try {
      const r = await forward(name, args);
      return { content: [{ type: "text" as const, text: r.text }], isError: r.isError };
    } catch (err) {
      return { content: [{ type: "text" as const, text: `projAI could not do that: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  };
  return createSdkMcpServer({
    name: WORK_ITEM_SERVER,
    version: "1.0.0",
    tools: [
      tool(
        "read_work_item",
        "Read the bug, feature request or task this session works on (its tracker issue, or the project's own item): title, status, description, link, the statuses it can move to, and the time spent so far.",
        {},
        run("read_work_item"),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        "comment_on_work_item",
        "Post a comment on the session's work item (a GitHub issue comment, a Plan.io note). Use for progress, a change of approach, a blocker, or the final summary. The user approves each comment.",
        { body: z.string().describe("The comment, in Markdown. Write it for the people following the issue.") },
        run("comment_on_work_item"),
      ),
      tool(
        "set_work_item_status",
        "Move the session's work item to another status (e.g. In progress, Resolved; on GitHub: Open or Closed). read_work_item lists the choices. The user approves the change.",
        { status: z.string().describe("The status name, exactly as read_work_item lists it.") },
        run("set_work_item_status"),
      ),
      tool(
        "log_time_on_work_item",
        "Log time spent on the session's work item (Plan.io time entries; GitHub has no time tracking). The user approves it.",
        {
          hours: z.number().positive().max(24).describe("Hours, e.g. 1.5"),
          comment: z.string().optional().describe("What the time was spent on (also posted as a comment)."),
        },
        run("log_time_on_work_item"),
      ),
    ],
  });
}

const SKILL = `---
name: work-item
description: Use when this Claude Code session is working on a projAI work item (a bug, feature request or task from GitHub, Plan.io or the project's own list) and the projai work-item tools are available. Read the item before starting, keep it updated, log time, and wrap up with a summary and a status change. Also when the user says "/work-item done" or "/work-item log 1.5h".
---

# Working on a projAI work item

This session is associated with a work item in projAI. You have tools for it (server "projai"):
\`read_work_item\`, \`comment_on_work_item\`, \`set_work_item_status\`, \`log_time_on_work_item\`. Every
write shows the user an approval prompt in projAI (also on their phone), so ask only when it is worth it.

1. **Start** by calling \`read_work_item\`, so you work from the issue as filed (and see the statuses it can move to).
2. **Comment** when the approach changes, when you are blocked and need a decision, or when something the
   reporter should know turns up. Keep comments short and useful to people following the issue, not a log of
   every step.
3. **Log time** at the end of a stretch of work, with \`log_time_on_work_item\` (Plan.io). On GitHub there is no
   time tracking: mention the time in the summary comment instead.
4. **When done**, post a summary comment: what changed and why, how it was verified, and links (commit, pull
   request) if there are any. Then propose the status change (e.g. "Resolved", or "Closed" on GitHub) with
   \`set_work_item_status\`; the user confirms it.

When the user writes \`/work-item done\`, do step 4 (and log time). For \`/work-item log <hours>\`, log that time,
with a one-line comment on what it was spent on.
`;

/**
 * A local Claude Code plugin holding the work-item skill, written to ~/.projai/claude-plugin on this computer and
 * passed to every Claude session (the skill only applies when the work-item tools are there).
 */
export function workItemPlugin(): string {
  const dir = path.join(os.homedir(), ".projai", "claude-plugin");
  const files: [string, string][] = [
    [path.join(dir, ".claude-plugin", "plugin.json"), `${JSON.stringify({ name: "projai", version: "1.0.0", description: "projAI: work on bugs and feature requests from your trackers" }, null, 2)}\n`],
    [path.join(dir, "skills", "work-item", "SKILL.md"), SKILL],
  ];
  for (const [file, content] of files) {
    let current: string | null = null;
    try {
      current = readFileSync(file, "utf8");
    } catch {
      /* not there yet */
    }
    if (current !== content) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
  }
  return dir;
}
