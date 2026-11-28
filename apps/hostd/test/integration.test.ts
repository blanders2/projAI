// projAI's Claude plugin on a computer: installing it with Claude's plugin commands, its hooks noting events and
// asking for context over the bridge, the event pump handing them on once, and the MCP server's projAI tools.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { HookEvent } from "@projai/contracts";
import { serveBridge } from "../src/bridge.ts";
import { installIntegration, integrationStatus, pluginDir, removeIntegration } from "../src/integration.ts";
import { EventPump, eventsDir } from "../src/native.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeClaude = path.resolve(here, "../../hub/test/fixtures/fake-claude.mjs");
/** Runs node (asynchronously: this process answers the bridge meanwhile). */
const run = (args: string[], cwd: string) => promisify(execFile)(process.execPath, args, { cwd, env: process.env });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-integration-"));
const saved = { ...process.env };
const bridgeAnswers: { method: string; params: Record<string, unknown> }[] = [];
let closeBridge: () => void = () => {};

beforeAll(() => {
  process.env.PROJAI_HOSTD_HOME = path.join(tmp, "projai");
  process.env.PROJAI_BRIDGE = path.join(tmp, "bridge.sock");
  process.env.PROJAI_AGENT_CLAUDE = `${process.execPath} ${fakeClaude}`;
  process.env.FAKE_CLAUDE_STATE = path.join(tmp, "claude-state.json");
  process.env.FAKE_CLAUDE_OUT = path.join(tmp, "claude-out.jsonl");
  closeBridge = serveBridge(async (method, params) => {
    bridgeAnswers.push({ method, params });
    if (method === "context") return { context: `projAI session for ${String(params.sessionId)}` };
    if (method === "scope") return { inProject: true };
    if (method === "tool") return { text: `ran ${String(params.tool)} in ${String(params.cwd)}`, isError: false };
    throw new Error("unexpected");
  }, () => {});
});
afterAll(() => {
  closeBridge();
  process.env = saved;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const bundle = {
  hash: "0123456789abcdef",
  skills: [{ name: "pdf", description: "Fill PDF forms", rel: "pdf" }],
  files: [{ rel: "pdf/SKILL.md", data: Buffer.from("---\nname: pdf\n---\nFill it.\n").toString("base64") }],
};
const hostdFile = path.join(tmp, "hostd.cjs");
fs.writeFileSync(hostdFile, "// hostd");

describe("the plugin", () => {
  it("is written and installed for Claude Code, updated when it changes, and removed", async () => {
    expect((await integrationStatus()).state).toBe("missing");
    const first = await installIntegration(bundle, hostdFile);
    expect(first).toMatchObject({ state: "installed", error: null });
    const dir = pluginDir();
    const hooks = JSON.parse(fs.readFileSync(path.join(dir, "hooks", "hooks.json"), "utf8"));
    expect(hooks.hooks.SessionStart[0].hooks[0].command).toContain(path.join(dir, "hook.cjs"));
    const mcp = JSON.parse(fs.readFileSync(path.join(dir, ".mcp.json"), "utf8"));
    expect(mcp.mcpServers.projai.args).toEqual([path.join(dir, "hostd.cjs"), "mcp"]);
    expect(fs.readFileSync(path.join(dir, "skills", "pdf", "SKILL.md"), "utf8")).toContain("Fill it.");
    expect(fs.existsSync(path.join(dir, "skills", "issue", "SKILL.md"))).toBe(true);

    // Same content: same version. New skills: a new version, updated in Claude Code.
    expect((await installIntegration(bundle, hostdFile)).version).toBe(first.version);
    const second = await installIntegration(null, hostdFile);
    expect(second.state).toBe("installed");
    expect(second.version).not.toBe(first.version);
    expect(fs.existsSync(path.join(dir, "skills", "pdf"))).toBe(false);

    expect((await removeIntegration()).state).toBe("missing");
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("notes hook events and gives a starting session its projAI context; the pump hands each event on once", async () => {
    await installIntegration(bundle, hostdFile);
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(repo);
    await run([fakeClaude, "--session-id", "s-1"], repo);
    const out = JSON.parse(fs.readFileSync(process.env.FAKE_CLAUDE_OUT!, "utf8").trim().split("\n").pop()!);
    expect(out.context).toBe("projAI session for s-1");
    expect(bridgeAnswers.find((a) => a.method === "context")?.params).toEqual({ sessionId: "s-1", cwd: repo });

    const got: HookEvent[] = [];
    const pump = new EventPump(async (events) => void got.push(...events), () => {}, eventsDir());
    await pump.pump();
    expect(got.map((e) => e.hook)).toEqual(["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"]);
    expect(got[1]).toMatchObject({ sessionId: "s-1", cwd: repo, prompt: "Fix the login bug" });
    await pump.pump();
    expect(got).toHaveLength(4);

    // Not delivered (projAI unreachable): kept for the next try.
    await run([fakeClaude, "--resume", "s-1"], repo);
    await expect(new EventPump(async () => Promise.reject(new Error("offline")), () => {}, eventsDir()).pump()).rejects.toThrow("offline");
    await pump.pump();
    expect(got.slice(4).map((e) => [e.hook, e.source ?? null])).toEqual([["SessionStart", "resume"], ["UserPromptSubmit", null], ["Stop", null], ["SessionEnd", null]]);
  });
});

describe("the MCP server", () => {
  it("offers the projAI tools in a project folder and passes calls through the bridge", async () => {
    const main = path.resolve(here, "../src/main.ts");
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), main, "mcp"], {
      cwd: tmp,
      env: { ...process.env, CLAUDE_PROJECT_DIR: "/work/app" },
    });
    const replies = new Map<number, Record<string, unknown>>();
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      buf += d;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const m = JSON.parse(buf.slice(0, nl)) as { id: number };
        replies.set(m.id, m);
        buf = buf.slice(nl + 1);
      }
    });
    const call = async (id: number, method: string, params: Record<string, unknown> = {}) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      for (let i = 0; i < 200 && !replies.has(id); i++) await new Promise((r) => setTimeout(r, 25));
      return replies.get(id) as { result: Record<string, unknown> };
    };
    try {
      expect((await call(1, "initialize", { protocolVersion: "2025-06-18" })).result).toMatchObject({ serverInfo: { name: "projai" }, capabilities: { tools: {} } });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      const tools = (await call(2, "tools/list")).result.tools as { name: string; inputSchema: { properties?: Record<string, unknown> } }[];
      expect(tools.map((t) => t.name)).toEqual(["read_issue", "comment_on_issue", "set_issue_status", "log_time_on_issue"]);
      expect(Object.keys(tools.find((t) => t.name === "log_time_on_issue")!.inputSchema.properties!)).toEqual(["hours", "comment"]);
      const r = await call(3, "tools/call", { name: "comment_on_issue", arguments: { body: "Done." } });
      expect(r.result).toEqual({ content: [{ type: "text", text: "ran comment_on_issue in /work/app" }], isError: false });
      const bad = await call(4, "tools/call", { name: "comment_on_issue", arguments: {} });
      expect(bad.result.isError).toBe(true);
    } finally {
      child.kill();
    }
  });
});
