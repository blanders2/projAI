import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Claude's desktop app on this computer, as far as projAI needs it: the app names its Code sessions itself
 * (`local_<uuid>`) and only opens those by link (`claude://code/continue?session=local_…`), not by Claude Code's own
 * session id. It keeps one file per session, `<config>/claude-code-sessions/<account>/<org>/local_<uuid>.json`, whose
 * `cliSessionId` is Claude Code's id (what projAI's hooks report). A deleted session leaves a `deleted_<uuid>` marker.
 */

/** The app's configuration folder (PROJAI_CLAUDE_APP_DIR overrides it, e.g. in tests). */
export function claudeAppDir(): string {
  if (process.env.PROJAI_CLAUDE_APP_DIR) return process.env.PROJAI_CLAUDE_APP_DIR;
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "Claude");
  if (process.platform === "win32") return path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Claude");
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "Claude");
}

const subdirs = (dir: string) => {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
};

/** The app's id (`local_…`) for the Claude Code session `cliSessionId`, if the app has it (and it isn't deleted). */
export function appSessionFor(cliSessionId: string): string | null {
  const root = path.join(claudeAppDir(), "claude-code-sessions");
  for (const account of subdirs(root)) {
    for (const org of subdirs(account)) {
      let names: string[];
      try {
        names = fs.readdirSync(org);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!/^local_[A-Za-z0-9-]{1,64}\.json$/.test(name)) continue;
        try {
          const s = JSON.parse(fs.readFileSync(path.join(org, name), "utf8")) as { sessionId?: unknown; cliSessionId?: unknown };
          if (s.cliSessionId !== cliSessionId || typeof s.sessionId !== "string") continue;
          if (names.includes(`deleted_${s.sessionId.replace(/^local_/, "")}`)) return null;
          return s.sessionId;
        } catch {
          /* a file being written, or not one of the app's */
        }
      }
    }
  }
  return null;
}
