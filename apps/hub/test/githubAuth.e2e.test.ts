import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { RpcPeer, type HubMethods, type Snapshot, type WireMessage } from "@projai/contracts";
import { startHub, type RunningHub } from "../src/hub.ts";
import { clearGhTokens } from "../src/ghCli.ts";
import { startFakeTrackers, type FakeTrackers } from "./fixtures/fakeTrackers.ts";

/**
 * GitHub without pasted tokens: a tracker account that uses the GitHub CLI's login (a fake `gh`), and the check
 * that a computer's SSH key works with GitHub (a fake `ssh`, run by hostd on that computer).
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-ghauth-"));
const fixture = (f: string) => fileURLToPath(new URL(`./fixtures/${f}`, import.meta.url));
const ghState = path.join(tmp, "gh.json");
const sshState = path.join(tmp, "ssh-mode");
let hub: RunningHub;
let ws: WebSocket;
let client: RpcPeer<typeof HubMethods>;
let snap: Snapshot | null = null;
let fakes: FakeTrackers;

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
  fakes = await startFakeTrackers();
  process.env.PROJAI_GH = fixture("fake-gh.mjs");
  process.env.FAKE_GH_STATE = ghState;
  // hostd inherits these when the hub starts it.
  process.env.PROJAI_SSH = fixture("fake-ssh.mjs");
  process.env.FAKE_SSH_STATE = sshState;
  hub = await startHub({ port: 0, dataDir: path.join(tmp, "data"), webDist: null, log: () => {} });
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
});

afterAll(async () => {
  ws?.close();
  await hub?.close();
  fakes.close();
  for (const k of ["PROJAI_GH", "FAKE_GH_STATE", "PROJAI_SSH", "FAKE_SSH_STATE"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("GitHub tracker through the GitHub CLI", () => {
  const host = () => new URL(fakes.githubUrl).hostname;

  it("says what to do when gh isn't logged in", async () => {
    fs.writeFileSync(ghState, "{}");
    await expect(client.call("trackers.addAccount", { kind: "github", baseUrl: fakes.githubUrl, auth: "gh-cli" })).rejects.toThrow(
      /isn't logged in to 127\.0\.0\.1.*gh auth login --hostname 127\.0\.0\.1/,
    );
  });

  it("connects with gh's token, stores no secret, and keeps using gh for later calls", async () => {
    fs.writeFileSync(ghState, JSON.stringify({ [host()]: "good-token" }));
    const a = await client.call("trackers.addAccount", { kind: "github", baseUrl: fakes.githubUrl, auth: "gh-cli" });
    expect(a).toMatchObject({ kind: "github", login: "octo", auth: "gh-cli" });
    const s = await client.call("state.snapshot", {});
    expect(JSON.stringify(s)).not.toContain("good-token");
    const db = new DatabaseSync(path.join(tmp, "data", "hub.db"), { readOnly: true });
    try {
      expect(db.prepare("SELECT secret, auth FROM tracker_accounts WHERE id = ?").get(a.id)).toMatchObject({ secret: "", auth: "gh-cli" });
    } finally {
      db.close();
    }
    const { sources } = await client.call("trackers.catalog", { accountId: a.id });
    expect(sources.length).toBeGreaterThan(0);

    // Logging out of gh is noticed once the cached token expires (cleared here).
    fs.writeFileSync(ghState, "{}");
    clearGhTokens();
    await expect(client.call("trackers.catalog", { accountId: a.id })).rejects.toThrow(/gh auth login/);
    fs.writeFileSync(ghState, JSON.stringify({ [host()]: "good-token" }));
  });

  it("refuses a second CLI account for the same server, and Plan.io with the CLI", async () => {
    await expect(client.call("trackers.addAccount", { kind: "github", baseUrl: fakes.githubUrl, auth: "gh-cli" })).rejects.toThrow(/already connected/);
    await expect(client.call("trackers.addAccount", { kind: "planio", baseUrl: fakes.planioUrl, auth: "gh-cli" })).rejects.toThrow(/Only GitHub/);
  });

  it("still takes a pasted token, and asks for one when it's missing", async () => {
    await expect(client.call("trackers.addAccount", { kind: "github", baseUrl: fakes.githubUrl })).rejects.toThrow(/personal access token/);
    const a = await client.call("trackers.addAccount", { kind: "github", baseUrl: fakes.githubUrl, token: "good-token" });
    expect(a.auth).toBe("token");
  });
});

describe("git over SSH", () => {
  let repoId = "";

  it("finds HTTPS remotes on the computer that won't use the key", async () => {
    const repo = path.join(tmp, "app");
    fs.mkdirSync(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/octo/app.git"], { cwd: repo });
    const project = await client.call("projects.create", { name: "SSH" });
    repoId = (await client.call("repos.add", { projectId: project.id, hostId: "local", path: repo, name: null })).id;
    await until("the remote to be recorded", () => snap?.repos.find((r) => r.id === repoId)?.remoteUrl);
  });

  it("reports the GitHub user when the key is accepted", async () => {
    fs.writeFileSync(sshState, "ok");
    const r = await client.call("hosts.checkGitSsh", { hostId: "local" });
    expect(r).toMatchObject({ server: "github.com", ok: true, user: "octo", hint: null });
    expect(r.httpsInstances).toEqual([{ repoId, name: "app", remoteUrl: "https://github.com/octo/app.git", sshUrl: "git@github.com:octo/app.git" }]);
  });

  it("explains a refused key and an unknown host key", async () => {
    fs.writeFileSync(sshState, "denied");
    const denied = await client.call("hosts.checkGitSsh", { hostId: "local" });
    expect(denied).toMatchObject({ ok: false, user: null, message: "github.com refused this computer's SSH keys." });
    expect(denied.hint).toMatch(/SSH and GPG keys/);
    fs.writeFileSync(sshState, "hostkey");
    const hostkey = await client.call("hosts.checkGitSsh", { hostId: "local" });
    expect(hostkey.message).toMatch(/doesn't know github\.com's host key/);
  });

  it("rejects anything but a server name", async () => {
    await expect(client.call("hosts.checkGitSsh", { hostId: "local", server: "-oProxyCommand=x" })).rejects.toThrow(/Not a server name/);
  });
});
