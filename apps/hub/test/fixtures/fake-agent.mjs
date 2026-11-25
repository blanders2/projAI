// A scripted ACP agent built on the official SDK's agent side, so tests check
// projAI against a real protocol implementation. Behavior depends on the prompt:
//   "use tool"  -> tool call that needs permission, then a diff
//   "wait"      -> blocks until session/cancel
//   "crash"     -> exits mid-turn
//   "describe…" -> lists the prompt's content blocks (images, files)
//   anything else -> streams "Hello world"
// Session ids are persisted in $FAKE_AGENT_STATE so session/load works across restarts.
import fs from "node:fs";
import { Readable, Writable } from "node:stream";
import { agent, methods, ndJsonStream } from "@agentclientprotocol/sdk";

const stateFile = process.env.FAKE_AGENT_STATE;
const load = () => (stateFile && fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : {});
const save = (s) => stateFile && fs.writeFileSync(stateFile, JSON.stringify(s));
const cancelled = new Map(); // sessionId -> resolve fn
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (t) => ({ type: "text", text: t });
// Modes and a model option, like agents that support session/set_mode and config options.
const MODES = { currentModeId: "ask", availableModes: [{ id: "ask", name: "Ask" }, { id: "code", name: "Code", description: "Edits freely" }] };
const modelOption = (current) => ({
  id: "model", name: "Model", category: "model", type: "select", currentValue: current,
  options: [{ value: "small", name: "Small" }, { value: "large", name: "Large", description: "Slower, smarter" }],
});

const app = agent({ name: "fake-agent" })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true } },
    agentInfo: { name: "fake-agent", version: "1.0.0" },
    authMethods: [],
  }))
  .onRequest(methods.agent.session.new, async ({ client }) => {
    const s = load();
    const sessionId = `fake-${Object.keys(s).length + 1}-${process.pid}`;
    s[sessionId] = { history: [] };
    save(s);
    // Announce commands before answering, as some agents (and projAI's Claude driver) do.
    await client.notify(methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "review", description: "Review changes" }] },
    });
    return { sessionId, modes: MODES, configOptions: [modelOption("small")] };
  })
  .onRequest(methods.agent.session.setMode, () => ({}))
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => ({ configOptions: [modelOption(params.value)] }))
  .onRequest(methods.agent.session.load, async ({ params, client }) => {
    const s = load();
    if (!s[params.sessionId]) throw new Error(`unknown session ${params.sessionId}`);
    for (const h of s[params.sessionId].history) {
      await client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: { sessionUpdate: "user_message_chunk", content: text(h) },
      });
    }
    // A reloaded session starts from the defaults again; projAI reapplies the user's choices.
    return { modes: MODES, configOptions: [modelOption("small")] };
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => {
    cancelled.get(params.sessionId)?.();
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const sessionId = params.sessionId;
    const prompt = params.prompt.find((b) => b.type === "text")?.text ?? "";
    const s = load();
    s[sessionId]?.history.push(prompt);
    save(s);
    const update = (u) => client.notify(methods.client.session.update, { sessionId, update: u });

    if (prompt.startsWith("describe")) {
      const kinds = params.prompt.map((b) => (b.type === "resource" ? `resource:${b.resource.uri.split("/").pop()}:${b.resource.text.trim()}` : b.type === "image" ? `image:${b.mimeType}` : b.type));
      await update({ sessionUpdate: "agent_message_chunk", content: text(kinds.join(",")) });
      return { stopReason: "end_turn" };
    }

    if (prompt === "switch mode") {
      await update({ sessionUpdate: "current_mode_update", currentModeId: "code" });
      await update({ sessionUpdate: "agent_message_chunk", content: text("Switched to code mode") });
      return { stopReason: "end_turn" };
    }

    if (prompt === "crash") {
      await update({ sessionUpdate: "agent_message_chunk", content: text("about to crash") });
      setTimeout(() => process.exit(3), 20);
      return new Promise(() => {});
    }

    if (prompt === "wait") {
      await update({ sessionUpdate: "agent_message_chunk", content: text("waiting…") });
      await new Promise((resolve) => cancelled.set(sessionId, resolve));
      cancelled.delete(sessionId);
      return { stopReason: "cancelled" };
    }

    if (prompt === "use tool") {
      await update({ sessionUpdate: "plan", entries: [{ content: "Edit README", status: "in_progress", priority: "high" }] });
      await update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Edit README.md", kind: "edit", status: "pending" });
      const res = await client.request(methods.client.session.requestPermission, {
        sessionId,
        toolCall: { toolCallId: "t1", title: "Edit README.md", kind: "edit" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      if (res.outcome.outcome === "cancelled") return { stopReason: "cancelled" };
      if (res.outcome.optionId === "allow") {
        await update({
          sessionUpdate: "tool_call_update",
          toolCallId: "t1",
          status: "completed",
          content: [{ type: "diff", path: "README.md", oldText: "old", newText: "new" }],
        });
        await update({ sessionUpdate: "plan", entries: [{ content: "Edit README", status: "completed", priority: "high" }] });
        await update({ sessionUpdate: "agent_message_chunk", content: text("Edited.") });
      } else {
        await update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" });
        await update({ sessionUpdate: "agent_message_chunk", content: text("Okay, skipped.") });
      }
      return { stopReason: "end_turn" };
    }

    const turns = (load()[sessionId]?.history.length ?? 1);
    await update({ sessionUpdate: "usage_update", used: 1000 * turns, size: 200000, cost: { amount: 0.01 * turns, currency: "USD" } });
    await update({ sessionUpdate: "agent_thought_chunk", content: text("Thinking about it") });
    for (const chunk of ["Hel", "lo", " wor", "ld"]) {
      await update({ sessionUpdate: "agent_message_chunk", content: text(chunk) });
      await sleep(5);
    }
    return { stopReason: "end_turn" };
  });

app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
