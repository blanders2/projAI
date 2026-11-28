import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";

/**
 * Remote access end to end, with a fake `tailscale` CLI: modes, the separate
 * authenticated listener, pairing, device cookies, local-only methods, revoking.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-remote-"));
const fakeTs = fileURLToPath(new URL("./fixtures/fake-tailscale.mjs", import.meta.url));
const tsLog = path.join(tmp, "ts.log");
let hub: RunningHub;
let remotePort = 0;

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

/** Opens a hub WebSocket; resolves with a client or rejects with the HTTP status. */
function connect(port: number, headers: Record<string, string> = {}) {
  return new Promise<{ ws: WebSocket; client: RpcPeer<typeof HubMethods> }>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const client = new RpcPeer<typeof HubMethods>({ send: (m) => ws.send(JSON.stringify(m)) });
    ws.on("message", (d) => void client.receive(JSON.parse(String(d)) as WireMessage));
    ws.once("open", () => resolve({ ws, client }));
    ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.once("error", reject);
  });
}

async function pair(code: string, name: string) {
  const res = await fetch(`http://127.0.0.1:${remotePort}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, cookie: res.headers.get("set-cookie") };
}

let local: Awaited<ReturnType<typeof connect>>;

beforeAll(async () => {
  fs.chmodSync(fakeTs, 0o755);
  process.env.PROJAI_TAILSCALE = fakeTs;
  process.env.FAKE_TS_LOG = tsLog;
  remotePort = await freePort();
  hub = await startHub({ port: 0, remotePort, dataDir: path.join(tmp, "data"), webDist: null, log: () => {} });
  local = await connect(hub.port);
});

afterAll(async () => {
  local?.ws.close();
  await hub?.close();
  delete process.env.PROJAI_TAILSCALE;
  delete process.env.FAKE_TS_LOG;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("remote access", () => {
  let cookie = "";
  const origin = () => `http://box.tail123.ts.net:${remotePort}`;

  it("starts off, and reports Tailscale", async () => {
    const s = await local.client.call("remote.status", {});
    expect(s).toMatchObject({ mode: "off", listening: false, url: null, devices: [] });
    expect(s.tailscale).toMatchObject({ installed: true, running: true, dnsName: "box.tail123.ts.net", ipv4: "127.0.0.1", httpsAvailable: true });
    expect(await local.client.call("client.info", {})).toEqual({ remote: false, deviceName: null });
  });

  it("listens on the Tailscale IP and refuses unpaired connections", async () => {
    const s = await local.client.call("remote.configure", { mode: "tailnet-ip" });
    expect(s).toMatchObject({ mode: "tailnet-ip", listening: true, error: null, url: `http://box.tail123.ts.net:${remotePort}/` });
    const health = await fetch(`http://127.0.0.1:${remotePort}/api/health`);
    expect(await health.json()).toMatchObject({ app: "projai" });
    await expect(connect(remotePort, { origin: origin() })).rejects.toThrow("HTTP 401");
  });

  it("pairs a device once per code, with an HttpOnly cookie", async () => {
    const { code, url } = await local.client.call("remote.createPairing", {});
    expect(code).toMatch(/^[A-Z2-9]{8}$/);
    expect(url).toBe(`http://box.tail123.ts.net:${remotePort}/pair#code=${code}`);

    expect((await pair("WRONGCODE", "x")).status).toBe(400);
    const ok = await pair(code.toLowerCase(), "Test phone"); // case-insensitive
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ ok: true, deviceName: "Test phone" });
    expect(ok.cookie).toMatch(/projai_device=[^;]+; Path=\/; HttpOnly; SameSite=Strict/);
    expect(ok.cookie).not.toMatch(/Secure/); // plain HTTP inside the tailnet
    cookie = ok.cookie!.split(";")[0]!;
    expect((await pair(code, "again")).status).toBe(400);
  });

  it("tells the UI whether this browser is paired", async () => {
    const who = (headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${remotePort}/api/whoami`, { headers }).then((r) => r.json());
    expect(await who()).toEqual({ remote: true, paired: false, deviceName: null });
    expect(await who({ cookie })).toEqual({ remote: true, paired: true, deviceName: "Test phone" });
    expect(await fetch(`http://127.0.0.1:${hub.port}/api/whoami`).then((r) => r.json())).toMatchObject({ remote: false, paired: true });
  });

  it("lets the paired device use the app but not the local-only methods", async () => {
    const phone = await connect(remotePort, { origin: origin(), cookie });
    expect(await phone.client.call("client.info", {})).toEqual({ remote: true, deviceName: "Test phone" });
    expect((await phone.client.call("state.snapshot", {})).hosts[0]?.id).toBe("local");
    await expect(phone.client.call("remote.status", {})).rejects.toThrow(/Not available from a remote device/);
    await expect(phone.client.call("remote.createPairing", {})).rejects.toThrow(/Not available/);
    await expect(phone.client.call("actions.openInShell", { repoId: "x" })).rejects.toThrow(/Not available/);

    await expect(phone.client.call("sessions.open", { sessionId: "x" })).rejects.toThrow(/Not available/);

    // Images sent with messages in older sessions: only paired devices may download them.
    const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const id = "0b0b0b0b-0000-4000-8000-000000000000.png";
    fs.mkdirSync(path.join(tmp, "data", "attachments"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "data", "attachments", id), Buffer.from(PNG, "base64"));
    const url = `http://127.0.0.1:${remotePort}/api/attachments/${id}`;
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { headers: { cookie } })).status).toBe(200);
    phone.ws.close();
  });

  it("rejects pages from other origins, on both listeners", async () => {
    await expect(connect(remotePort, { origin: "http://evil.example", cookie })).rejects.toThrow("HTTP 403");
    await expect(connect(hub.port, { origin: "http://evil.example" })).rejects.toThrow("HTTP 403");
  });

  it("revoking a device closes its connection and its key stops working", async () => {
    const phone = await connect(remotePort, { origin: origin(), cookie });
    const closed = new Promise<number>((r) => phone.ws.once("close", (code) => r(code)));
    const { devices } = await local.client.call("remote.status", {});
    expect(devices.map((d) => d.name)).toEqual(["Test phone"]);
    await local.client.call("remote.revokeDevice", { deviceId: devices[0]!.id });
    expect(await closed).toBe(4401);
    await expect(connect(remotePort, { origin: origin(), cookie })).rejects.toThrow("HTTP 401");
  });

  it("publishes over HTTPS with tailscale serve, with a Secure cookie, and undoes it when turned off", async () => {
    fs.rmSync(tsLog, { force: true });
    const s = await local.client.call("remote.configure", { mode: "tailscale-serve" });
    expect(s).toMatchObject({ mode: "tailscale-serve", listening: true, error: null, url: "https://box.tail123.ts.net/" });
    const { code } = await local.client.call("remote.createPairing", {});
    expect((await pair(code, "Phone 2")).cookie).toMatch(/; Secure$/);

    const off = await local.client.call("remote.configure", { mode: "off" });
    expect(off).toMatchObject({ mode: "off", listening: false });
    expect(fs.readFileSync(tsLog, "utf8").trim().split("\n")).toEqual([
      `serve --bg http://127.0.0.1:${remotePort}`,
      "serve --https=443 off",
    ]);
    await expect(fetch(`http://127.0.0.1:${remotePort}/api/health`)).rejects.toThrow();
  });

  it("explains a failed tailscale serve and offers the command to run", async () => {
    process.env.FAKE_TS_SERVE_FAIL = "1";
    const s = await local.client.call("remote.configure", { mode: "tailscale-serve" });
    delete process.env.FAKE_TS_SERVE_FAIL;
    expect(s.error).toMatch(/Access denied.*sudo tailscale set --operator/);
    expect(s.manualCommand).toBe(`tailscale serve --bg http://127.0.0.1:${remotePort}`);
    expect(s.listening).toBe(true); // so the manual command works without restarting
    await local.client.call("remote.configure", { mode: "off" });
  });

  it("remembers the mode across restarts", async () => {
    await local.client.call("remote.configure", { mode: "tailnet-ip" });
    local.ws.close();
    await hub.close();
    hub = await startHub({ port: 0, remotePort, dataDir: path.join(tmp, "data"), webDist: null, log: () => {} });
    local = await connect(hub.port);
    expect(await local.client.call("remote.status", {})).toMatchObject({ mode: "tailnet-ip", listening: true });
    expect((await local.client.call("remote.status", {})).devices.map((d) => d.name)).toEqual(["Phone 2"]);
  });
});
