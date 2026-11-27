import os from "node:os";
import { HostdMethods, HubFromHostdMethods, RpcPeer, createLineDecoder, skillsContext, type Platform } from "@projai/contracts";
import { AgentManager, detectAgents, type AgentEvents } from "./agents.ts";
import { readMentions, searchFiles } from "./attachments.ts";
import { ClaudeDriver } from "./claude.ts";
import { claudeHistory, claudeSessions } from "./claudeHistory.ts";
import { workItemPlugin } from "./workItemTools.ts";
import { hashTree, readTree, renderArtifact, scanArtifacts, writeFiles } from "./artifacts.ts";
import { listDir } from "./fs.ts";
import { inside, runLocationTool } from "./locationFiles.ts";
import { installSkills, readSkills, scanSkills } from "./skills.ts";
import { augmentPath, installAgent } from "./install.ts";
import { readFiles } from "./compare.ts";
import { sshCheck } from "./sshCheck.ts";
import { detectVcs, vcsFor } from "./vcs/index.ts";

export const HOSTD_VERSION = "0.18.0";

if (process.argv.includes("--version")) {
  process.stdout.write(`${HOSTD_VERSION}\n`);
  process.exit(0);
}

/** Each session's repo folder: @-mentions are relative to it. */
const cwdOf = new Map<string, string>();
const log = (...args: unknown[]) => process.stderr.write(`[hostd] ${args.map(String).join(" ")}\n`);
// Over ssh, PATH is the bare non-interactive one: add your login shell's (or Windows user PATH) and installer folders.
if (!process.env.PROJAI_NO_PATH_AUGMENT) augmentPath();
const ok = { ok: true as const };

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
    "location.mentions": async ({ root, paths, exports }) => {
      const ok = paths.filter((p) => {
        try {
          inside(root, p);
          return true;
        } catch {
          return false;
        }
      });
      return { mentions: await readMentions(root, ok, exports ?? []) };
    },

    "agent.detect": () => ({ agents: detectAgents() }),
    "agent.install": async ({ agent }) => {
      const r = await installAgent(agent);
      // The installer may have made a new folder (e.g. ~/.local/bin): look again.
      augmentPath();
      return { ...r, agents: detectAgents() };
    },
    // Claude goes through the Agent SDK driver; every other agent through ACP.
    "agent.start": async ({ key, agent, cwd, loadSessionId, model, mode, effort, workItemTools, locations, skills, promptSuggestions }) => {
      // Skills from Settings → Skills: Claude loads them as a plugin; other agents are told where they are.
      const installed = skills?.files.length ? await installSkills(skills).catch((err: unknown) => (log(`could not install skills: ${String(err)}`), null)) : null;
      const prefs = {
        model: model ?? null,
        mode: mode ?? null,
        effort: effort ?? null,
        workItemTools: workItemTools ?? false,
        locations: locations ?? null,
        skillsPlugin: installed?.pluginDir ?? null,
        extraContext: installed ? skillsContext(installed.skills) : "",
        promptSuggestions: promptSuggestions ?? false,
      };
      cwdOf.set(key, cwd);
      return agent === "claude" ? claude.start(key, cwd, loadSessionId, prefs) : agents.start(key, agent, cwd, loadSessionId, prefs);
    },
    "agent.setModel": async ({ key, model }) => {
      await (claude.owns(key) ? claude.setModel(key, model) : agents.setModel(key, model));
      return ok;
    },
    "agent.setMode": async ({ key, mode }) => {
      await (claude.owns(key) ? claude.setMode(key, mode) : agents.setMode(key, mode));
      return ok;
    },
    "agent.setEffort": async ({ key, effort }) => {
      await (claude.owns(key) ? claude.setEffort(key, effort) : agents.setEffort(key, effort));
      return ok;
    },
    "agent.mcpStatus": async ({ key }) => {
      if (!claude.owns(key)) throw new Error("MCP server status is only available for Claude sessions");
      return { servers: await claude.mcpStatus(key) };
    },
    "agent.mcpAction": async ({ key, server, action }) => {
      if (!claude.owns(key)) throw new Error("MCP server status is only available for Claude sessions");
      return { servers: await claude.mcpAction(key, server, action) };
    },
    "agent.prompt": async ({ key, text, messageId, images, files, exports, mentions: fromElsewhere }) => {
      // Files in the session's locations on other computers were read there and come along ready.
      const mentions = [...(files?.length ? await readMentions(cwdOf.get(key) ?? process.cwd(), files, exports ?? []) : []), ...(fromElsewhere ?? [])];
      return claude.owns(key) ? claude.prompt(key, text, messageId, images, mentions) : agents.prompt(key, text, images, mentions);
    },
    "agent.steer": async ({ key, text, messageId, images, files, exports, mentions: fromElsewhere }) => {
      if (!claude.owns(key)) throw new Error("Only Claude sessions take messages while they work");
      const mentions = [...(files?.length ? await readMentions(cwdOf.get(key) ?? process.cwd(), files, exports ?? []) : []), ...(fromElsewhere ?? [])];
      claude.steer(key, text, messageId, images, mentions);
      return ok;
    },
    "agent.answer": ({ key, requestId, answers }) => {
      if (!claude.owns(key)) throw new Error("Only Claude sessions ask questions this way");
      claude.answerQuestion(key, requestId, answers);
      return ok;
    },
    "agent.rewind": ({ key, ...o }) => {
      if (!claude.owns(key)) throw new Error("Rewind is only available for Claude sessions");
      return claude.rewind(key, o);
    },
    "agent.cancel": async ({ key }) => {
      if (claude.owns(key)) await claude.cancel(key);
      else agents.cancel(key);
      return ok;
    },
    "agent.permission": ({ key, requestId, optionId }) => {
      if (claude.owns(key)) claude.answerPermission(key, requestId, optionId);
      else agents.answerPermission(key, requestId, optionId);
      return ok;
    },
    "agent.setWorkItemTools": async ({ key, enabled }) => {
      // Only Claude sessions have them so far (ACP agents would need a stdio MCP server).
      if (claude.owns(key)) await claude.setWorkItemTools(key, enabled);
      return ok;
    },
    "agent.stop": ({ key }) => {
      if (claude.owns(key)) claude.stop(key);
      else agents.stop(key);
      return ok;
    },
  },
});

// Agent activity flows to the hub as notifications (see HostdNotifications).
const events: AgentEvents = {
  update: (key, update, replay) => peer.notify("agent.update", { key, update, replay }),
  permissionRequest: (key, requestId, toolCall, options) => peer.notify("agent.permissionRequest", { key, requestId, toolCall, options }),
  questionRequest: (key, requestId, questions) => peer.notify("agent.questionRequest", { key, requestId, questions }),
  exited: (key, reason) => peer.notify("agent.exited", { key, reason }),
  selfTurn: (key, turn) => peer.notify("agent.selfTurn", { key, ...turn }),
};
const agents = new AgentManager(events, (m) => log(m));
const claude = new ClaudeDriver(events, (m) => log(m), undefined, {
  // The agents' work-item tools act through the hub, which holds the tracker credentials.
  forward: (key, tool, input) => peer.call("workItem.tool", { key, tool, input }, { timeoutMs: 120_000 }),
  // Location tools run on the computer holding the location (commands can take up to 10 minutes).
  forwardLocation: (key, tool, input) => peer.call("location.tool", { key, tool, input }, { timeoutMs: 660_000 }),
  plugin: () => {
    try {
      return workItemPlugin();
    } catch (err) {
      log(`could not write the projAI Claude plugin: ${String(err)}`);
      return null;
    }
  },
});

process.stdin.setEncoding("utf8");
process.stdin.on(
  "data",
  createLineDecoder(
    (msg) => void peer.receive(msg),
    (line) => log("ignoring non-JSON input:", line.slice(0, 200)),
  ),
);
// The hub owns our lifetime: when the pipe (or ssh session) closes, stop the agents and exit.
process.stdin.on("end", () => {
  agents.stopAll();
  claude.stopAll();
  process.exit(0);
});
log(`ready v${HOSTD_VERSION} on ${os.platform()} node ${process.version}`);
