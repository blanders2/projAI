// Test helpers for sessions in the agents' own apps: a fake `claude` (CLI and desktop app) whose hooks reach a test
// hub through the real projAI plugin, hostd's event pump and the bridge, all inside a temp folder.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { HubMethods, RpcPeer, Session } from "@projai/contracts";

const here = path.dirname(fileURLToPath(import.meta.url));
export const fakeClaude = path.join(here, "fake-claude.mjs");
const fakeTerminal = path.join(here, "fake-terminal.mjs");

const KEYS = [
  "PROJAI_HOSTD_HOME",
  "PROJAI_BRIDGE",
  "PROJAI_AGENT_CLAUDE",
  "FAKE_CLAUDE_STATE",
  "FAKE_CLAUDE_OUT",
  "FAKE_CLAUDE_STEPS",
  "PROJAI_TERMINAL",
  "PROJAI_OPENER",
  "PROJAI_CLAUDE_APP_DIR",
  "CLAUDE_CONFIG_DIR",
] as const;

/** Points hostd, the terminal and Claude's app at the fakes, under `tmp`. Call before starting the hub; returns a restore. */
export function useFakeClaude(tmp: string): () => void {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  Object.assign(process.env, {
    PROJAI_HOSTD_HOME: path.join(tmp, "hostd-home"),
    PROJAI_BRIDGE: path.join(tmp, "bridge.sock"),
    PROJAI_AGENT_CLAUDE: JSON.stringify([process.execPath, fakeClaude]),
    FAKE_CLAUDE_STATE: path.join(tmp, "claude-state.json"),
    FAKE_CLAUDE_OUT: path.join(tmp, "claude-out.jsonl"),
    PROJAI_TERMINAL: `${process.execPath} ${fakeTerminal}`,
    PROJAI_OPENER: `${process.execPath} ${fakeClaude} --url`,
    PROJAI_CLAUDE_APP_DIR: path.join(tmp, "claude-app"),
    CLAUDE_CONFIG_DIR: path.join(tmp, "claude-config"),
  });
  delete process.env.FAKE_CLAUDE_STEPS;
  return () => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
}

export type Step = { hook: string; [k: string]: unknown } | { wait: number };

/** What the next fake Claude session does (hook calls in order). Default: start, one prompt, stop, end. */
export function nextSession(steps: Step[] | null) {
  if (steps) process.env.FAKE_CLAUDE_STEPS = JSON.stringify(steps);
  else delete process.env.FAKE_CLAUDE_STEPS;
}

/** A session that starts, takes `prompt`, finishes its turn and closes. */
export const oneTurn = (prompt: string): Step[] => [{ hook: "SessionStart" }, { hook: "UserPromptSubmit", prompt }, { hook: "Stop" }, { hook: "SessionEnd", reason: "exit" }];

/** What the fake Claude sessions saw: their argv, folder, session id and the projAI context they were given. */
export function claudeRuns(tmp: string): { argv: string[]; cwd: string; sessionId: string; context: string | null }[] {
  const file = path.join(tmp, "claude-out.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/** Generous: each turn runs several real processes (terminal, claude, one node per hook), and the suite runs in parallel. */
export async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 30_000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

type Client = RpcPeer<HubMethods, Record<never, never>>;

/**
 * Runs one turn of a session the way it happens for real: projAI opens Claude in a terminal (the fake one), whose
 * hooks report the prompt and the turn's end. Resolves when projAI has recorded both.
 */
export async function runTurn(client: Client, sessionId: string, prompt: string, sessions: () => Session[]) {
  const before = (await client.call("sessions.transcript", { sessionId })).events.length;
  nextSession(oneTurn(prompt));
  await client.call("sessions.open", { sessionId, in: "terminal" });
  await until("the turn to be recorded", async () => (await client.call("sessions.transcript", { sessionId })).events.length >= before + 2);
  await until("the session to close", () => sessions().find((s) => s.id === sessionId)?.status === "stopped");
  nextSession(null);
}
