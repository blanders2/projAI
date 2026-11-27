// A hub restart stops every session, and sessions it caught mid-turn get a note that ends the cut-off turn.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { reduceTranscript } from "@projai/contracts";
import { LOCAL_HOST_ID, Store } from "../src/store.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-restart-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

it("ends the turn a restart cut off, so its tool stops spinning", () => {
  const file = path.join(tmp, "hub.db");
  let store = new Store(file);
  const project = store.createProject("Scope");
  const repo = store.addRepo({ projectId: project.id, hostId: LOCAL_HOST_ID, path: tmp, name: "scope", kind: "folder" });
  const working = store.createSession({ projectId: project.id, repoId: repo.id, agent: "claude", title: "Scope" });
  const waiting = store.createSession({ projectId: project.id, repoId: repo.id, agent: "claude", title: "Idle" });
  store.updateSession(working.id, { status: "running" });
  store.updateSession(waiting.id, { status: "idle" });
  store.appendEvent(working.id, { kind: "user", text: "take a screenshot" });
  store.appendEvent(working.id, {
    kind: "update",
    update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Take a screenshot", kind: "execute", status: "pending" },
  });
  store.close();

  store = new Store(file);
  expect(store.getSession(working.id)!.status).toBe("stopped");
  expect(store.getSession(waiting.id)!.status).toBe("stopped");
  const { items } = reduceTranscript(store.listEvents(working.id));
  expect(items.find((i) => i.type === "tool")).toMatchObject({ title: "Take a screenshot", status: "failed" });
  expect(items.at(-1)).toMatchObject({ type: "error", message: expect.stringContaining("restarted") });
  // An idle session had no turn to cut off: nothing added.
  expect(store.listEvents(waiting.id)).toEqual([]);
  store.close();
});
