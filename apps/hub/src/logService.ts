import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import zlib from "node:zlib";
import { slugify, transcriptMarkdown, type SessionLog, type StoredEvent } from "@projai/contracts";
import type { Store } from "./store.ts";

/**
 * Logs of sessions linked to work items (roadmap 17), kept on this computer only, never on the computers where the
 * work happens: gzip-compressed Markdown in `<dataDir>/logs/<project>/<item>/`, one file per session (saving again
 * replaces it), within the limits in Settings (total MB, and optionally days), oldest first out.
 */

type Row = Record<string, unknown>;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS session_logs (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL,
  item_key      TEXT NOT NULL,
  item_ref      TEXT NOT NULL,
  item_title    TEXT NOT NULL,
  session_id    TEXT NOT NULL UNIQUE,
  session_title TEXT NOT NULL,
  file          TEXT NOT NULL,
  bytes         INTEGER NOT NULL,
  saved_at      TEXT NOT NULL
);`;

const toLog = (r: Row): SessionLog => ({
  id: String(r.id),
  projectId: String(r.project_id),
  itemKey: String(r.item_key),
  itemRef: String(r.item_ref),
  itemTitle: String(r.item_title),
  sessionId: String(r.session_id),
  sessionTitle: String(r.session_title),
  bytes: Number(r.bytes),
  savedAt: String(r.saved_at),
});

export interface LogItem {
  key: string;
  ref: string;
  title: string;
  url: string | null;
}

export class LogService {
  private db: DatabaseSync;
  private dir: string;

  constructor(
    private store: Store,
    dataDir: string,
    private changed: () => void,
    private log: (m: string) => void,
    /** The session's main work item, if it has one. */
    private itemOf: (sessionId: string) => LogItem | null,
    /** The session's conversation from the agent's own history (null when it can't be read; projAI's record is used then). */
    private historyOf: (sessionId: string) => Promise<StoredEvent[] | null> = async () => null,
  ) {
    this.db = store.database;
    this.db.exec(SCHEMA);
    this.dir = path.join(dataDir, "logs");
  }

  list(): SessionLog[] {
    return (this.db.prepare("SELECT * FROM session_logs ORDER BY saved_at DESC").all() as Row[]).map(toLog);
  }

  /** Writes (or rewrites) a session's log; it must be linked to a work item. */
  async save(sessionId: string): Promise<SessionLog> {
    if (!this.store.getSession(sessionId)) throw new Error("No such session");
    if (!this.itemOf(sessionId)) throw new Error("This session isn't linked to an issue, so no log is kept for it");
    const events = (await this.historyOf(sessionId).catch(() => null)) ?? this.store.listEvents(sessionId);
    const session = this.store.getSession(sessionId);
    const item = this.itemOf(sessionId);
    if (!session || !item) throw new Error("The session or its issue went away");
    // Chats can't have an issue, so they never get here; still, nothing below assumes a project.
    const project = session.projectId ? this.store.getProject(session.projectId) : undefined;
    const r = session.repoId ? this.store.getRepo(session.repoId) : undefined;
    const h = r ? this.store.getHost(r.hostId) : undefined;
    const where = r ? `${r.name} (${r.path} on ${h?.kind === "local" ? "this computer" : (h?.name ?? "?")})` : "a removed location";
    const head = `> Issue: ${item.ref === "local" ? "" : `${item.ref} `}${item.title}${item.url ? ` (${item.url})` : ""}\n> Project: ${project?.name ?? "?"}\n\n`;
    const md = head + transcriptMarkdown(session, events, where);
    const data = zlib.gzipSync(md, { level: 9 });
    const rel = path.join(slugify(project?.name ?? "project", 40) || "project", slugify(`${item.ref === "local" ? "" : item.ref} ${item.title}`, 60) || "item", `${slugify(session.title, 50) || "session"}-${session.id.slice(0, 8)}.md.gz`);
    const file = path.join(this.dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    const existing = this.db.prepare("SELECT id, file FROM session_logs WHERE session_id = ?").get(sessionId) as Row | undefined;
    const id = existing ? String(existing.id) : randomUUID();
    if (existing && String(existing.file) !== rel) fs.rmSync(path.join(this.dir, String(existing.file)), { force: true });
    this.db
      .prepare(
        `INSERT INTO session_logs (id, project_id, item_key, item_ref, item_title, session_id, session_title, file, bytes, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET item_key = excluded.item_key, item_ref = excluded.item_ref, item_title = excluded.item_title,
           session_title = excluded.session_title, file = excluded.file, bytes = excluded.bytes, saved_at = excluded.saved_at`,
      )
      .run(id, session.projectId, item.key, item.ref, item.title, sessionId, session.title, rel, data.length, new Date().toISOString());
    this.prune();
    this.changed();
    return this.list().find((l) => l.id === id) ?? this.list()[0]!;
  }

  /** Saves the log if the session has a work item; never fails (used on completing and deleting sessions). */
  async trySave(sessionId: string): Promise<void> {
    try {
      if (this.itemOf(sessionId)) await this.save(sessionId);
    } catch (err) {
      this.log(`[logs] couldn't save the log of ${sessionId.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  remove(id: string) {
    const r = this.db.prepare("SELECT file FROM session_logs WHERE id = ?").get(id) as Row | undefined;
    if (r) fs.rmSync(path.join(this.dir, String(r.file)), { force: true });
    this.db.prepare("DELETE FROM session_logs WHERE id = ?").run(id);
    this.changed();
  }

  /** Keeps within the limits: older than `keepDays` go, then the oldest until the total fits `maxMB`. */
  prune() {
    const { maxMB, keepDays } = this.store.getHubSettings().logs;
    const all = this.list(); // newest first
    const drop = new Set<string>();
    if (keepDays > 0) {
      const cutoff = Date.now() - keepDays * 86_400_000;
      for (const l of all) if (Date.parse(l.savedAt) < cutoff) drop.add(l.id);
    }
    let total = all.filter((l) => !drop.has(l.id)).reduce((a, l) => a + l.bytes, 0);
    for (const l of [...all].reverse()) {
      if (total <= maxMB * 1024 * 1024) break;
      if (drop.has(l.id)) continue;
      drop.add(l.id);
      total -= l.bytes;
    }
    for (const id of drop) {
      const r = this.db.prepare("SELECT file FROM session_logs WHERE id = ?").get(id) as Row | undefined;
      if (r) fs.rmSync(path.join(this.dir, String(r.file)), { force: true });
      this.db.prepare("DELETE FROM session_logs WHERE id = ?").run(id);
    }
    if (drop.size) this.log(`[logs] removed ${drop.size} old log(s) to stay within the limits`);
    return drop.size;
  }

  /** For downloading: the log as Markdown text. */
  read(id: string): { name: string; text: string } | null {
    const r = this.db.prepare("SELECT file FROM session_logs WHERE id = ?").get(id) as Row | undefined;
    if (!r) return null;
    const file = path.join(this.dir, String(r.file));
    if (!fs.existsSync(file)) return null;
    return { name: path.basename(String(r.file)).replace(/\.gz$/, ""), text: zlib.gunzipSync(fs.readFileSync(file)).toString("utf8") };
  }
}
