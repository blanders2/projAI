import type { Host, Session } from "@projai/contracts";
import { call } from "../hub.ts";
import { attempt } from "../ui.tsx";

/** Where Open takes a session: Claude's app (Claude, on this computer), else the agent's CLI in your terminal. */
export function openTarget(session: Session, host: Host | undefined, claudeOpenIn: "app" | "terminal"): "app" | "terminal" {
  return session.agent === "claude" && host?.kind === "local" && claudeOpenIn === "app" ? "app" : "terminal";
}

/** Opens the session in its agent; `where` overrides the usual place. Says so when it went elsewhere or started over. */
export function openSession(sessionId: string, where?: "app" | "terminal", prompt?: string) {
  return attempt(
    () => call("sessions.open", { sessionId, ...(where ? { in: where } : {}), ...(prompt ? { prompt } : {}) }),
    (r) => r.note ?? (where === "terminal" ? "Opened in your terminal" : "Opened"),
  );
}
