import os from "node:os";
import path from "node:path";
import { HostdMethods, HubFromHostdMethods, LocationToolName, RpcPeer, WorkItemToolName, createLineDecoder, type Platform } from "@projai/contracts";
import { searchFiles } from "./attachments.ts";
import { serveBridge } from "./bridge.ts";
import { claudeHistory, claudeSessions } from "./claudeHistory.ts";
import { hashTree, readTree, renderArtifact, scanArtifacts, writeFiles } from "./artifacts.ts";
import { listDir } from "./fs.ts";
import { installIntegration, integrationStatus, removeIntegration } from "./integration.ts";
import { runLocationTool } from "./locationFiles.ts";
import { runMcpServer } from "./mcpStdio.ts";
import { EventPump, prepareLaunch } from "./native.ts";
import { readSkills, scanSkills } from "./skills.ts";
import { augmentPath, installAgent } from "./install.ts";
import { readFiles } from "./compare.ts";
import { sshCheck } from "./sshCheck.ts";
import { detectVcs, vcsFor } from "./vcs/index.ts";
import { detectAgents } from "./which.ts";

export const HOSTD_VERSION = "0.19.0";

if (process.argv.includes("--version")) {
  process.stdout.write(`${HOSTD_VERSION}\n`);
  process.exit(0);
}

// `hostd mcp`: the MCP server of projAI's Claude plugin, started by Claude Code (not the daemon).
if (process.argv[2] === "mcp") runMcpServer(HOSTD_VERSION);
else startDaemon();

function startDaemon() {
const log = (...args: unknown[]) => process.stderr.write(`[hostd] ${args.map(String).join(" ")}\n`);
// Over ssh, PATH is the bare non-interactive one: add your login shell's (or Windows user PATH) and installer folders.
if (!process.env.PROJAI_NO_PATH_AUGMENT) augmentPath();
const ok = { ok: true as const };
/** This bundle, copied into the plugin for its MCP server. */
const selfFile = path.resolve(process.argv[1] ?? "");

const peer: RpcPeer<typeof HubFromHostdMethods, typeof HostdMethods> = new RpcPeer({
  send: (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`),
  localTable: HostdMethods,
  handlers: {
    ping: () => ({
      version: HOSTD_VERSION,
      platform: os.platform() as Platform,
      hostname: os.hostname(),
      nodeVersion: process.version,
      home: os.homedir(),
    }),
    "vcs.detect": async ({ path }) => ({ vcs: await detectVcs(path) }),
    "vcs.status": ({ vcs, path, fetch }) => vcsFor(vcs).status(path, fetch),
    "git.sshCheck": ({ server }) => sshCheck(server),
    "vcs.changes": ({ vcs, path, base }) => vcsFor(vcs).changes(path, base),
    "vcs.show": ({ vcs, path, rev, files }) => vcsFor(vcs).show(path, rev, files),
    "fs.readFiles": ({ root, files, maxBytes }) => readFiles(root, files, maxBytes),
    "skills.scan": ({ dir }) => scanSkills(dir),
    "skills.read": ({ dir }) => readSkills(dir),
    "vcs.checkoutAdd": ({ vcs, path, dir, branch, serverBranch }) => vcsFor(vcs).checkoutAdd(path, dir, branch, { serverBranch }),
    "vcs.checkoutState": ({ vcs, dir }) => vcsFor(vcs).checkoutState(dir),
    "vcs.checkoutRemove": async ({ vcs, path, dir, force }) => {
      await vcsFor(vcs).checkoutRemove(path, dir, force);
      return ok;
    },
    "fs.list": ({ path }) => listDir(path),
    "fs.searchFiles": async ({ path, query, limit }) => ({ files: await searchFiles(path, query, limit) }),
    "claude.sessions": ({ cwd }) => claudeSessions(cwd),
    "artifacts.scan": ({ path, rules }) => scanArtifacts(path, rules),
    "artifacts.render": ({ file, command, maxBytes }) => renderArtifact(file, command, maxBytes),
    "fs.readTree": ({ dir, maxBytes }) => readTree(dir, maxBytes),
    "fs.hashTree": ({ dir }) => hashTree(dir),
    "fs.writeFiles": async ({ dir, files }) => {
      await writeFiles(dir, files);
      return ok;
    },
    "claude.history": ({ cwd, sessionId }) => claudeHistory(cwd, sessionId),
    // A session's agent on another computer works in a location here.
    "location.tool": ({ root, tool, input }) => runLocationTool(root, tool, input),

    "agent.detect": () => ({ agents: detectAgents() }),
    "agent.install": async ({ agent }) => {
      const r = await installAgent(agent);
      // The installer may have made a new folder (e.g. ~/.local/bin): look again.
      augmentPath();
      return { ...r, agents: detectAgents() };
    },
    "native.prepare": (o) => prepareLaunch(o),
    "integration.status": () => integrationStatus(),
    "integration.install": ({ skills }) => installIntegration(skills, selfFile),
    "integration.remove": () => removeIntegration(),
  },
});

// Hook events from Claude sessions here go to the hub, which may not be listening yet: retried until taken.
const pump = new EventPump(async (events) => {
  await peer.call("native.events", { events }, { timeoutMs: 60_000 });
}, (m) => log(m));

// The plugin's hook script and MCP server ask through the bridge; the hub answers.
const closeBridge = serveBridge(async (method, params) => {
  const cwd = typeof params.cwd === "string" ? params.cwd : "";
  if (method === "context") {
    return peer.call("native.context", { sessionId: String(params.sessionId ?? ""), cwd }, { timeoutMs: 4000 });
  }
  if (method === "scope") return peer.call("native.scope", { cwd }, { timeoutMs: 4000 });
  if (method === "tool") {
    const input = (params.input ?? {}) as Record<string, unknown>;
    if (params.kind === "workItem") return peer.call("workItem.tool", { cwd, tool: WorkItemToolName.parse(params.tool), input }, { timeoutMs: 120_000 });
    // Location tools run on the computer holding the location (commands can take up to 10 minutes).
    return peer.call("location.tool", { cwd, tool: LocationToolName.parse(params.tool), input }, { timeoutMs: 660_000 });
  }
  throw new Error(`Unknown bridge method ${method}`);
}, (m) => log(m));

process.stdin.setEncoding("utf8");
process.stdin.on(
  "data",
  createLineDecoder(
    (msg) => void peer.receive(msg),
    (line) => log("ignoring non-JSON input:", line.slice(0, 200)),
  ),
);
// The hub owns our lifetime: when the pipe (or ssh session) closes, exit. Sessions run on in their own apps.
process.stdin.on("end", () => {
  pump.stop();
  closeBridge();
  process.exit(0);
});
pump.start();
log(`ready v${HOSTD_VERSION} on ${os.platform()} node ${process.version}`);
}
