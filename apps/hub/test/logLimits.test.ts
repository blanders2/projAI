import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { LogService } from "../src/logService.ts";
import { LOCAL_HOST_ID, Store } from "../src/store.ts";

/** Session logs stay within the limits in Settings: oldest first out, and (if set) none older than N days. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-loglimits-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("session log limits", () => {
  const store = new Store(":memory:");
  const project = store.createProject("Big");
  const repo = store.addRepo({ projectId: project.id, hostId: LOCAL_HOST_ID, path: tmp, name: "big", kind: "folder" });
  const item = { key: "local:1", ref: "local", title: "Noisy", url: null };
  const logs = new LogService(store, path.join(tmp, "data"), () => {}, () => {}, () => item);
  const session = (title: string) => {
    const s = store.createSession({ projectId: project.id, repoId: repo.id, agent: "gemini", title });
    // Random base64: about 1.1 MB per log once compressed.
    store.appendEvent(s.id, { kind: "user", text: randomBytes(1_100_000).toString("base64"), messageId: "m" });
    return s.id;
  };
  const files = () => fs.readdirSync(path.join(tmp, "data", "logs"), { recursive: true }).map(String).filter((f) => f.endsWith(".gz"));

  it("drops the oldest logs to stay under the size limit", async () => {
    store.saveHubSettings({ ...store.getHubSettings(), logs: { maxMB: 3, keepDays: 0 } });
    const ids: string[] = [];
    for (const t of ["first", "second", "third"]) {
      const id = session(t);
      await logs.save(id);
      ids.push(id);
    }
    expect(logs.list().map((l) => l.sessionTitle)).toEqual(["third", "second"]);
    expect(files()).toHaveLength(2);
    expect(logs.list().every((l) => l.bytes > 1_000_000)).toBe(true);
    // Saving again replaces a session's log rather than adding one.
    await logs.save(ids[2]!);
    expect(logs.list()).toHaveLength(2);
  });

  it("drops logs older than the day limit", () => {
    store.saveHubSettings({ ...store.getHubSettings(), logs: { maxMB: 100, keepDays: 7 } });
    store.database.prepare("UPDATE session_logs SET saved_at = ? WHERE session_title = 'second'").run(new Date(Date.now() - 8 * 86_400_000).toISOString());
    expect(logs.prune()).toBe(1);
    expect(logs.list().map((l) => l.sessionTitle)).toEqual(["third"]);
    expect(files()).toHaveLength(1);
  });
});
