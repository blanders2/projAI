// Verifies that a database from before chats (NOT NULL project_id/repo_id on sessions) is rebuilt to take chats, keeping its sessions and their events.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { Store } from "../src/store.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-store-chats-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("sessions table before chats", () => {
  it("is rebuilt without NOT NULL on project and location, keeping sessions and events", () => {
    const file = path.join(tmp, "hub.db");
    // A hub from before chats: made with the schema of the time, then upgraded as usual (columns added).
    const first = new Store(file);
    const project = first.createProject("Shop");
    const repo = first.addRepo({ projectId: project.id, hostId: "local", path: "/tmp/shop", name: "shop", kind: "folder", remoteUrl: null, identity: null });
    const old = first.createSession({ projectId: project.id, repoId: repo.id, agent: "claude", title: "Old one" });
    first.appendEvent(old.id, { kind: "user", text: "hello" });
    first.close();
    // Put back the old NOT NULL columns, as an older hub made them.
    const db = new DatabaseSync(file);
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'sessions'").get() as { sql: string };
    const oldSql = sql
      .replace(/^CREATE TABLE sessions/, "CREATE TABLE sessions_old")
      .replace(/project_id(\s+)TEXT REFERENCES/, "project_id$1TEXT NOT NULL REFERENCES")
      .replace(/repo_id(\s+)TEXT REFERENCES/, "repo_id$1TEXT NOT NULL REFERENCES");
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec(oldSql);
    db.exec("INSERT INTO sessions_old SELECT * FROM sessions; DROP TABLE sessions; ALTER TABLE sessions_old RENAME TO sessions;");
    const notNull = (db.prepare("PRAGMA table_info(sessions)").all() as { name: string; notnull: number }[]).filter((c) => c.notnull && c.name.endsWith("_id"));
    expect(notNull.map((c) => c.name).sort()).toEqual(["project_id", "repo_id"]);
    db.close();

    const store = new Store(file);
    const chat = store.createSession({ projectId: null, repoId: null, agentCwd: "/tmp/chat", agent: "claude", title: "A chat" });
    expect(store.getSession(chat.id)).toMatchObject({ projectId: null, repoId: null, agentCwd: "/tmp/chat" });
    expect(store.getSession(old.id)).toMatchObject({ projectId: project.id, repoId: repo.id, title: "Old one" });
    expect(store.listEvents(old.id).map((e) => e.event)).toEqual([{ kind: "user", text: "hello" }]);
    // Foreign keys still hold: removing the project removes its sessions (and their events), not the chat.
    store.removeProject(project.id);
    expect(store.getSession(old.id)).toBeUndefined();
    expect(store.listEvents(old.id)).toEqual([]);
    expect(store.getSession(chat.id)).toBeDefined();
    store.close();
  });
});
