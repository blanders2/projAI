import { execFileSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
// @ts-expect-error http_ece ships no types
import ece from "http_ece";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";
import { nextSession, runTurn, useFakeClaude } from "./fixtures/nativeSessions.ts";

/**
 * Web Push end to end: the hub encrypts and sends to a local HTTPS stand-in
 * for a push service; the test decrypts with the "browser's" keys, exactly as
 * a real browser would, and checks the content and headers.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-push-"));
let restore: () => void = () => {};
let snap: Snapshot | null = null;

interface Delivery {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}
const deliveries: Delivery[] = [];
let pushServer: https.Server;
let pushBase = "";
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let repoId = "";

// A "browser": its own key pair and auth secret, as PushManager.subscribe() would create.
const browser = createECDH("prime256v1");
browser.generateKeys();
const authSecret = randomBytes(16);
const keys = { p256dh: browser.getPublicKey().toString("base64url"), auth: authSecret.toString("base64url") };

function decrypt(d: Delivery): Record<string, string> {
  const plain = ece.decrypt(d.body, { version: "aes128gcm", privateKey: browser, authSecret }) as Buffer;
  return JSON.parse(plain.toString("utf8")) as Record<string, string>;
}

async function until<T>(what: string, fn: () => T | undefined | null | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

beforeAll(async () => {
  // Self-signed certificate for the fake push service.
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
    "-keyout", path.join(tmp, "key.pem"), "-out", path.join(tmp, "cert.pem"), "-days", "1", "-subj", "/CN=localhost",
  ], { stdio: "ignore" });
  pushServer = https.createServer(
    { key: fs.readFileSync(path.join(tmp, "key.pem")), cert: fs.readFileSync(path.join(tmp, "cert.pem")) },
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        deliveries.push({ path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks) });
        res.writeHead(req.url?.startsWith("/gone") ? 410 : 201).end();
      });
    },
  );
  await new Promise<void>((r) => pushServer.listen(0, "127.0.0.1", r));
  pushBase = `https://127.0.0.1:${(pushServer.address() as { port: number }).port}`;

  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  restore = useFakeClaude(tmp);

  hub = await startHub({
    port: 0,
    dataDir: path.join(tmp, "data"),
    webDist: null,
    log: () => {},
    pushAgent: new https.Agent({ rejectUnauthorized: false }),
  });
  ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws`);
  client = new RpcPeer<typeof HubMethods>({
    send: (m) => ws.send(JSON.stringify(m)),
    onNotification: (method, params) => {
      if (method === "snapshot") snap = params as Snapshot;
    },
  });
  ws.on("message", (d) => void client.receive(JSON.parse(String(d)) as WireMessage));
  await new Promise((r, j) => {
    ws.once("open", r);
    ws.once("error", j);
  });
  await client.call("integration.install", { hostId: "local" });
  const project = await client.call("projects.create", { name: "P" });
  repoId = (await client.call("repos.add", { projectId: project.id, hostId: "local", path: repo, name: null })).id;
});

afterAll(async () => {
  ws?.close();
  await hub?.close();
  await new Promise<void>((r) => pushServer.close(() => r()));
  restore();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("push notifications", () => {
  it("has a stable VAPID public key", async () => {
    const { publicKey } = await client.call("push.config", {});
    expect(Buffer.from(publicKey, "base64url")).toHaveLength(65); // uncompressed P-256 point
    expect((await client.call("push.config", {})).publicKey).toBe(publicKey);
  });

  it("sends an encrypted test notification with VAPID auth", async () => {
    const endpoint = `${pushBase}/ok/1`;
    await client.call("push.subscribe", { subscription: { endpoint, keys } });
    await client.call("push.test", { endpoint });
    const d = await until("delivery", () => deliveries.find((x) => x.path === "/ok/1"));
    expect(d.headers["content-encoding"]).toBe("aes128gcm");
    expect(d.headers.ttl).toBe("3600");
    expect(d.headers.urgency).toBe("high");
    const { publicKey } = await client.call("push.config", {});
    expect(String(d.headers.authorization)).toMatch(new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${publicKey}$`));
    expect(decrypt(d)).toEqual({
      title: "projAI notifications are on",
      body: "You'll get a notification like this when an agent needs your approval.",
      tag: "projai-test",
      url: "/",
    });
  });

  it("notifies every browser when an agent needs approval, and drops expired subscriptions", async () => {
    await client.call("push.subscribe", { subscription: { endpoint: `${pushBase}/gone/2`, keys } });
    deliveries.length = 0;
    const s = await client.call("sessions.create", { repoId, agent: "claude" });
    nextSession([
      { hook: "SessionStart" },
      { hook: "UserPromptSubmit", prompt: "use tool" },
      { hook: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Edit" },
      { hook: "SessionEnd", reason: "exit" },
    ]);
    await client.call("sessions.open", { sessionId: s.id, in: "terminal" });

    const d = await until("approval push", () => deliveries.find((x) => x.path === "/ok/1"));
    nextSession(null);
    expect(decrypt(d)).toEqual({
      title: "Claude Code needs approval",
      body: "Claude needs your permission to use Edit\nuse tool · repo",
      tag: `session-${s.id}`,
      url: `/sessions/${s.id}`,
    });
    expect(d.headers.topic).toBe(s.id.replace(/-/g, ""));

    // The push service said 410 Gone for the second browser: it is forgotten.
    await until("gone delivery", () => deliveries.find((x) => x.path === "/gone/2"));
    let removed = false;
    for (let i = 0; i < 50 && !removed; i++) {
      removed = await client.call("push.test", { endpoint: `${pushBase}/gone/2` }).then(
        () => false,
        (e: Error) => /not registered/.test(e.message),
      );
      if (!removed) await new Promise((r) => setTimeout(r, 50));
    }
    expect(removed).toBe(true);
  });

  it("follows the notification settings: finished turns only when asked, approvals can be turned off", async () => {
    const s = await client.call("sessions.create", { repoId, agent: "claude" });
    // Default: no notification when a turn just finishes.
    await new Promise((r) => setTimeout(r, 300));
    deliveries.length = 0;
    await runTurn(client, s.id, "hello", () => snap?.sessions ?? []);
    await new Promise((r) => setTimeout(r, 300));
    expect(deliveries.filter((d) => d.path === "/ok/1")).toEqual([]);

    const updated = await client.call("settings.update", { notify: { turnEnd: true, approvals: false } });
    expect(updated.notify).toEqual({ approvals: false, turnEnd: true, failures: true });
    await runTurn(client, s.id, "hello again", () => snap?.sessions ?? []);
    const d = await until("finished push", () => deliveries.find((x) => x.path === "/ok/1"));
    expect(decrypt(d)).toMatchObject({ title: "Claude Code finished", body: expect.stringMatching(/^Finished its turn\n/), url: `/sessions/${s.id}` });
    await client.call("settings.update", { notify: { turnEnd: false, approvals: true } });
    await client.call("sessions.remove", { sessionId: s.id });
  });

  it("unsubscribes", async () => {
    await client.call("push.unsubscribe", { endpoint: `${pushBase}/ok/1` });
    await expect(client.call("push.test", { endpoint: `${pushBase}/ok/1` })).rejects.toThrow(/not registered/);
  });
});
