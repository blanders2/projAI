import type http from "node:http";
import type { WebSocketServer } from "ws";
import { RemoteMode, type RemoteStatus, type TailscaleInfo } from "@projai/contracts";
import { closeServer, listen } from "./frontend.ts";
import type { Store } from "./store.ts";
import { serveCommand, serveOff, serveOn, tailscaleInfo } from "./tailscale.ts";

const SETTING = "remote_mode";

/**
 * Runs (or not) the remote listener according to the chosen mode.
 * The local listener is never affected by anything here.
 */
export class RemoteAccess {
  private mode: RemoteMode = "off";
  private current: { server: http.Server; wss: WebSocketServer } | null = null;
  private url: string | null = null;
  private error: string | null = null;
  private manualCommand: string | null = null;
  private ts: TailscaleInfo | null = null;
  private tsAt = 0;
  private applying: Promise<void> = Promise.resolve();

  constructor(
    private store: Store,
    private makeFrontend: () => { server: http.Server; wss: WebSocketServer },
    private port: number,
    private log: (m: string) => void,
  ) {
    const saved = RemoteMode.safeParse(store.getSetting(SETTING));
    this.mode = saved.success ? saved.data : "off";
  }

  /** Starts whatever mode was saved. Never throws: problems show up in status(). */
  start(): Promise<void> {
    return this.configure(this.mode);
  }

  configure(mode: RemoteMode): Promise<void> {
    this.applying = this.applying.then(() => this.apply(mode)).catch(() => {});
    return this.applying;
  }

  /** Whether the phone reaches us over HTTPS (so the device cookie can be Secure). */
  secure(): boolean {
    return this.mode === "tailscale-serve";
  }

  allowedHosts(): (string | null)[] {
    return [this.ts?.dnsName ?? null, this.ts?.ipv4 ?? null];
  }

  async status(): Promise<RemoteStatus> {
    await this.applying;
    return {
      mode: this.mode,
      listening: this.current !== null,
      url: this.url,
      error: this.error,
      manualCommand: this.manualCommand,
      tailscale: await this.tailscale(),
      devices: this.store.listDevices(),
      background: process.env.PROJAI_SERVICE === "1",
    };
  }

  pairingUrl(code: string): string | null {
    return this.url ? `${this.url.replace(/\/$/, "")}/pair#code=${code}` : null;
  }

  async close() {
    await this.applying;
    await this.stopListener();
    if (this.mode === "tailscale-serve") await serveOff().catch(() => {});
  }

  private async tailscale(force = false): Promise<TailscaleInfo> {
    if (force || !this.ts || Date.now() - this.tsAt > 5_000) {
      this.ts = await tailscaleInfo();
      this.tsAt = Date.now();
    }
    return this.ts;
  }

  private async stopListener() {
    if (!this.current) return;
    await closeServer(this.current.server, this.current.wss);
    this.current = null;
  }

  private async apply(mode: RemoteMode) {
    const previous = this.mode;
    await this.stopListener();
    if (previous === "tailscale-serve" && mode !== "tailscale-serve") await serveOff().catch(() => {});
    this.mode = mode;
    this.store.setSetting(SETTING, mode);
    this.url = null;
    this.error = null;
    this.manualCommand = null;
    if (mode === "off") return;

    const ts = await this.tailscale(true);
    if (!ts.installed || !ts.running) {
      this.error = ts.error ?? "Tailscale is not running";
      return;
    }

    try {
      if (mode === "tailnet-ip") {
        if (!ts.ipv4) throw new Error("This computer has no Tailscale IPv4 address");
        await this.listenOn(ts.ipv4);
        this.url = `http://${ts.dnsName ?? ts.ipv4}:${this.port}/`;
      } else {
        // Loopback only: Tailscale's own proxy is the sole way in from outside.
        await this.listenOn("127.0.0.1");
        if (!ts.dnsName) throw new Error("MagicDNS is off, so there is no HTTPS name for this computer");
        this.url = `https://${ts.dnsName}/`;
        if (!ts.httpsAvailable) {
          this.error = "HTTPS certificates are not enabled for your tailnet. Turn on HTTPS in the Tailscale admin console (DNS page), then switch modes again.";
        }
        const r = await serveOn(this.port);
        if (!r.ok) {
          this.error = r.error;
          this.manualCommand = serveCommand(this.port);
        }
      }
      this.log(`remote access: ${mode} at ${this.url}${this.error ? ` (${this.error})` : ""}`);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  private async listenOn(host: string) {
    const fe = this.makeFrontend();
    try {
      await listen(fe.server, this.port, host);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      throw new Error(code === "EADDRINUSE" ? `Port ${this.port} is already in use (set PROJAI_REMOTE_PORT)` : String(err));
    }
    this.current = fe;
  }
}
