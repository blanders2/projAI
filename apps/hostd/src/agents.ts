import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import type {
  InitializeResponse,
  LoadSessionRequest,
  NewSessionRequest,
  NewSessionResponse,
  PromptRequest,
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import { pathToFileURL } from "node:url";
import {
  AGENTS,
  parseCommandOverride,
  type AgentAvailability,
  type AgentKind,
  type AgentLocations,
  type AgentQuestion,
  type PermissionOption,
  type PromptImage,
  type TurnStats,
} from "@projai/contracts";
import { mentionAsText, type MentionContent } from "./attachments.ts";
import { acpControls, configOption, readState, type AcpControlState } from "./acpControls.ts";
import { JsonRpcConnection, JsonRpcError } from "./jsonrpc.ts";

const ACP_PROTOCOL_VERSION = 1;
const isWindows = process.platform === "win32";

export interface AgentEvents {
  update(key: string, update: Record<string, unknown>, replay: boolean): void;
  permissionRequest(key: string, requestId: string, toolCall: Record<string, unknown> | null, options: PermissionOption[]): void;
  questionRequest(key: string, requestId: string, questions: AgentQuestion[]): void;
  exited(key: string, reason: string): void;
  /** Claude-only: a turn it started on its own began or ended (see `agent.selfTurn`). */
  selfTurn?(key: string, turn: { state: "started" } | { state: "ended"; stopReason: string; checkpoint: string | null; stats: TurnStats | null; error?: string }): void;
}

/** Finds an executable on PATH (with PATHEXT on Windows). */
export function which(cmd: string): string | null {
  const exts = isWindows ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean) : [""];
  const isFile = (p: string) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (cmd.includes("/") || cmd.includes("\\")) {
    for (const e of ["", ...exts]) if (isFile(cmd + e)) return cmd + e;
    return null;
  }
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    for (const e of exts) {
      const full = path.join(dir, cmd + e);
      if (isFile(full)) return full;
    }
  }
  return null;
}

export function resolveAgentCommand(kind: AgentKind): AgentAvailability {
  const spec = AGENTS[kind];
  const override = parseCommandOverride(process.env[`PROJAI_AGENT_${kind.toUpperCase()}`]);
  if (override) return { kind, available: which(override[0]!) !== null || existsSync(override[0]!), command: override, hint: spec.hint };
  for (const c of spec.candidates) if (which(c[0]!)) return { kind, available: true, command: c, hint: null };
  return { kind, available: false, command: spec.candidates[0]!, hint: spec.hint };
}

export function detectAgents(): AgentAvailability[] {
  return (Object.keys(AGENTS) as AgentKind[]).map(resolveAgentCommand);
}

class AgentProcess {
  readonly conn: JsonRpcConnection;
  acpSessionId: string | null = null;
  replaying = false;
  /** What the agent reported about its modes and config options (model picker). */
  controlState: AcpControlState = { modes: null, configOptions: null };
  /** What the agent accepts in prompts besides text (ACP promptCapabilities). */
  promptCaps = { image: false, embeddedContext: false };
  /** What to tell the agent about the session's other locations ahead of its next message (no system prompt support). */
  pendingContext: string | null = null;
  private permissions = new Map<string, (optionId: string | null) => void>();
  private nextPermission = 1;
  private stderrTail = "";
  private exited = false;
  /** Ended by stop(): its exit isn't news. */
  stopped = false;

  constructor(
    readonly key: string,
    readonly kind: AgentKind,
    readonly child: ChildProcess,
    private events: AgentEvents,
    log: (m: string) => void,
  ) {
    this.conn = new JsonRpcConnection(child.stdin!, child.stdout!);
    this.conn.onNotification = (method, params) => {
      if (method !== "session/update") return;
      const n = params as SessionNotification;
      if (n?.update && typeof n.update === "object") {
        const u = n.update as unknown as Record<string, unknown>;
        this.events.update(key, u, this.replaying);
        // Keep the model/mode pickers in sync when the agent changes them itself.
        if (u.sessionUpdate === "current_mode_update" && typeof u.currentModeId === "string" && this.controlState.modes) {
          this.controlState = { ...this.controlState, modes: { ...this.controlState.modes, currentModeId: u.currentModeId } };
          this.emitControls();
        } else if (u.sessionUpdate === "config_option_update") {
          this.controlState = readState(this.controlState, u);
          this.emitControls();
        }
      }
    };
    this.conn.onRequest = (method, params) => {
      if (method === "session/request_permission") return this.askPermission(params as RequestPermissionRequest);
      // We advertise no fs/terminal capabilities, so agents use their own tools.
      throw new JsonRpcError(-32601, `projAI does not implement ${method}`);
    };
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
      for (const line of chunk.split(/\r?\n/)) if (line.trim()) log(`[${kind} ${key.slice(0, 8)}] ${line.trim()}`);
    });
    const onExit = (why: string) => {
      if (this.exited) return;
      this.exited = true;
      this.cancelPermissions();
      this.conn.close(why);
      // Stopped on purpose (and maybe already replaced by a new process for the same session): nothing to report.
      if (!this.stopped) this.events.exited(key, why);
    };
    child.on("error", (err) => onExit(`could not start ${kind}: ${err.message}`));
    child.on("exit", (code, signal) => onExit(`${AGENTS[kind].label} exited (${signal ?? `code ${code}`})${this.lastStderr()}`));
  }

  emitControls() {
    if (this.replaying) return;
    const controls = acpControls(this.controlState);
    if (controls) this.events.update(this.key, { sessionUpdate: "controls_update", controls }, false);
  }

  lastStderr(): string {
    const lines = this.stderrTail.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(" ");
    return lines ? `: ${lines.slice(0, 600)}` : "";
  }

  private askPermission(req: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const requestId = String(this.nextPermission++);
    return new Promise((resolve) => {
      this.permissions.set(requestId, (optionId) => {
        this.permissions.delete(requestId);
        resolve({ outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } });
      });
      const options = (req.options ?? []).map((o) => ({ optionId: String(o.optionId), name: String(o.name), kind: String(o.kind) }));
      this.events.permissionRequest(this.key, requestId, (req.toolCall as unknown as Record<string, unknown>) ?? null, options);
    });
  }

  answerPermission(requestId: string, optionId: string | null) {
    const done = this.permissions.get(requestId);
    if (!done) throw new Error("That permission request is no longer pending");
    done(optionId);
  }

  /** ACP requires pending permission requests to be answered "cancelled" on cancel. */
  cancelPermissions() {
    for (const done of [...this.permissions.values()]) done(null);
  }

  kill() {
    if (this.exited || this.child.pid === undefined) return;
    if (isWindows) {
      // With shell:true the direct child is cmd.exe; take the whole tree down.
      spawnSync("taskkill", ["/pid", String(this.child.pid), "/T", "/F"], { windowsHide: true });
    } else this.child.kill("SIGTERM");
  }
}

/** Runs agent CLIs in ACP mode, one process per projAI session. */
export class AgentManager {
  private agents = new Map<string, AgentProcess>();

  constructor(
    private events: AgentEvents,
    private log: (m: string) => void,
  ) {}

  private get(key: string): AgentProcess {
    const a = this.agents.get(key);
    if (!a) throw new Error("The agent for this session is not running");
    return a;
  }

  async start(
    key: string,
    kind: AgentKind,
    cwd: string,
    loadSessionId: string | null,
    prefs: { model: string | null; mode: string | null; effort?: string | null; locations?: AgentLocations | null; extraContext?: string } = {
      model: null,
      mode: null,
    },
  ) {
    if (this.agents.has(key)) throw new Error("This session's agent is already running");
    if (!existsSync(cwd)) throw new Error(`Repository folder not found: ${cwd}`);
    const resolved = resolveAgentCommand(kind);
    const spec = AGENTS[kind];
    if (!resolved.available) throw new Error(`${spec.label} is not installed on this machine. ${spec.hint}`);

    const [cmd, ...args] = resolved.command;
    const child = spawn(cmd!, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
      shell: isWindows, // npm-installed CLIs are .cmd shims on Windows
      windowsHide: true,
    });
    const agent = new AgentProcess(key, kind, child, this.events, this.log);
    this.agents.set(key, agent);
    // Only forget it if it's still this session's agent (a stopped one may already have been replaced).
    const forget = () => this.agents.get(key) === agent && this.agents.delete(key);
    child.once("exit", forget);
    child.once("error", forget);

    try {
      const init = await agent.conn.request<InitializeResponse>("initialize", {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "projai", title: "projAI", version: "0.2.0" },
      });
      const canResume = init.agentCapabilities?.loadSession === true;
      const caps = init.agentCapabilities?.promptCapabilities;
      agent.promptCaps = { image: caps?.image === true, embeddedContext: caps?.embeddedContext === true };
      const info = init.agentInfo ? [init.agentInfo.name, init.agentInfo.version].filter(Boolean).join(" ") : null;
      // The session's other locations: extra directories and a note for the agent, where it supports them.
      const sessionCaps = (init.agentCapabilities as { sessionCapabilities?: { additionalDirectories?: unknown; systemPrompt?: unknown } } | undefined)
        ?.sessionCapabilities;
      const loc = prefs.locations;
      const extra: Record<string, unknown> = {};
      if (loc?.directories.length && sessionCaps?.additionalDirectories) extra.additionalDirectories = loc.directories;
      // What projAI tells the agent: its locations, and the skills it can use.
      const context = [loc?.context, prefs.extraContext].filter(Boolean).join("\n\n");
      if (context) {
        if (sessionCaps?.systemPrompt) extra.systemPrompt = { mode: "append", content: [{ type: "text", text: context }] };
        else agent.pendingContext = context;
      }

      let acpSessionId: string;
      if (loadSessionId) {
        if (!canResume) throw new Error(`${spec.label} cannot resume earlier sessions (no session/load support)`);
        agent.replaying = true;
        try {
          const res = await agent.conn.request("session/load", { sessionId: loadSessionId, cwd, mcpServers: [], ...extra } satisfies LoadSessionRequest);
          agent.controlState = readState(agent.controlState, res);
        } finally {
          agent.replaying = false;
        }
        acpSessionId = loadSessionId;
      } else {
        const res = await agent.conn.request<NewSessionResponse>("session/new", { cwd, mcpServers: [], ...extra } satisfies NewSessionRequest);
        acpSessionId = res.sessionId;
        agent.controlState = readState(agent.controlState, res);
      }
      agent.acpSessionId = acpSessionId;
      // Reapply the model and mode chosen earlier, where the agent still offers them.
      const offered = acpControls(agent.controlState);
      for (const [which, want] of [["mode", prefs.mode], ["model", prefs.model], ["effort", prefs.effort ?? null]] as const) {
        if (!want || !offered || offered[which] === want) continue;
        const list = which === "mode" ? offered.modes : which === "model" ? offered.models : (offered.efforts ?? []);
        if (!list.some((c) => c.id === want)) continue;
        const apply = which === "mode" ? this.setMode(key, want) : which === "model" ? this.setModel(key, want) : this.setEffort(key, want);
        await apply.catch((e: unknown) =>
          this.log(`[${kind}] could not restore ${which} ${want}: ${String(e)}`),
        );
      }
      return { acpSessionId, agentInfo: info, canResume, controls: acpControls(agent.controlState), acceptsImages: agent.promptCaps.image };
    } catch (err) {
      agent.kill();
      this.agents.delete(key);
      throw friendlyStartError(err, kind, agent.lastStderr());
    }
  }

  async prompt(key: string, text: string, images: PromptImage[] = [], mentions: MentionContent[] = []): Promise<{ stopReason: string }> {
    const a = this.get(key);
    if (images.length && !a.promptCaps.image) throw new Error(`${AGENTS[a.kind].label} doesn't accept images`);
    const blocks = acpPrompt(text, images, mentions, a.promptCaps);
    // Agents without a system prompt option hear about the session's locations with the next message.
    if (a.pendingContext) blocks.push({ type: "text", text: `<projai-context>\n${a.pendingContext}\n</projai-context>` });
    const res = await a.conn.request<PromptResponse>("session/prompt", {
      sessionId: a.acpSessionId!,
      prompt: blocks as PromptRequest["prompt"],
    } satisfies PromptRequest);
    a.pendingContext = null;
    return { stopReason: String(res?.stopReason ?? "end_turn") };
  }

  async setMode(key: string, mode: string) {
    const a = this.get(key);
    if (a.controlState.modes) {
      await a.conn.request("session/set_mode", { sessionId: a.acpSessionId, modeId: mode });
      a.controlState = { ...a.controlState, modes: { ...a.controlState.modes, currentModeId: mode } };
    } else {
      const opt = configOption(a.controlState, "mode");
      if (!opt) throw new Error(`${AGENTS[a.kind].label} has no modes to switch`);
      const res = await a.conn.request("session/set_config_option", { sessionId: a.acpSessionId, configId: opt.id, value: mode });
      a.controlState = readState(a.controlState, res);
    }
    a.emitControls();
  }

  setModel(key: string, model: string) {
    return this.setConfig(key, "model", model);
  }

  setEffort(key: string, effort: string) {
    return this.setConfig(key, "thought_level", effort);
  }

  private async setConfig(key: string, category: "model" | "thought_level", value: string) {
    const a = this.get(key);
    const opt = configOption(a.controlState, category);
    if (!opt) throw new Error(`${AGENTS[a.kind].label} doesn't offer a ${category === "model" ? "model" : "thinking level"} choice`);
    const res = await a.conn.request("session/set_config_option", { sessionId: a.acpSessionId, configId: opt.id, value });
    a.controlState = readState(a.controlState, res);
    if (!Array.isArray((res as { configOptions?: unknown } | null)?.configOptions)) {
      a.controlState = {
        ...a.controlState,
        configOptions: (a.controlState.configOptions ?? []).map((o) => (o === opt ? { ...o, currentValue: value } : o)),
      };
    }
    a.emitControls();
  }

  cancel(key: string) {
    const a = this.get(key);
    a.conn.notify("session/cancel", { sessionId: a.acpSessionId });
    a.cancelPermissions();
  }

  answerPermission(key: string, requestId: string, optionId: string | null) {
    this.get(key).answerPermission(requestId, optionId);
  }

  /** Ends the session's agent now: the session can start a new one at once, even before this one has exited. */
  stop(key: string) {
    const a = this.agents.get(key);
    if (!a) return;
    a.stopped = true;
    a.kill();
    this.agents.delete(key);
  }

  stopAll() {
    for (const a of this.agents.values()) a.kill();
  }
}

/**
 * ACP prompt blocks. Every agent takes text and resource links; images and embedded file contents only when the
 * agent says it supports them (promptCapabilities).
 */
export function acpPrompt(text: string, images: PromptImage[], mentions: MentionContent[], caps: { image: boolean; embeddedContext: boolean }) {
  const blocks: Record<string, unknown>[] = [{ type: "text", text }];
  for (const i of images) blocks.push({ type: "image", mimeType: i.mimeType, data: i.data });
  for (const m of mentions) {
    const uri = pathToFileURL(m.abs).href;
    if (m.kind === "text" && caps.embeddedContext) blocks.push({ type: "resource", resource: { uri, mimeType: "text/plain", text: m.text } });
    else if (m.kind === "image" && caps.image) blocks.push({ type: "image", mimeType: m.mimeType, data: m.data, uri });
    else if (m.kind === "dir") blocks.push({ type: "text", text: mentionAsText(m) });
    else if (m.kind === "skipped") blocks.push({ type: "text", text: mentionAsText(m) });
    else blocks.push({ type: "resource_link", uri, name: path.basename(m.abs) });
  }
  return blocks;
}

function friendlyStartError(err: unknown, kind: AgentKind, stderr: string): Error {
  const spec = AGENTS[kind];
  if (err instanceof JsonRpcError && (err.code === -32000 || /auth/i.test(err.message))) {
    return new Error(`${spec.label} needs you to sign in on this machine first (${err.message}). ${spec.hint}`);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return new Error(`${spec.label} failed to start: ${msg}${stderr && !msg.includes(stderr.slice(2, 40)) ? stderr : ""}`);
}
