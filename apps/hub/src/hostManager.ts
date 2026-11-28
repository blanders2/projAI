import type { Handlers, Host, HostState, HubFromHostdMethods } from "@projai/contracts";
import { connectHost, type HostConnection, type HostdPeer } from "./hostConnection.ts";
import type { Store } from "./store.ts";

const RETRY_MS = [5_000, 15_000, 60_000, 300_000];

interface Entry {
  state: HostState;
  conn: HostConnection | null;
  connecting: Promise<HostdPeer> | null;
  retries: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  removed: boolean;
}

export interface HostHooks {
  /** A notification hostd sent on its own (agent activity). */
  onNotification?: (hostId: string, method: string, params: unknown) => void;
  /** The hostd process for a host went away; anything it was running is gone. */
  onDisconnected?: (hostId: string, reason: string) => void;
  /** Requests a host's hostd makes of the hub (hook events, the projAI tools). */
  handlers?: (hostId: string) => Partial<Handlers<typeof HubFromHostdMethods>>;
}

/** Keeps one hostd connection per host, reconnecting with backoff. */
export class HostManager {
  private entries = new Map<string, Entry>();

  constructor(
    private store: Store,
    private onChange: () => void,
    private onConnected: (hostId: string) => void,
    private log: (hostId: string, msg: string) => void,
    private hooks: HostHooks = {},
  ) {}

  states(): HostState[] {
    return this.store.listHosts().map((h) => this.entry(h.id).state);
  }

  connectAll() {
    for (const h of this.store.listHosts()) void this.peer(h.id).catch(() => {});
  }

  /** Returns a connected peer, connecting if needed. */
  peer(hostId: string): Promise<HostdPeer> {
    const e = this.entry(hostId);
    if (e.conn) return Promise.resolve(e.conn.peer);
    if (e.connecting) return e.connecting;
    const host = this.store.getHost(hostId);
    if (!host) return Promise.reject(new Error("Unknown host"));
    if (e.retryTimer) clearTimeout(e.retryTimer);
    e.retryTimer = null;
    e.connecting = this.open(host, e).finally(() => (e.connecting = null));
    return e.connecting;
  }

  /** Manual reconnect: drop the current connection and reset backoff. */
  reconnect(hostId: string): Promise<HostdPeer> {
    const e = this.entry(hostId);
    e.retries = 0;
    e.conn?.close();
    e.conn = null;
    return this.peer(hostId);
  }

  remove(hostId: string) {
    const e = this.entries.get(hostId);
    if (!e) return;
    e.removed = true;
    if (e.retryTimer) clearTimeout(e.retryTimer);
    e.conn?.close();
    this.entries.delete(hostId);
  }

  closeAll() {
    for (const id of [...this.entries.keys()]) this.remove(id);
  }

  private async open(host: Host, e: Entry): Promise<HostdPeer> {
    this.set(e, { state: "connecting", error: null });
    try {
      const conn = await connectHost(
        host,
        (m) => this.log(host.id, m),
        (method, params) => this.hooks.onNotification?.(host.id, method, params),
        this.hooks.handlers?.(host.id) ?? {},
      );
      const info = await conn.peer.call("ping", {});
      if (e.removed) {
        conn.close();
        throw new Error("Host was removed");
      }
      e.conn = conn;
      e.retries = 0;
      if (host.platform !== info.platform) this.store.setHostPlatform(host.id, info.platform);
      this.set(e, { state: "connected", error: null, hostdVersion: info.version });
      this.log(host.id, `connected: ${info.hostname} (${info.platform}, node ${info.nodeVersion})`);
      void conn.closed.then((why) => {
        this.hooks.onDisconnected?.(host.id, why);
        if (e.conn !== conn) return;
        e.conn = null;
        if (e.removed) return;
        this.set(e, { state: "error", error: why });
        this.scheduleRetry(host.id, e);
      });
      this.onConnected(host.id);
      return conn.peer;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.set(e, { state: "error", error: msg });
      this.scheduleRetry(host.id, e);
      throw err;
    }
  }

  private scheduleRetry(hostId: string, e: Entry) {
    if (e.removed || e.retryTimer) return;
    const delay = RETRY_MS[Math.min(e.retries, RETRY_MS.length - 1)]!;
    e.retries++;
    e.retryTimer = setTimeout(() => {
      e.retryTimer = null;
      void this.peer(hostId).catch(() => {});
    }, delay);
    e.retryTimer.unref?.();
  }

  private set(e: Entry, patch: Partial<HostState>) {
    e.state = { ...e.state, ...patch };
    this.onChange();
  }

  private entry(hostId: string): Entry {
    let e = this.entries.get(hostId);
    if (!e) {
      e = {
        state: { hostId, state: "disconnected", error: null, hostdVersion: null },
        conn: null,
        connecting: null,
        retries: 0,
        retryTimer: null,
        removed: false,
      };
      this.entries.set(hostId, e);
    }
    return e;
  }
}
