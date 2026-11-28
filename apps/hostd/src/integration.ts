import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { PLUGIN_ID, PLUGIN_NAME, commandLine, hookConfig, type IntegrationStatus, type SkillBundle } from "@projai/contracts";
import { bridgePath, projaiHome } from "./bridge.ts";
import { inside } from "./locationFiles.ts";
import { eventsDir } from "./native.ts";
import { resolveAgentCommand, which } from "./which.ts";

/**
 * projAI's Claude plugin on this computer (~/.projai/claude-plugin), a folder marketplace with one plugin, "projai",
 * installed for your user with Claude Code's own `claude plugin` commands, so every Claude session here (desktop app
 * or terminal) gets:
 * - skills: those from Settings → Skills, and the work-item skill;
 * - hooks: each one runs hook.cjs, which notes what happened for hostd to pass on to projAI;
 * - the "projai" MCP server: the projAI tools (`hostd mcp`, a copy of this hostd kept in the plugin).
 */

export const pluginDir = () => path.join(projaiHome(), "claude-plugin");
const VERSION_FILE = ".projai-version";

/** The node that runs the plugin's scripts: a real node (hostd may run inside Electron, which needs a flag). */
function nodeCommand(): { command: string; env: Record<string, string> } {
  if (!process.versions.electron) return { command: process.execPath, env: {} };
  const node = which("node");
  if (node) return { command: node, env: {} };
  return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } };
}

/** The hook script: notes the hook call in the events folder, and at SessionStart asks projAI what to tell Claude. */
function hookScript(events: string, bridge: string): string {
  return `"use strict";
// projAI's hook (written by projAI's hostd; changes are overwritten). It never blocks or fails Claude.
const fs = require("fs"), path = require("path"), net = require("net");
const EVENTS = ${JSON.stringify(events)};
const BRIDGE = ${JSON.stringify(bridge)};
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (raw += d));
process.stdin.on("end", () => {
  let input = {};
  try { input = JSON.parse(raw); } catch (e) {}
  const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : undefined);
  const ev = { hook: input.hook_event_name, ts: new Date().toISOString(), sessionId: input.session_id, cwd: input.cwd || process.cwd() };
  const more = { prompt: str(input.prompt, 4000), notificationType: str(input.notification_type, 100), message: str(input.message, 500), source: str(input.source, 50), reason: str(input.reason, 100) };
  for (const k of Object.keys(more)) if (more[k] !== undefined) ev[k] = more[k];
  try {
    fs.mkdirSync(EVENTS, { recursive: true });
    fs.appendFileSync(path.join(EVENTS, ev.ts.slice(0, 10) + ".jsonl"), JSON.stringify(ev) + "\\n");
  } catch (e) {}
  if (ev.hook !== "SessionStart" || !ev.sessionId) process.exit(0);
  let done = false;
  const finish = (context) => {
    if (done) return;
    done = true;
    if (context) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } }));
    process.exit(0);
  };
  setTimeout(() => finish(null), 5000);
  let buf = "";
  const sock = net.connect(BRIDGE);
  sock.setEncoding("utf8");
  sock.on("error", () => finish(null));
  sock.on("connect", () => sock.write(JSON.stringify({ id: 1, method: "context", params: { sessionId: ev.sessionId, cwd: ev.cwd } }) + "\\n"));
  sock.on("data", (d) => {
    buf += d;
    const i = buf.indexOf("\\n");
    if (i < 0) return;
    try { const r = JSON.parse(buf.slice(0, i)); finish(r.result && r.result.context); } catch (e) { finish(null); }
  });
});
`;
}

const WORK_ITEM_SKILL = `---
name: work-item
description: Use when this Claude Code session works on a projAI work item (a bug, feature request or task from GitHub, Plan.io or the project's own list), as its projAI context says, and the projai tools (read_work_item etc.) are available. Read the item before starting, keep it updated, log time, and wrap up with a summary and a status change. Also when the user says "/work-item done" or "/work-item log 1.5h".
---

# Working on a projAI work item

This session is associated with a work item in projAI. You have tools for it (server "projai"):
\`read_work_item\`, \`comment_on_work_item\`, \`set_work_item_status\`, \`log_time_on_work_item\`. Each write asks
the user first, so ask only when it is worth it.

1. **Start** by calling \`read_work_item\`, so you work from the issue as filed (and see the statuses it can move to).
2. **Comment** when the approach changes, when you are blocked and need a decision, or when something the
   reporter should know turns up. Keep comments short and useful to people following the issue.
3. **Log time** at the end of a stretch of work, with \`log_time_on_work_item\` (Plan.io). On GitHub there is no
   time tracking: mention the time in the summary comment instead.
4. **When done**, post a summary comment: what changed and why, how it was verified, and links (commit, pull
   request) if there are any. Then propose the status change with \`set_work_item_status\`.

When the user writes \`/work-item done\`, do step 4 (and log time). For \`/work-item log <hours>\`, log that time,
with a one-line comment on what it was spent on.
`;

/** Every file of the plugin (relative path → content), with its version. */
async function pluginFiles(skills: SkillBundle | null, hostdBundle: Buffer): Promise<{ files: Map<string, Buffer>; version: string }> {
  const dir = pluginDir();
  const node = nodeCommand();
  const hostdCopy = path.join(dir, "hostd.cjs");
  const hook = path.join(dir, "hook.cjs");
  const files = new Map<string, Buffer>();
  const text = (rel: string, s: string) => files.set(rel, Buffer.from(s));
  const json = (rel: string, v: unknown) => text(rel, `${JSON.stringify(v, null, 2)}\n`);
  const hookCmd = [...Object.entries(node.env).map(([k, v]) => `${k}=${v}`), node.command, hook];
  json("hooks/hooks.json", hookConfig(commandLine(Object.keys(node.env).length ? ["env", ...hookCmd] : hookCmd, process.platform)));
  json(".mcp.json", { mcpServers: { projai: { command: node.command, args: [hostdCopy, "mcp"], ...(Object.keys(node.env).length ? { env: node.env } : {}) } } });
  text("hook.cjs", hookScript(eventsDir(), bridgePath()));
  files.set("hostd.cjs", hostdBundle);
  text("skills/work-item/SKILL.md", WORK_ITEM_SKILL);
  for (const f of skills?.files ?? []) {
    // A skill named like projAI's own doesn't replace it.
    if (f.rel.startsWith("work-item/")) continue;
    inside(path.join(dir, "skills"), f.rel);
    files.set(`skills/${f.rel}`, Buffer.from(f.data, "base64"));
  }
  const hash = createHash("sha256");
  for (const [rel, data] of [...files].sort(([a], [b]) => a.localeCompare(b))) hash.update(rel).update("\0").update(data).update("\0");
  const version = `1.0.0-${hash.digest("hex").slice(0, 10)}`;
  json(".claude-plugin/plugin.json", {
    name: PLUGIN_NAME,
    version,
    description: "projAI: your shared skills and projAI's tools in every Claude session, and what each session is doing in projAI",
  });
  json(".claude-plugin/marketplace.json", {
    name: PLUGIN_NAME,
    owner: { name: "projAI" },
    plugins: [{ name: PLUGIN_NAME, source: "./", description: "projAI's Claude plugin, installed by projAI" }],
  });
  text(VERSION_FILE, version);
  return { files, version };
}

type Run = (args: string[]) => Promise<{ code: number; out: string }>;

/** Runs the `claude` CLI on this computer (for its `plugin` commands). */
function claudeRunner(): Run | null {
  const r = resolveAgentCommand("claude");
  if (!r.available) return null;
  const [cmd, ...pre] = r.command;
  return (args) =>
    new Promise((resolve) => {
      execFile(
        cmd!,
        [...pre, ...args],
        { timeout: 180_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd!) },
        (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1) : 0;
          resolve({ code, out: `${stdout}${stderr}`.trim() });
        },
      );
    });
}

async function installedPlugin(run: Run): Promise<{ version: string; enabled: boolean } | null> {
  const r = await run(["plugin", "list", "--json"]);
  if (r.code !== 0) throw new Error(`claude plugin list failed: ${r.out.slice(0, 300)}`);
  const list = JSON.parse(r.out.slice(r.out.indexOf("["))) as { id: string; version?: string; enabled?: boolean }[];
  const p = list.find((x) => x.id === PLUGIN_ID);
  return p ? { version: p.version ?? "", enabled: p.enabled !== false } : null;
}

const ok = (state: IntegrationStatus["state"], version: string | null = null, error: string | null = null): IntegrationStatus => ({ state, version, error });

export async function integrationStatus(): Promise<IntegrationStatus> {
  const run = claudeRunner();
  if (!run) return ok("no-claude");
  try {
    const installed = await installedPlugin(run);
    if (!installed) return ok("missing");
    const wanted = await fs.readFile(path.join(pluginDir(), VERSION_FILE), "utf8").catch(() => null);
    return ok(installed.enabled && installed.version === wanted?.trim() ? "installed" : "outdated", installed.version);
  } catch (err) {
    return ok("error", null, err instanceof Error ? err.message : String(err));
  }
}

/** Writes the plugin and makes Claude Code use this version of it. */
export async function installIntegration(skills: SkillBundle | null, hostdFile: string): Promise<IntegrationStatus> {
  const run = claudeRunner();
  if (!run) return ok("no-claude");
  const dir = pluginDir();
  const { files, version } = await pluginFiles(skills, await fs.readFile(hostdFile));
  // A fresh folder each time, so skills you removed go too.
  await fs.rm(dir, { recursive: true, force: true });
  for (const [rel, data] of files) {
    const abs = path.join(dir, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, data);
  }
  const step = async (args: string[]) => {
    const r = await run(args);
    if (r.code !== 0) throw new Error(`claude ${args.join(" ")} failed: ${r.out.slice(0, 400) || `exit ${r.code}`}`);
    return r.out;
  };
  try {
    const markets = JSON.parse((await step(["plugin", "marketplace", "list", "--json"])).replace(/^[^[]*/, "")) as { name: string }[];
    if (!markets.some((m) => m.name === PLUGIN_NAME)) await step(["plugin", "marketplace", "add", dir]);
    else await step(["plugin", "marketplace", "update", PLUGIN_NAME]);
    const installed = await installedPlugin(run);
    if (!installed) await step(["plugin", "install", PLUGIN_ID, "--scope", "user"]);
    else {
      if (installed.version !== version) await step(["plugin", "update", PLUGIN_ID]);
      if (!installed.enabled) await step(["plugin", "enable", PLUGIN_ID]);
    }
    return await integrationStatus();
  } catch (err) {
    return ok("error", null, err instanceof Error ? err.message : String(err));
  }
}

export async function removeIntegration(): Promise<IntegrationStatus> {
  const run = claudeRunner();
  if (run) {
    try {
      if (await installedPlugin(run)) await run(["plugin", "uninstall", PLUGIN_ID]);
      await run(["plugin", "marketplace", "remove", PLUGIN_NAME]);
    } catch (err) {
      return ok("error", null, err instanceof Error ? err.message : String(err));
    }
  }
  await fs.rm(pluginDir(), { recursive: true, force: true });
  return run ? ok("missing") : ok("no-claude");
}
