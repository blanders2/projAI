// A scripted ACP agent built on the official SDK's agent side, so tests check
// projAI against a real protocol implementation. Behavior depends on the prompt:
//   "use tool"  -> tool call that needs permission, then a diff
//   "wait"      -> blocks until session/cancel
//   "crash"     -> exits mid-turn
//   "describe…" -> lists the prompt's content blocks (images, files)
//   "subagent"  -> a subagent tool card with steps and task progress, then a compaction notice
//   "where"     -> the session's additional directories and the projAI context note it was sent, if any
//   "suggest"   -> replies, then sends a prompt suggestion ("Run the tests") after the turn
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

const thoughtOption = (current) => ({
  id: "thinking", name: "Thinking", category: "thought_level", type: "select", currentValue: current,
  options: [{ value: "light", name: "Light" }, { value: "deep", name: "Deep" }],
});
let thought = "light";

const app = agent({ name: "fake-agent" })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: 1,
    // Additional directories yes, a system prompt no (so projAI sends its locations note with a message).
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true }, sessionCapabilities: { additionalDirectories: {} } },
    agentInfo: { name: "fake-agent", version: "1.0.0" },
    authMethods: [],
  }))
  .onRequest(methods.agent.session.new, async ({ params, client }) => {
    const s = load();
    const sessionId = `fake-${Object.keys(s).length + 1}-${process.pid}`;
    s[sessionId] = { history: [], dirs: params.additionalDirectories ?? [] };
    save(s);
    // Announce commands before answering, as some agents (and projAI's Claude driver) do.
    await client.notify(methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "review", description: "Review changes" }] },
    });
    return { sessionId, modes: MODES, configOptions: [modelOption("small"), thoughtOption(thought)] };
  })
  .onRequest(methods.agent.session.setMode, () => ({}))
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
    if (params.configId === "thinking") thought = params.value;
    return { configOptions: [modelOption(params.configId === "model" ? params.value : "small"), thoughtOption(thought)] };
  })
  .onRequest(methods.agent.session.load, async ({ params, client }) => {
    const s = load();
    if (!s[params.sessionId]) throw new Error(`unknown session ${params.sessionId}`);
    s[params.sessionId].dirs = params.additionalDirectories ?? [];
    save(s);
    for (const h of s[params.sessionId].history) {
      await client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: { sessionUpdate: "user_message_chunk", content: text(h) },
      });
    }
    // A reloaded session starts from the defaults again; projAI reapplies the user's choices.
    thought = "light";
    return { modes: MODES, configOptions: [modelOption("small"), thoughtOption(thought)] };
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

    if (prompt === "where") {
      const note = params.prompt.find((b) => b.type === "text" && b.text.startsWith("<projai-context>"));
      const dirs = (s[sessionId]?.dirs ?? []).join(",") || "none";
      await update({ sessionUpdate: "agent_message_chunk", content: text(`dirs: ${dirs} | note: ${note ? note.text.split("\n").slice(1, -1).join(" / ") : "none"}`) });
      return { stopReason: "end_turn" };
    }
    if (prompt.startsWith("describe")) {
      const kinds = params.prompt.map((b) => (b.type === "resource" ? `resource:${b.resource.uri.split("/").pop()}:${b.resource.text.trim()}` : b.type === "image" ? `image:${b.mimeType}` : b.type));
      await update({ sessionUpdate: "agent_message_chunk", content: text(kinds.join(",")) });
      return { stopReason: "end_turn" };
    }

    if (prompt === "subagent") {
      const sub = (u) => update({ sessionUpdate: "subagent_update", toolCallId: "a1", update: u });
      await update({ sessionUpdate: "tool_call", toolCallId: "a1", title: "Subagent: Find the tests", kind: "think", status: "pending" });
      await update({ sessionUpdate: "task_update", taskId: "t1", toolCallId: "a1", status: "running", description: "Find the tests", taskType: "local_agent", background: false });
      await sub({ sessionUpdate: "agent_message_chunk", content: text("I'll search for test files.") });
      await sub({ sessionUpdate: "tool_call", toolCallId: "g1", title: "Find **/*.test.ts", kind: "search", status: "pending" });
      await sub({ sessionUpdate: "tool_call_update", toolCallId: "g1", status: "completed" });
      await sub({ sessionUpdate: "tool_call", toolCallId: "r1", title: "Read apps/hub/test/sessions.e2e.test.ts", kind: "read", status: "pending" });
      await sub({ sessionUpdate: "tool_call_update", toolCallId: "r1", status: "completed" });
      await update({ sessionUpdate: "task_update", taskId: "t1", status: "completed", summary: "Found 12 test files across 4 packages", tokens: 18400, toolUses: 2, durationMs: 9300 });
      await update({ sessionUpdate: "tool_call_update", toolCallId: "a1", status: "completed" });
      await update({ sessionUpdate: "tool_call", toolCallId: "b1", title: "Run the dev server", kind: "execute", status: "completed" });
      await update({ sessionUpdate: "task_update", taskId: "t2", toolCallId: "b1", status: "running", description: "pnpm dev", taskType: "local_bash", background: true });
      await update({ sessionUpdate: "compacted", trigger: "auto", preTokens: 151000, postTokens: 21000 });
      await update({ sessionUpdate: "agent_message_chunk", content: text("There are 12 test files.") });
      return { stopReason: "end_turn" };
    }

    // Like Claude's prompt suggestions: a guess at the next message, sent just after the turn ends.
    if (prompt === "suggest") {
      await update({ sessionUpdate: "agent_message_chunk", content: text("Done.") });
      setTimeout(() => void update({ sessionUpdate: "prompt_suggestion", suggestion: "Run the tests" }), 100);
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
