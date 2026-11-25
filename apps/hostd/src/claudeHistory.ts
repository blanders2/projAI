import { getSessionMessages, listSessions } from "@anthropic-ai/claude-agent-sdk";
import { historyEvents } from "./claudeMap.ts";

/**
 * Claude Code's saved conversations for a folder (what `claude --resume` offers there), read from Claude's
 * files on this machine through the Agent SDK. Nothing is sent to Anthropic.
 */
export async function claudeSessions(cwd: string) {
  const list = await listSessions({ dir: cwd, limit: 50 });
  return {
    sessions: list
      .sort((a, b) => b.lastModified - a.lastModified)
      .map((s) => ({
        sessionId: s.sessionId,
        title: (s.customTitle || s.summary || s.firstPrompt || "Untitled").trim().slice(0, 200),
        firstPrompt: s.firstPrompt ? s.firstPrompt.slice(0, 300) : null,
        gitBranch: s.gitBranch || null,
        updatedAt: new Date(s.lastModified).toISOString(),
      })),
  };
}

export async function claudeHistory(cwd: string, sessionId: string) {
  const messages = await getSessionMessages(sessionId, { dir: cwd });
  if (!messages.length) throw new Error("That Claude Code session was not found on this machine");
  return { events: historyEvents(messages, cwd) };
}
