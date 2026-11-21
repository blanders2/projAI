import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WebSocket } from "ws";
import { HubMethods, LOCAL_ONLY_METHODS, RpcPeer, type Handlers, type Snapshot, type WireMessage } from "@projai/contracts";
import { openInEditor, openInShell } from "./actions.ts";
import { DeviceAuth } from "./deviceAuth.ts";
import { closeServer, createFrontend, listen, type ClientIdentity } from "./frontend.ts";
import { RemoteAccess } from "./remoteAccess.ts";
import { besideThisFile } from "./hostConnection.ts";
import { HostManager } from "./hostManager.ts";
import { DEFAULT_INTERVALS, RepoStatusTracker, type PollIntervals } from "./repoStatus.ts";
import { SessionManager } from "./sessions.ts";
import { Store } from "./store.ts";

export interface HubOptions {
  port?: number;
  host?: string;
  /** Directory for hub.db. Defaults to $PROJAI_HOME or ~/.projai. */
  dataDir?: string;
  /** Built web UI to serve. Omit in dev, where Vite serves it. */
  webDist?: string | null;
  intervals?: PollIntervals;
  log?: (msg: string) => void;
  /** Port for the remote (paired devices) listener. Defaults to $PROJAI_REMOTE_PORT or 4318. */
  remotePort?: number;
}

export interface RunningHub {
  url: string;
  port: number;
  close(): Promise<void>;
}

export function defaultWebDist(): string | null {
  const candidates = [
    process.env.PROJAI_WEB_DIST,
    besideThisFile("./web"),
    besideThisFile("../../web/dist"),
  ].filter((p): p is string => !!p);
  return candidates.find((p) => fs.existsSync(path.join(p, "index.html"))) ?? null;
}

export async function startHub(opts: HubOptions = {}): Promise<RunningHub> {
  const log = opts.log ?? ((m: string) => console.log(m));
  const dataDir = opts.dataDir ?? process.env.PROJAI_HOME ?? path.join(os.homedir(), ".projai");
  const store = new Store(path.join(dataDir, "hub.db"));
  type Client = { peer: RpcPeer<Record<never, never>, typeof HubMethods>; ws: WebSocket; who: ClientIdentity };
  const clients = new Set<Client>();

  const snapshot = (): Snapshot => ({
    hosts: store.listHosts(),
    hostStates: hosts.states(),
    projects: store.listProjects(),
    repos: store.listRepos(),
    repoStatuses: statuses.list(),
    sessions: store.listSessions(),
  });

  // Coalesce bursts of changes (e.g. 20 repos refreshing) into one push.
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  const changed = () => {
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      const snap = snapshot();
      for (const c of clients) c.peer.notify("snapshot", snap);
    }, 50);
  };

  const hosts: HostManager = new HostManager(
    store,
    changed,
    (hostId) => statuses.refreshHost(hostId, true),
    (hostId, msg) => log(`[${store.getHost(hostId)?.name ?? hostId}] ${msg}`),
    {
      onNotification: (hostId, method, params) => sessions.onHostNotification(hostId, method, params),
      onDisconnected: (hostId, reason) => sessions.onHostDisconnected(hostId, reason),
    },
  );
  const statuses: RepoStatusTracker = new RepoStatusTracker(store, hosts, changed, opts.intervals ?? DEFAULT_INTERVALS);
  const sessions: SessionManager = new SessionManager(
    store,
    hosts,
    changed,
    (sessionId, events) => {
      for (const c of clients) c.peer.notify("sessionEvents", { sessionId, events });
    },
    log,
  );
  /** Stops the agents of sessions that are about to disappear with their repo or project. */
  const stopSessionsWhere = async (match: (s: { repoId: string; projectId: string }) => boolean) => {
    await Promise.all(store.listSessions().filter(match).map((s) => sessions.stop(s.id).catch(() => {})));
  };

  const repoAndHost = (repoId: string) => {
    const repo = store.getRepo(repoId);
    if (!repo) throw new Error("No such repo");
    const host = store.getHost(repo.hostId);
    if (!host) throw new Error("Repo's host is missing");
    return { repo, host };
  };

  const auth = new DeviceAuth(store, (deviceId) => {
    // A revoked device loses its open connections immediately.
    for (const c of clients) if (c.who.device?.id === deviceId) c.ws.close(4401, "Device access revoked");
  });

  const handlers: Handlers<typeof HubMethods> = {
    "state.snapshot": () => snapshot(),
    "client.info": () => ({ remote: false, deviceName: null }), // replaced per connection
    "remote.status": () => remote.status(),
    "remote.configure": async ({ mode }) => {
      await remote.configure(mode);
      return remote.status();
    },
    "remote.createPairing": () => {
      const p = auth.createPairing();
      return { ...p, url: remote.pairingUrl(p.code) };
    },
    "remote.revokeDevice": ({ deviceId }) => {
      auth.revoke(deviceId);
      return { ok: true as const };
    },
    "hosts.add": (p) => {
      const host = store.addHost(p);
      changed();
      void hosts.peer(host.id).catch(() => {});
      return host;
    },
    "hosts.remove": ({ hostId }) => {
      store.removeHost(hostId);
      hosts.remove(hostId);
      changed();
      return { ok: true as const };
    },
    "hosts.connect": async ({ hostId }) => {
      await hosts.reconnect(hostId);
      return { ok: true as const };
    },
    "hosts.listDir": async ({ hostId, path: dir }) => {
      const peer = await hosts.peer(hostId);
      return peer.call("fs.list", { path: dir });
    },
    "projects.create": ({ name }) => {
      const p = store.createProject(name.trim());
      changed();
      return p;
    },
    "projects.rename": ({ projectId, name }) => {
      const p = store.renameProject(projectId, name.trim());
      changed();
      return p;
    },
    "projects.remove": async ({ projectId }) => {
      await stopSessionsWhere((s) => s.projectId === projectId);
      for (const r of store.listRepos()) if (r.projectId === projectId) statuses.forget(r.id);
      store.removeProject(projectId);
      changed();
      return { ok: true as const };
    },
    "repos.add": async ({ projectId, hostId, path: repoPath, name }) => {
      const trimmed = repoPath.trim().replace(/[\\/]+$/, "") || repoPath.trim();
      // Check it is really a git repo before saving it.
      const peer = await hosts.peer(hostId);
      await peer.call("git.status", { path: trimmed, fetch: false }).catch((err: Error) => {
        throw new Error(`Not a usable git repository: ${err.message}`);
      });
      const repo = store.addRepo({
        projectId,
        hostId,
        path: trimmed,
        name: name?.trim() || trimmed.split(/[\\/]/).filter(Boolean).pop() || trimmed,
      });
      changed();
      void statuses.refresh(repo.id, true);
      return repo;
    },
    "repos.remove": async ({ repoId }) => {
      await stopSessionsWhere((s) => s.repoId === repoId);
      store.removeRepo(repoId);
      statuses.forget(repoId);
      changed();
      return { ok: true as const };
    },
    "repos.refresh": async ({ repoId, fetch }) => {
      await statuses.refresh(repoId, fetch);
      return { ok: true as const };
    },
    "agents.detect": async ({ hostId }) => (await hosts.peer(hostId)).call("agent.detect", {}),
    "sessions.create": ({ repoId, agent }) => sessions.create(repoId, agent),
    "sessions.prompt": async ({ sessionId, text }) => {
      await sessions.prompt(sessionId, text);
      return { ok: true as const };
    },
    "sessions.cancel": async ({ sessionId }) => {
      await sessions.cancel(sessionId);
      return { ok: true as const };
    },
    "sessions.respondPermission": async ({ sessionId, requestId, optionId }) => {
      await sessions.respondPermission(sessionId, requestId, optionId);
      return { ok: true as const };
    },
    "sessions.stop": async ({ sessionId }) => {
      await sessions.stop(sessionId);
      return { ok: true as const };
    },
    "sessions.remove": async ({ sessionId }) => {
      await sessions.remove(sessionId);
      return { ok: true as const };
    },
    "sessions.rename": ({ sessionId, title }) => {
      sessions.rename(sessionId, title);
      return { ok: true as const };
    },
    "sessions.transcript": ({ sessionId }) => ({ events: sessions.transcript(sessionId) }),
    "actions.openInEditor": async ({ repoId }) => {
      const { repo, host } = repoAndHost(repoId);
      return { command: await openInEditor(repo, host) };
    },
    "actions.openInShell": async ({ repoId }) => {
      const { repo, host } = repoAndHost(repoId);
      return { command: await openInShell(repo, host) };
    },
  };

  const webDist = opts.webDist === undefined ? defaultWebDist() : opts.webDist;

  // Remote clients get the same API minus the local-only methods.
  const refuse = () => {
    throw new Error("Not available from a remote device");
  };
  const remoteHandlers: Handlers<typeof HubMethods> = { ...handlers };
  for (const m of LOCAL_ONLY_METHODS) (remoteHandlers as Record<string, unknown>)[m] = refuse;

  const onConnection = (ws: WebSocket, who: ClientIdentity) => {
    const base = who.remote ? remoteHandlers : handlers;
    const peer = new RpcPeer<Record<never, never>, typeof HubMethods>({
      send: (msg) => ws.send(JSON.stringify(msg)),
      localTable: HubMethods,
      handlers: { ...base, "client.info": () => ({ remote: who.remote, deviceName: who.device?.name ?? null }) },
    });
    const client: Client = { peer, ws, who };
    clients.add(client);
    ws.on("message", (data) => {
      try {
        void peer.receive(JSON.parse(String(data)) as WireMessage);
      } catch {
        /* ignore malformed frames */
      }
    });
    ws.on("close", () => clients.delete(client));
    peer.notify("snapshot", snapshot());
  };

  const local = createFrontend({ kind: "local", webDist, auth, onConnection });
  const remote: RemoteAccess = new RemoteAccess(
    store,
    () =>
      createFrontend({
        kind: "remote",
        webDist,
        auth,
        secureCookie: () => remote.secure(),
        allowedHosts: () => remote.allowedHosts(),
        onConnection,
      }),
    opts.remotePort ?? Number(process.env.PROJAI_REMOTE_PORT ?? 4318),
    log,
  );

  const bindHost = opts.host ?? "127.0.0.1";
  const port = await listen(local.server, opts.port ?? 4317, bindHost);

  hosts.connectAll();
  statuses.start();
  void remote.start();
  const url = `http://${bindHost}:${port}`;
  log(`projAI hub listening on ${url}${webDist ? "" : " (API only)"} — data in ${dataDir}`);

  return {
    url,
    port,
    close: async () => {
      statuses.stop();
      hosts.closeAll();
      await remote.close();
      await closeServer(local.server, local.wss);
      store.close();
    },
  };
}
