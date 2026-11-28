#!/usr/bin/env node
// A stand-in for the `claude` CLI (and Claude's desktop app) in tests.
//
// - `plugin ...`: the plugin and marketplace commands projAI uses, keeping their state in $FAKE_CLAUDE_STATE.
// - A session (`[--session-id X | --resume X] [--add-dir D]...`, or `--url claude://code/...` as the desktop app
//   gets it): runs the installed projai plugin's hook commands like Claude Code would, in order, with hook-shaped
//   input on stdin. Steps come from $FAKE_CLAUDE_STEPS (JSON), default: start, one prompt, stop, end.
//   What the SessionStart hook printed (the projAI context) goes to $FAKE_CLAUDE_OUT, with the argv and cwd.
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const statePath = process.env.FAKE_CLAUDE_STATE;
const load = () => {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return { markets: {}, plugins: {} };
  }
};
const save = (s) => fs.writeFileSync(statePath, JSON.stringify(s, null, 2));
const args = process.argv.slice(2);

if (args[0] === "--version") {
  console.log("2.1.999 (Claude Code)");
  process.exit(0);
}

if (args[0] === "plugin") {
  const s = load();
  const [, a, b, c] = args;
  const versionOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, ".claude-plugin", "plugin.json"), "utf8")).version;
  if (a === "list") {
    console.log(JSON.stringify(Object.entries(s.plugins).map(([id, p]) => ({ id, version: p.version, enabled: p.enabled, scope: "user" }))));
  } else if (a === "marketplace" && b === "list") {
    console.log(JSON.stringify(Object.entries(s.markets).map(([name, dir]) => ({ name, source: "directory", path: dir }))));
  } else if (a === "marketplace" && b === "add") {
    const dir = path.resolve(c);
    const name = JSON.parse(fs.readFileSync(path.join(dir, ".claude-plugin", "marketplace.json"), "utf8")).name;
    s.markets[name] = dir;
    console.log(`Added marketplace ${name}`);
  } else if (a === "marketplace" && b === "update") {
    console.log("updated");
  } else if (a === "marketplace" && b === "remove") {
    delete s.markets[c];
  } else if (a === "install" || a === "update") {
    const [name, market] = b.split("@");
    const dir = s.markets[market];
    if (!dir) {
      console.error(`No marketplace ${market}`);
      process.exit(1);
    }
    s.plugins[b] = { version: versionOf(dir), enabled: true, dir, name };
  } else if (a === "enable") {
    s.plugins[b].enabled = true;
  } else if (a === "uninstall") {
    delete s.plugins[b];
  } else {
    console.error(`fake claude: unknown plugin command ${args.join(" ")}`);
    process.exit(1);
  }
  save(s);
  process.exit(0);
}

// ---- a session ---------------------------------------------------------------------------------------------
let cwd = process.cwd();
let sessionId = null;
let resume = false;
// Claude's desktop app names its sessions itself (local_<uuid>) and keeps one file per session, in $PROJAI_CLAUDE_APP_DIR.
const appDir = process.env.PROJAI_CLAUDE_APP_DIR ? path.join(process.env.PROJAI_CLAUDE_APP_DIR, "claude-code-sessions", "acct", "org") : null;
let appSession = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--session-id") sessionId = args[++i];
  else if (args[i] === "--resume") (sessionId = args[++i]), (resume = true);
  else if (args[i] === "--url") {
    const u = new URL(args[++i]);
    if (u.searchParams.get("folder")) cwd = u.searchParams.get("folder");
    const asked = u.searchParams.get("session");
    if (asked) {
      // Like the app: only its own ids open a session.
      const file = appDir && /^local_[\w-]+$/.test(asked) ? path.join(appDir, `${asked}.json`) : null;
      if (!file || !fs.existsSync(file)) {
        console.error(`the app has no session ${asked}`);
        process.exit(1);
      }
      const s = JSON.parse(fs.readFileSync(file, "utf8"));
      (sessionId = s.cliSessionId), (cwd = s.cwd), (resume = true), (appSession = asked);
    } else appSession = `local_${randomUUID()}`;
  }
}
sessionId ??= randomUUID();
if (appSession && appDir) {
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, `${appSession}.json`), JSON.stringify({ sessionId: appSession, cliSessionId: sessionId, cwd }));
}
// Claude Code's own history file (in $CLAUDE_CONFIG_DIR), where projAI reads a conversation: your prompts, and "Done."
// at each turn's end.
let parentUuid = null;
const history = (role, content) => {
  if (!process.env.CLAUDE_CONFIG_DIR) return;
  const real = fs.realpathSync(cwd);
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", real.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  const uuid = randomUUID();
  const base = { uuid, parentUuid, isSidechain: false, sessionId, cwd: real, userType: "external", entrypoint: "cli", version: "2.1.999", timestamp: new Date().toISOString() };
  const message =
    role === "user"
      ? { role, content }
      : { id: `m-${uuid}`, type: "message", role, model: "fake", content: [{ type: "text", text: content }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
  fs.appendFileSync(path.join(dir, `${sessionId}.jsonl`), `${JSON.stringify({ ...base, type: role, message })}\n`);
  parentUuid = uuid;
};

const plugin = Object.values(load().plugins).find((p) => p.name === "projai" && p.enabled);
const hooks = plugin ? JSON.parse(fs.readFileSync(path.join(plugin.dir, "hooks", "hooks.json"), "utf8")).hooks : {};
const runHook = (name, extra = {}) => {
  const command = hooks[name]?.[0]?.hooks?.[0]?.command;
  if (!command) return "";
  const input = JSON.stringify({ hook_event_name: name, session_id: sessionId, cwd, transcript_path: "/dev/null", ...extra });
  return execSync(command, { input, cwd, encoding: "utf8", shell: "/bin/sh" });
};

const steps = process.env.FAKE_CLAUDE_STEPS
  ? JSON.parse(process.env.FAKE_CLAUDE_STEPS)
  : [{ hook: "SessionStart" }, { hook: "UserPromptSubmit", prompt: "Fix the login bug" }, { hook: "Stop" }, { hook: "SessionEnd", reason: "exit" }];
const out = { argv: args, cwd, sessionId, context: null };
for (const step of steps) {
  if (step.wait) {
    await new Promise((r) => setTimeout(r, step.wait));
    continue;
  }
  const { hook, ...extra } = step;
  if (hook === "SessionStart") extra.source ??= resume ? "resume" : "startup";
  if (hook === "UserPromptSubmit") history("user", String(extra.prompt ?? ""));
  if (hook === "Stop") history("assistant", "Done.");
  const printed = runHook(hook, extra);
  if (hook === "SessionStart" && printed) out.context = JSON.parse(printed).hookSpecificOutput.additionalContext;
}
if (process.env.FAKE_CLAUDE_OUT) fs.appendFileSync(process.env.FAKE_CLAUDE_OUT, `${JSON.stringify(out)}\n`);
