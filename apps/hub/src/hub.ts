import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { HubMethods, RpcPeer, type Handlers, type Snapshot, type WireMessage } from "@projai/contracts";
import { openInEditor, openInShell } from "./actions.ts";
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
}

export interface RunningHub {
  url: string;
  port: number;
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

/** Only pages served from this machine may open the socket. */
function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // non-browser clients
  try {
    const u = new URL(origin);
    return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) || u.protocol === "file:";
  } catch {
    return false;
  }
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
  const clients = new Set<RpcPeer<Record<never, never>, typeof HubMethods>>();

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
      for (const c of clients) c.notify("snapshot", snap);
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
      for (const c of clients) c.notify("sessionEvents", { sessionId, events });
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

  const handlers: Handlers<typeof HubMethods> = {
    "state.snapshot": () => snapshot(),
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
  const server = http.createServer((req, res) => {
    if (!webDist) {
      res.writeHead(404, { "content-type": "text/plain" }).end("projAI hub: UI not built. In dev, open the Vite server instead.");
      return;
    }
    const url = new URL(req.url ?? "/", "http://x");
    const root = path.resolve(webDist);
    let file = path.resolve(root, `.${decodeURIComponent(url.pathname)}`);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(webDist, "index.html"); // SPA fallback
    }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    if (new URL(req.url ?? "/", "http://x").pathname !== "/ws" || !isAllowedOrigin(req.headers.origin)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
  });
  wss.on("connection", (ws: WebSocket) => {
    const peer = new RpcPeer<Record<never, never>, typeof HubMethods>({
      send: (msg) => ws.send(JSON.stringify(msg)),
      localTable: HubMethods,
      handlers,
    });
    clients.add(peer);
    ws.on("message", (data) => {
      try {
        void peer.receive(JSON.parse(String(data)) as WireMessage);
      } catch {
        /* ignore malformed frames */
      }
    });
    ws.on("close", () => clients.delete(peer));
    peer.notify("snapshot", snapshot());
  });

  const bindHost = opts.host ?? "127.0.0.1";
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 4317, bindHost, resolve);
  });
  const port = (server.address() as { port: number }).port;

  hosts.connectAll();
  statuses.start();
  const url = `http://${bindHost}:${port}`;
  log(`projAI hub listening on ${url}${webDist ? "" : " (API only)"} — data in ${dataDir}`);

  return {
    url,
    port,
    close: async () => {
      statuses.stop();
      hosts.closeAll();
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
    },
  };
}
