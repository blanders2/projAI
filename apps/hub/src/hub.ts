import fs from "node:fs";
import type https from "node:https";
import os from "node:os";
import path from "node:path";
import type { WebSocket } from "ws";
import {
  AGENTS,
  HubMethods,
  HubSettings as HubSettingsSchema,
  LOCAL_ONLY_METHODS,
  RpcPeer,
  isVersioned,
  parseSshCheck,
  VCS_INFO,
  sshRemoteFor,
  type Handlers,
  type HubSettings,
  type TrackerKind,
  type Snapshot,
  type WireMessage,
} from "@projai/contracts";
import { installedTerminals, openInEditor, openInShell } from "./actions.ts";
import { AttachmentStore } from "./attachments.ts";
import { DeviceAuth } from "./deviceAuth.ts";
import { closeServer, createFrontend, HUB_VERSION, listen, type ClientIdentity } from "./frontend.ts";
import { PushNotifier } from "./push.ts";
import { RemoteAccess } from "./remoteAccess.ts";
import { besideThisFile } from "./hostConnection.ts";
import { HostManager } from "./hostManager.ts";
import { RepoStatusTracker, type PollIntervals } from "./repoStatus.ts";
import { SessionManager } from "./sessions.ts";
import type { TokenSource, TrackerClient } from "./trackerClients.ts";
import { TrackerService } from "./trackerService.ts";
import { ArtifactService } from "./artifactService.ts";
import { LogService } from "./logService.ts";
import { WorktreeService } from "./worktreeService.ts";
import { SkillService } from "./skills.ts";
import { CompareService } from "./compareService.ts";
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
  /** Tests only: HTTPS agent for push delivery (e.g. trusting a local fake push service). */
  pushAgent?: https.Agent;
  /** Tests only: tracker clients (e.g. pointed at fake GitHub / Plan.io servers). */
  trackerClient?: (kind: TrackerKind, baseUrl: string, secret: TokenSource) => TrackerClient;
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
  const attachments = new AttachmentStore(path.join(dataDir, "attachments"));
  type Client = { peer: RpcPeer<Record<never, never>, typeof HubMethods>; ws: WebSocket; who: ClientIdentity };
  const clients = new Set<Client>();

  const snapshot = (): Snapshot => ({
    hosts: store.listHosts(),
    hostStates: hosts.states(),
    projects: store.listProjects(),
    projectGroups: store.listProjectGroups(),
    repos: store.listRepos(),
    repoStatuses: statuses.list(),
    sessions: store.listSessions(),
    settings: store.getHubSettings(),
    artifactRules: artifacts.rules(),
    artifacts: artifacts.list(),
    artifactCopies: artifacts.copies(),
    trackerAccounts: trackers.data.listAccounts(),
    projectTrackers: trackers.data.listTrackers(),
    localWorkItems: trackers.data.listLocalItems(),
    workItemLinks: trackers.data.listLinks(),
    sessionLogs: logs.list(),
  });

  // Coalesce bursts of changes (e.g. 20 repos refreshing) into one push.
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  let closing = false;
  const changed = () => {
    if (pushTimer || closing) return;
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
      // The agents' work-item tools: hostd forwards each call, keyed by session.
      handlers: {
        // Location tools: the session's agent works in a location on another computer.
        "location.tool": ({ key, tool, input }) => sessions.locationTool(key, tool, input),
        "workItem.tool": async ({ key, tool, input }) => {
          try {
            return await trackers.tool(key, tool, input);
          } catch (err) {
            return { text: err instanceof Error ? err.message : String(err), isError: true };
          }
        },
      },
    },
  );
  const intervalsFrom = (s: HubSettings): PollIntervals => ({ statusMs: s.statusIntervalSec * 1000, fetchMs: s.fetchIntervalMin * 60_000 });
  const statuses: RepoStatusTracker = new RepoStatusTracker(store, hosts, changed, opts.intervals ?? intervalsFrom(store.getHubSettings()));
  const push = new PushNotifier(store, log, opts.pushAgent);
  const artifacts: ArtifactService = new ArtifactService(store, hosts, changed, log, dataDir);
  const trackers: TrackerService = new TrackerService(
    store,
    changed,
    log,
    (repoId) => statuses.list().find((s) => s.repoId === repoId)?.vcs?.branch ?? null,
    opts.trackerClient,
    (sessionId) => void sessions.syncWorkItemTools(sessionId),
  );
  const sessions: SessionManager = new SessionManager(
    store,
    hosts,
    changed,
    (sessionId, events) => {
      for (const c of clients) c.peer.notify("sessionEvents", { sessionId, events });
    },
    log,
    (session, what, kind) => {
      const wanted = store.getHubSettings().notify;
      if ((kind === "approval" || kind === "question") && !wanted.approvals) return;
      if (kind === "done" && !wanted.turnEnd) return;
      if (kind === "failed" && !wanted.failures) return;
      const repo = store.getRepo(session.repoId);
      const agent = AGENTS[session.agent].label;
      const title = {
        approval: `${agent} needs approval`,
        question: `${agent} has a question`,
        done: `${agent} finished`,
        failed: `${agent} stopped with an error`,
      }[kind];
      void push.notifyAll({
        title,
        body: `${what.slice(0, 300)}\n${session.title}${repo ? ` · ${repo.name}` : ""}`,
        tag: `session-${session.id}`,
        url: `/sessions/${session.id}`,
      });
    },
    attachments,
    (sessionId) => trackers.sessionHasItems(sessionId),
    () => artifacts.exports(),
    () => skills.bundle(),
  );
  const skills = new SkillService(store, hosts, log);
  const compare = new CompareService(store, hosts, dataDir, log, artifacts);
  /** A checkout's current revision (from the poller, else asked), so a session's changes can be compared later. */
  const revisionOf = async (repoId: string): Promise<string | null> => {
    const repo = store.getRepo(repoId);
    if (!repo || !isVersioned(repo)) return null;
    const known = statuses.list().find((x) => x.repoId === repoId)?.vcs?.revision;
    if (known) return known;
    try {
      return (await (await hosts.peer(repo.hostId)).call("vcs.status", { vcs: repo.kind, path: repo.path, fetch: false })).revision;
    } catch {
      return null;
    }
  };
  /** A session's main work item (or its first), for its log. */
  const mainItemOf = (sessionId: string) => {
    const links = trackers.data.listLinks().filter((l) => l.sessionId === sessionId);
    const l = links.find((x) => x.main) ?? links[0];
    return l ? { key: l.itemKey, ref: l.itemRef, title: l.itemTitle, url: l.itemUrl } : null;
  };
  const logs = new LogService(store, dataDir, changed, log, mainItemOf);
  const worktrees: WorktreeService = new WorktreeService(store, hosts, changed, log, {
    sessions,
    logs,
    associate: (item, repoId) => void trackers.associate(item, { sessionId: null, repoId }, null),
    itemRepos: (itemKey) => trackers.data.listLinks().flatMap((l) => (l.itemKey === itemKey && l.repoId ? [l.repoId] : [])),
    itemSessions: (itemKey) => trackers.data.listLinks().flatMap((l) => (l.itemKey === itemKey && l.sessionId ? [l.sessionId] : [])),
    reposAdded: (ids) => {
      for (const id of ids) {
        void statuses.refresh(id, false);
        void artifacts.scan(id);
      }
    },
    reposRemoved: (ids) => {
      for (const id of ids) statuses.forget(id);
    },
  });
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
    "hub.info": () => ({ version: HUB_VERSION, dataDir, background: process.env.PROJAI_SERVICE === "1", platform: process.platform }),
    "settings.update": (patch) => {
      const current = store.getHubSettings();
      const next = HubSettingsSchema.parse({ ...current, ...patch, notify: { ...current.notify, ...(patch.notify ?? {}) } });
      store.saveHubSettings(next);
      if (patch.logs) logs.prune();
      if (!opts.intervals) statuses.setIntervals(intervalsFrom(next));
      changed();
      return next;
    },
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
    "push.config": () => ({ publicKey: push.publicKey }),
    "push.subscribe": ({ subscription }) => {
      push.subscribe(subscription, null); // replaced per connection (records the device)
      return { ok: true as const };
    },
    "push.unsubscribe": ({ endpoint }) => {
      push.unsubscribe(endpoint);
      return { ok: true as const };
    },
    "push.test": async ({ endpoint }) => {
      await push.sendTo(endpoint, {
        title: "projAI notifications are on",
        body: "You'll get a notification like this when an agent needs your approval.",
        tag: "projai-test",
        url: "/",
      });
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
    "skills.list": async () => ({ dirs: await skills.list() }),
    "hosts.checkGitSsh": async ({ hostId, server: serverInput }) => {
      const server = (serverInput ?? "github.com").trim().toLowerCase();
      const peer = await hosts.peer(hostId);
      const answer = await peer.call("git.sshCheck", { server }, { timeoutMs: 45_000 });
      // Instances on that computer fetching from this server over HTTPS don't use the SSH key at all.
      const httpsInstances = store
        .listRepos()
        .filter((r) => r.hostId === hostId && r.kind === "git" && r.remoteUrl)
        .flatMap((r) => {
          const sshUrl = sshRemoteFor(r.remoteUrl!, server);
          return sshUrl ? [{ repoId: r.id, name: r.name, remoteUrl: r.remoteUrl!, sshUrl }] : [];
        });
      return { ...parseSshCheck(server, answer), httpsInstances };
    },
    "projects.create": ({ name }) => {
      const p = store.createProject(name.trim());
      changed();
      return p;
    },
    "projects.setGroup": ({ projectId, groupId }) => {
      store.setProjectGroup(projectId, groupId);
      changed();
      return { ok: true as const };
    },
    "projects.setCollapsed": ({ projectId, collapsed }) => {
      store.setProjectCollapsed(projectId, collapsed);
      changed();
      return { ok: true as const };
    },
    "projectGroups.create": ({ name }) => {
      const g = store.createProjectGroup(name.trim());
      changed();
      return g;
    },
    "projectGroups.rename": ({ groupId, name }) => {
      store.renameProjectGroup(groupId, name.trim());
      changed();
      return { ok: true as const };
    },
    "projectGroups.remove": ({ groupId }) => {
      store.removeProjectGroup(groupId);
      changed();
      return { ok: true as const };
    },
    "projectGroups.setCollapsed": ({ groupId, collapsed }) => {
      store.setProjectGroupCollapsed(groupId, collapsed);
      changed();
      return { ok: true as const };
    },
    "projects.rename": ({ projectId, name }) => {
      if (store.getProject(projectId)?.nameTrackerId) throw new Error("This project is named after its tracker: rename it on the tracker, and projAI follows.");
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
    "compare.changes": ({ sessionId }) => compare.changes(sessionId),
    "compare.session": ({ sessionId, file }) => compare.session(sessionId, file),
    "compare.instances": ({ leftRepoId, rightRepoId, file }) => compare.instances(leftRepoId, rightRepoId, file),
    "compare.artifactCopy": ({ repoId, artifactId }) => compare.artifactCopy(repoId, artifactId),
    "compare.tools": () => ({ installed: compare.tools() }),
    "terminal.tools": () => ({ installed: installedTerminals(), platform: process.platform }),
    "worktrees.create": ({ sourceRepoIds, branch, item, serverBranch }) => worktrees.create(sourceRepoIds, branch, item, serverBranch ?? false),
    "worktrees.remove": ({ repoId, force }) => worktrees.remove(repoId, force),
    "worktrees.finishItem": ({ itemKey, force }) => worktrees.finishItem(itemKey, force),
    "logs.save": ({ sessionId }) => logs.save(sessionId),
    "logs.remove": ({ logId }) => {
      logs.remove(logId);
      return { ok: true as const };
    },
    "trackers.addAccount": ({ kind, baseUrl, token, auth }) => trackers.addAccount(kind, baseUrl, token, auth),
    "trackers.removeAccount": ({ accountId }) => {
      trackers.removeAccount(accountId);
      return { ok: true as const };
    },
    "trackers.catalog": async ({ accountId, query }) => ({ sources: await trackers.catalog(accountId, query) }),
    "projects.createFromTracker": ({ accountId, source }) => trackers.createProjectFromTracker(accountId, source),
    "trackers.link": ({ projectId, accountId, source, adoptName }) => trackers.link(projectId, accountId, source, adoptName),
    "trackers.unlink": ({ trackerId }) => {
      trackers.unlink(trackerId);
      return { ok: true as const };
    },
    "workItems.list": ({ projectId, includeClosed, refresh }) => trackers.list(projectId, includeClosed ?? false, refresh ?? false),
    "workItems.resolve": ({ projectId, text }) => trackers.resolve(projectId, text),
    "workItems.create": ({ projectId, title, description, kind }) => trackers.createLocal(projectId, title, description, kind),
    "workItems.update": ({ key, ...patch }) => trackers.updateLocal(key, patch),
    "workItems.remove": ({ key }) => {
      trackers.removeLocal(key);
      return { ok: true as const };
    },
    "workItems.associate": ({ item, sessionId, repoId, note }) => trackers.associate(item, { sessionId, repoId }, note),
    "workItems.dissociate": ({ linkId }) => {
      trackers.dissociate(linkId);
      return { ok: true as const };
    },
    "workItems.setMain": ({ linkId }) => {
      trackers.setMain(linkId);
      return { ok: true as const };
    },
    "trackers.statuses": ({ trackerId }) => trackers.statuses(trackerId),
    "trackers.setWorkflow": ({ trackerId, workflow }) => trackers.setWorkflow(trackerId, workflow),
    "workItems.time": ({ projectId, itemKey }) => trackers.itemTime(projectId, itemKey),
    "workItems.reportDraft": ({ item, sessionId, completing }) => trackers.reportDraft(item, sessionId, completing),
    "workItems.report": (p) => trackers.report(p),
    "workItems.captureFromSession": ({ sessionId, title, description, kind }) => trackers.captureFromSession(sessionId, title, description, kind),
    "artifacts.rescan": async ({ repoId }) => {
      await (repoId ? artifacts.scan(repoId) : artifacts.scanAll());
      return { ok: true as const };
    },
    "artifacts.setRules": ({ custom, disabled }) => {
      artifacts.setRules(custom, disabled);
      return { ok: true as const };
    },
    "artifacts.preview": ({ repoId, artifactId }) => artifacts.preview(repoId, artifactId),
    "artifacts.open": ({ repoId, artifactId }) => artifacts.open(repoId, artifactId),
    "artifacts.sendBack": ({ repoId, artifactId, force }) => artifacts.sendBack(repoId, artifactId, force),
    "artifacts.dropCopy": ({ repoId, artifactId }) => {
      artifacts.dropCopy(repoId, artifactId);
      return { ok: true as const };
    },
    "repos.add": async ({ projectId, hostId, path: repoPath, name, kind }) => {
      const trimmed = repoPath.trim().replace(/[\\/]+$/, "") || repoPath.trim();
      const peer = await hosts.peer(hostId);
      const defaultName = trimmed.split(/[\\/]/).filter(Boolean).pop() || trimmed;
      if (kind === "folder") {
        // A folder must exist; a checkout belongs in the project as a repository instance instead.
        const listing = await peer.call("fs.list", { path: trimmed }).catch((err: Error) => {
          throw new Error(`Not a usable folder: ${err.message}`);
        });
        const { vcs } = await peer.call("vcs.detect", { path: listing.path });
        if (vcs) throw new Error(`That folder is in a ${VCS_INFO[vcs].name} repository: add it as a repository instance instead.`);
        const folder = store.addRepo({ projectId, hostId, path: listing.path, name: name?.trim() || defaultName, kind: "folder" });
        changed();
        void artifacts.scan(folder.id);
        return folder;
      }
      // Which version control it is under, and its status, before saving it.
      const { vcs } = await peer.call("vcs.detect", { path: trimmed }).catch((err: Error) => {
        throw new Error(`Not a usable folder: ${err.message}`);
      });
      if (!vcs) throw new Error(`Not a repository checkout (${Object.values(VCS_INFO).map((v) => v.name).join(", ")}): add it as a folder instead.`);
      const status = await peer.call("vcs.status", { vcs, path: trimmed, fetch: false }).catch((err: Error) => {
        throw new Error(`Not a usable ${VCS_INFO[vcs].name} checkout: ${err.message}`);
      });
      const repo = store.addRepo({
        projectId,
        hostId,
        kind: vcs,
        path: trimmed,
        name: name?.trim() || defaultName,
        remoteUrl: status.remoteUrl,
        identity: status.identity,
      });
      changed();
      void statuses.refresh(repo.id, true);
      void artifacts.scan(repo.id);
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
    "repos.searchFiles": async ({ repoId, query, limit }) => {
      const { repo } = repoAndHost(repoId);
      return (await hosts.peer(repo.hostId)).call("fs.searchFiles", { path: repo.path, query, limit: limit ?? 50 });
    },
    "agents.detect": async ({ hostId }) => (await hosts.peer(hostId)).call("agent.detect", {}),
    "agents.install": async ({ hostId, agent }) => {
      const r = await (await hosts.peer(hostId)).call("agent.install", { agent }, { timeoutMs: 16 * 60_000 });
      log(`[agents] install ${agent} on ${store.getHost(hostId)?.name ?? hostId}: ${r.ok ? "ok" : "failed"}`);
      return r;
    },
    "sessions.create": async ({ repoId, agent, locations }) => {
      // Before the agent starts: the revision its changes are compared against.
      const base = await revisionOf(repoId);
      const s = await sessions.create(repoId, agent, locations ?? []);
      if (base) {
        store.updateSession(s.id, { baseRevision: base });
        changed();
      }
      return store.getSession(s.id) ?? s;
    },
    "sessions.setLocations": ({ sessionId, repoIds }) => sessions.setLocations(sessionId, repoIds),
    "sessions.prompt": ({ sessionId, text, attachments: images, queue }) => sessions.prompt(sessionId, text, images ?? [], queue === true),
    "sessions.claudeHistory": async ({ repoId }) => ({ sessions: await sessions.claudeHistory(repoId) }),
    "sessions.importClaude": ({ repoId, claudeSessionId }) => sessions.importClaude(repoId, claudeSessionId),
    "attachments.upload": ({ name, mimeType, data }) => attachments.save(name, mimeType, data),
    "sessions.dequeue": async ({ sessionId, id, send }) => {
      await sessions.dequeue(sessionId, id, send);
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
    "sessions.setModel": async ({ sessionId, model }) => {
      await sessions.setControl(sessionId, "model", model);
      return { ok: true as const };
    },
    "sessions.setMode": async ({ sessionId, mode }) => {
      await sessions.setControl(sessionId, "mode", mode);
      return { ok: true as const };
    },
    "sessions.setEffort": async ({ sessionId, effort }) => {
      await sessions.setControl(sessionId, "effort", effort);
      return { ok: true as const };
    },
    "sessions.mcpStatus": async ({ sessionId }) => ({ servers: await sessions.mcp(sessionId) }),
    "sessions.mcpAction": async ({ sessionId, server, action }) => ({ servers: await sessions.mcp(sessionId, { server, action }) }),
    "sessions.answerQuestion": async ({ sessionId, requestId, answers }) => {
      await sessions.answerQuestion(sessionId, requestId, answers);
      return { ok: true as const };
    },
    "sessions.rewind": ({ sessionId, seq, conversation, code }) => sessions.rewind(sessionId, seq, conversation, code),
    "sessions.stop": async ({ sessionId }) => {
      await sessions.stop(sessionId);
      return { ok: true as const };
    },
    "sessions.remove": async ({ sessionId }) => {
      // A session linked to a work item keeps its log (on this computer) after it's deleted.
      logs.trySave(sessionId);
      await sessions.remove(sessionId);
      return { ok: true as const };
    },
    "sessions.rename": ({ sessionId, title }) => {
      sessions.rename(sessionId, title);
      return { ok: true as const };
    },
    "sessions.setPinned": ({ sessionId, pinned }) => {
      sessions.setPinned(sessionId, pinned);
      return { ok: true as const };
    },
    "sessions.setCompleted": async ({ sessionId, completed }) => {
      await sessions.setCompleted(sessionId, completed);
      if (completed) logs.trySave(sessionId);
      return { ok: true as const };
    },
    "sessions.transcript": ({ sessionId }) => ({ events: sessions.transcript(sessionId) }),
    "actions.openInEditor": async ({ repoId }) => {
      const { repo, host } = repoAndHost(repoId);
      return { command: await openInEditor(repo, host) };
    },
    "actions.openInShell": async ({ repoId }) => {
      const { repo, host } = repoAndHost(repoId);
      return { command: await openInShell(repo, host, store.getHubSettings().terminal) };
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
      handlers: {
        ...base,
        "client.info": () => ({ remote: who.remote, deviceName: who.device?.name ?? null }),
        // Tie the subscription to the paired device, so unpairing also stops its notifications.
        "push.subscribe": ({ subscription }) => {
          push.subscribe(subscription, who.device?.id ?? null);
          return { ok: true as const };
        },
      },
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

  const local = createFrontend({ kind: "local", webDist, auth, onConnection, attachments, previews: artifacts, logs });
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
        attachments,
        previews: artifacts,
        logs,
      }),
    opts.remotePort ?? Number(process.env.PROJAI_REMOTE_PORT ?? 4318),
    log,
  );

  const bindHost = opts.host ?? "127.0.0.1";
  const port = await listen(local.server, opts.port ?? 4317, bindHost);

  hosts.connectAll();
  statuses.start();
  trackers.start();
  artifacts.start();
  void remote.start();
  const url = `http://${bindHost}:${port}`;
  log(`projAI hub listening on ${url}${webDist ? "" : " (API only)"} — data in ${dataDir}`);

  return {
    url,
    port,
    close: async () => {
      closing = true;
      if (pushTimer) clearTimeout(pushTimer);
      sessions.shutdown();
      statuses.stop();
      trackers.stop();
      artifacts.stop();
      hosts.closeAll();
      await remote.close();
      await closeServer(local.server, local.wss);
      store.close();
    },
  };
}
