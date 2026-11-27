import { describe, expect, it } from "vitest";
import type { HostManager } from "../src/hostManager.ts";
import { SessionManager } from "../src/sessions.ts";
import { LOCAL_HOST_ID, Store } from "../src/store.ts";

/**
 * Turns Claude starts by itself (woken by a background command or a Monitor event): the session is busy while one
 * runs, messages you send meanwhile wait in the queue, and when it ends the session is free again and the queue
 * moves on. (Before, approving a tool in such a turn left the session "running" for good.)
 */

function setup() {
  const store = new Store(":memory:");
  const project = store.createProject("Scope");
  const repo = store.addRepo({ projectId: project.id, hostId: LOCAL_HOST_ID, path: "/tmp/scope", name: "scope", kind: "folder" });
  const prompts: string[] = [];
  const steered: Record<string, unknown>[] = [];
  let finishPrompt: ((r: { stopReason: string; checkpoint: string | null }) => void) | null = null;
  const handlers: Record<string, (p: Record<string, unknown>) => unknown> = {
    "agent.start": () => ({ acpSessionId: "claude-1", agentInfo: "claude", canResume: true, controls: null, acceptsImages: true }),
    "agent.prompt": (p) => {
      prompts.push(String(p.text));
      return new Promise((r) => (finishPrompt = r));
    },
    "agent.steer": (p) => {
      steered.push(p);
      return { ok: true };
    },
    "agent.permission": () => ({ ok: true }),
    "agent.stop": () => ({ ok: true }),
  };
  const hosts = {
    peer: async () => ({ call: async (method: string, params: Record<string, unknown>) => handlers[method]!(params) }),
  } as unknown as HostManager;
  const sessions = new SessionManager(store, hosts, () => {}, () => {}, () => {});
  const finish = () => finishPrompt!({ stopReason: "end_turn", checkpoint: null });
  return { store, sessions, repo, prompts, steered, finish };
}

const tick = () => new Promise((r) => setTimeout(r, 10));

describe("turns Claude starts by itself", () => {
  const t = setup();
  let id = "";
  const status = () => t.store.getSession(id)!.status;
  const notify = (method: string, params: Record<string, unknown>) => t.sessions.onHostNotification(LOCAL_HOST_ID, method, { key: id, ...params });

  it("marks the session busy, and free again when the turn ends, even after a tool approval", async () => {
    id = (await t.sessions.create(t.repo.id, "claude")).id;
    expect(status()).toBe("idle");
    notify("agent.selfTurn", { state: "started" });
    expect(status()).toBe("running");
    notify("agent.permissionRequest", { requestId: "1", toolCall: { title: "lsusb" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
    expect(status()).toBe("awaiting-approval");
    await t.sessions.respondPermission(id, "1", "allow");
    expect(status()).toBe("running");
    notify("agent.selfTurn", { state: "ended", stopReason: "end_turn", checkpoint: "entry-1", stats: null });
    expect(status()).toBe("idle");
    expect(t.store.listEvents(id).at(-1)?.event).toMatchObject({ kind: "turn_end", stopReason: "end_turn", checkpoint: "entry-1" });
  });

  it("queues your message during such a turn (when you ask) and sends it when the turn ends", async () => {
    notify("agent.selfTurn", { state: "started" });
    expect(await t.sessions.prompt(id, "stop the watcher", [], true)).toEqual({ queued: true });
    expect(t.prompts).toEqual([]);
    notify("agent.selfTurn", { state: "ended", stopReason: "end_turn", checkpoint: "entry-2", stats: null });
    await tick();
    expect(t.prompts).toEqual(["stop the watcher"]);
    expect(status()).toBe("running");
  });

  it("leaves your own turn's status alone while your message is on its way", async () => {
    // Claude's own turn ended just as your message went out: your turn is still running.
    notify("agent.selfTurn", { state: "started" });
    notify("agent.selfTurn", { state: "ended", stopReason: "end_turn", checkpoint: "entry-3", stats: null });
    expect(status()).toBe("running");
    t.finish();
    await tick();
    expect(status()).toBe("idle");
  });

  it("pauses the queue when you stop Claude's own turn", async () => {
    notify("agent.selfTurn", { state: "started" });
    await t.sessions.prompt(id, "later", [], true);
    notify("agent.selfTurn", { state: "ended", stopReason: "cancelled", checkpoint: "entry-4", stats: null });
    await tick();
    expect(status()).toBe("idle");
    expect(t.store.getSession(id)).toMatchObject({ queuePaused: true, queue: [expect.objectContaining({ text: "later" })] });
    expect(t.prompts).toEqual(["stop the watcher"]);
  });
});

describe("steering: messages sent while Claude works", () => {
  const t = setup();
  let id = "";
  const status = () => t.store.getSession(id)!.status;
  const notify = (method: string, params: Record<string, unknown>) => t.sessions.onHostNotification(LOCAL_HOST_ID, method, { key: id, ...params });
  const lastUser = () => t.store.listEvents(id).filter((e) => e.event.kind === "user").at(-1)?.event;

  it("goes straight to Claude during your turn, marked as steered", async () => {
    id = (await t.sessions.create(t.repo.id, "claude")).id;
    await t.sessions.prompt(id, "run the tests");
    expect(status()).toBe("running");
    expect(await t.sessions.prompt(id, "skip the slow ones")).toEqual({ queued: false, steered: true });
    expect(t.steered).toEqual([expect.objectContaining({ key: id, text: "skip the slow ones", messageId: expect.any(String) })]);
    expect(lastUser()).toMatchObject({ kind: "user", text: "skip the slow ones", steered: true, messageId: t.steered[0]!.messageId });
    // Still your turn: it ends when Claude's result for it comes.
    expect(t.prompts).toEqual(["run the tests"]);
    expect(status()).toBe("running");
    expect(t.store.getSession(id)!.queue).toEqual([]);
    t.finish();
    await tick();
    expect(status()).toBe("idle");
  });

  it("also during a turn Claude started itself, and while it waits for an approval", async () => {
    notify("agent.selfTurn", { state: "started" });
    expect(await t.sessions.prompt(id, "stop the watcher")).toMatchObject({ steered: true });
    notify("agent.permissionRequest", { requestId: "7", toolCall: { title: "kill" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
    expect(await t.sessions.prompt(id, "use pkill")).toMatchObject({ steered: true });
    expect(t.steered.map((s) => s.text)).toEqual(["skip the slow ones", "stop the watcher", "use pkill"]);
    await t.sessions.respondPermission(id, "7", "allow");
    notify("agent.selfTurn", { state: "ended", stopReason: "end_turn", checkpoint: "e", stats: null });
    expect(status()).toBe("idle");
  });

  it("sends a queued message into the running turn with Send now", async () => {
    notify("agent.selfTurn", { state: "started" });
    await t.sessions.prompt(id, "afterwards", [], true);
    const [item] = t.store.getSession(id)!.queue;
    await t.sessions.dequeue(id, item!.id, true);
    expect(t.steered.at(-1)).toMatchObject({ text: "afterwards" });
    expect(t.store.getSession(id)!.queue).toEqual([]);
    notify("agent.selfTurn", { state: "ended", stopReason: "end_turn", checkpoint: "e2", stats: null });
  });

  it("queues instead for agents that can't take messages mid-turn", async () => {
    const gemini = (await t.sessions.create(t.repo.id, "gemini")).id;
    await t.sessions.prompt(gemini, "first");
    expect(await t.sessions.prompt(gemini, "second")).toEqual({ queued: true });
    expect(t.steered.some((s) => s.key === gemini)).toBe(false);
  });
});
