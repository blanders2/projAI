import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { acpPrompt } from "../src/agents.ts";
import { listFiles, readMentions, searchFiles } from "../src/attachments.ts";
import { historyEvents, type HistoryMessage } from "../src/claudeMap.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-attach-"));
const git = (...args: string[]) => execFileSync("git", ["-C", tmp, ...args], { stdio: "ignore" });
fs.mkdirSync(path.join(tmp, "src/components"), { recursive: true });
fs.writeFileSync(path.join(tmp, "src/app.ts"), "export const app = 1;\n");
fs.writeFileSync(path.join(tmp, "src/components/AppShell.tsx"), "x");
fs.writeFileSync(path.join(tmp, "README.md"), "# hi\n");
fs.writeFileSync(path.join(tmp, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
fs.writeFileSync(path.join(tmp, "blob.bin"), Buffer.from([1, 0, 2]));
fs.writeFileSync(path.join(tmp, ".gitignore"), "ignored.log\n");
fs.writeFileSync(path.join(tmp, "ignored.log"), "x");
git("init", "-q");
git("add", "src/app.ts", "README.md", ".gitignore");

describe("@-mention files", () => {
  it("lists tracked and untracked files (not ignored ones) plus their folders, and searches them", async () => {
    const files = await listFiles(tmp);
    expect(files).toEqual(expect.arrayContaining(["src/app.ts", "README.md", "src/components/AppShell.tsx", "src/", "src/components/"]));
    expect(files).not.toContain("ignored.log");
    expect((await searchFiles(tmp, "app", 5))[0]).toBe("src/app.ts");
  });

  it("reads text files, images and folders; skips binaries and missing paths", async () => {
    const got = await readMentions(tmp, ["src/app.ts", "shot.png", "src", "blob.bin", "nope.ts"]);
    expect(got.map((m) => [m.path, m.kind])).toEqual([["src/app.ts", "text"], ["shot.png", "image"], ["src", "dir"], ["blob.bin", "skipped"]]);
    expect(got[0]).toMatchObject({ text: "export const app = 1;\n" });
    expect(got[1]).toMatchObject({ mimeType: "image/png", data: "iVBORw==" });
    expect(got[2]).toMatchObject({ entries: ["app.ts", "components/"] });
  });

  it("builds ACP prompt blocks according to what the agent supports", async () => {
    const mentions = await readMentions(tmp, ["src/app.ts"]);
    const uri = `file://${path.join(tmp, "src/app.ts")}`;
    expect(acpPrompt("hi", [], mentions, { image: false, embeddedContext: false })).toEqual([
      { type: "text", text: "hi" },
      { type: "resource_link", uri, name: "app.ts" },
    ]);
    expect(acpPrompt("hi", [{ mimeType: "image/png", data: "AA==" }], mentions, { image: true, embeddedContext: true })).toEqual([
      { type: "text", text: "hi" },
      { type: "image", mimeType: "image/png", data: "AA==" },
      { type: "resource", resource: { uri, mimeType: "text/plain", text: "export const app = 1;\n" } },
    ]);
  });
});

describe("Claude Code history", () => {
  const msg = (type: string, uuid: string, content: unknown, parent: string | null = null): HistoryMessage => ({
    type,
    uuid,
    message: { role: type, content },
    parent_tool_use_id: parent,
  });

  it("maps a saved conversation to transcript events with rewind ids and checkpoints", () => {
    const events = historyEvents(
      [
        msg("user", "u1", "Create a.txt"),
        msg("assistant", "a1", [{ type: "thinking", thinking: "easy" }, { type: "tool_use", id: "t1", name: "Write", input: { file_path: "/r/a.txt", content: "one" } }]),
        msg("assistant", "s1", [{ type: "text", text: "inside a subagent" }], "t0"),
        msg("user", "r1", [{ type: "tool_result", tool_use_id: "t1", content: "File created" }]),
        msg("assistant", "a2", [{ type: "text", text: "ok" }]),
        msg("user", "u2", "<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>"),
        msg("user", "o2", "<local-command-stdout>12% used</local-command-stdout>"),
        msg("user", "u3", [{ type: "text", text: "what is this?" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } }]),
        msg("assistant", "a3", [{ type: "text", text: "a cat" }]),
        msg("user", "x3", [{ type: "text", text: "[Request interrupted by user]" }]),
      ],
      "/r",
    );
    expect(events).toEqual([
      { kind: "user", text: "Create a.txt", messageId: "u1" },
      { kind: "update", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "easy" } } },
      expect.objectContaining({ kind: "update", update: expect.objectContaining({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Write a.txt", kind: "edit" }) }),
      {
        kind: "update",
        update: { sessionUpdate: "subagent_update", toolCallId: "t0", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "inside a subagent" } } },
      },
      { kind: "update", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } },
      { kind: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } },
      { kind: "turn_end", stopReason: "end_turn", checkpoint: "a2" },
      { kind: "user", text: "/context", messageId: "u2" },
      { kind: "update", update: { sessionUpdate: "command_output", text: "12% used" } },
      { kind: "turn_end", stopReason: "end_turn", checkpoint: "o2" },
      { kind: "user", text: "what is this?\n\n(1 image)", messageId: "u3" },
      { kind: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "a cat" } } },
      { kind: "turn_end", stopReason: "cancelled", checkpoint: "a3" },
    ]);
  });
});
