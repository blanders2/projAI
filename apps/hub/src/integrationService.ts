import type { IntegrationStatus } from "@projai/contracts";
import type { HostManager } from "./hostManager.ts";
import type { SkillService } from "./skills.ts";
import type { Store } from "./store.ts";

/**
 * projAI's Claude plugin on every computer: installed (or brought up to date) when a computer connects and when the
 * shared skills change, while `HubSettings.claudeIntegration` is on; removed everywhere when it is turned off.
 * PROJAI_AUTO_INTEGRATION=0 (tests) keeps it from happening on its own.
 */
export class IntegrationService {
  private last = new Map<string, IntegrationStatus>();

  constructor(
    private store: Store,
    private hosts: HostManager,
    private skills: SkillService,
    private log: (m: string) => void,
    private changed: () => void,
    private auto = process.env.PROJAI_AUTO_INTEGRATION !== "0",
  ) {}

  private connected(): string[] {
    return this.hosts
      .states()
      .filter((s) => s.state === "connected")
      .map((s) => s.hostId);
  }

  async status(): Promise<{ hostId: string; status: IntegrationStatus }[]> {
    return Promise.all(
      this.store.listHosts().map(async (h) => {
        if (!this.connected().includes(h.id)) return { hostId: h.id, status: { state: "error" as const, version: null, error: "Not connected" } };
        try {
          const status = await (await this.hosts.peer(h.id)).call("integration.status", {}, { timeoutMs: 60_000 });
          this.last.set(h.id, status);
          return { hostId: h.id, status };
        } catch (err) {
          return { hostId: h.id, status: { state: "error" as const, version: null, error: errorText(err) } };
        }
      }),
    );
  }

  async install(hostId: string): Promise<IntegrationStatus> {
    const { bundle, problems } = await this.skills.bundle().catch((err: unknown) => ({ bundle: null, problems: [errorText(err)] }));
    for (const p of problems) this.log(`[integration] ${p}`);
    const status = await (await this.hosts.peer(hostId)).call("integration.install", { skills: bundle }, { timeoutMs: 300_000 });
    this.note(hostId, status, "installed");
    return status;
  }

  async remove(hostId: string): Promise<IntegrationStatus> {
    const status = await (await this.hosts.peer(hostId)).call("integration.remove", {}, { timeoutMs: 120_000 });
    this.note(hostId, status, "removed");
    return status;
  }

  private note(hostId: string, status: IntegrationStatus, what: string) {
    this.last.set(hostId, status);
    const name = this.store.getHost(hostId)?.name ?? hostId;
    if (status.state === "error") this.log(`[integration] ${name}: ${status.error}`);
    else this.log(`[integration] ${name}: ${what} (${status.state}${status.version ? ` ${status.version}` : ""})`);
    this.changed();
  }

  /** A computer connected: make sure it has the current plugin. */
  onConnected(hostId: string) {
    if (!this.auto || !this.store.getHubSettings().claudeIntegration) return;
    void this.install(hostId).catch((err: unknown) => this.log(`[integration] ${this.store.getHost(hostId)?.name ?? hostId}: ${errorText(err)}`));
  }

  /** Settings changed: follow the switch, and give every computer the new skills. */
  onSettings(before: { claudeIntegration: boolean; skillDirs: unknown }, after: { claudeIntegration: boolean; skillDirs: unknown }) {
    if (!this.auto) return;
    const skillsChanged = JSON.stringify(before.skillDirs) !== JSON.stringify(after.skillDirs);
    if (after.claudeIntegration && (skillsChanged || !before.claudeIntegration)) {
      for (const id of this.connected()) this.onConnected(id);
    } else if (!after.claudeIntegration && before.claudeIntegration) {
      for (const id of this.connected()) void this.remove(id).catch((err: unknown) => this.log(`[integration] ${errorText(err)}`));
    }
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
