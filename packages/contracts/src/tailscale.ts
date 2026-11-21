import type { TailscaleInfo } from "./model.ts";

/**
 * Reads `tailscale status --json`. Only the fields projAI needs; anything
 * missing is treated as unavailable rather than an error.
 */
export function parseTailscaleStatus(json: string): TailscaleInfo {
  let s: Record<string, unknown>;
  try {
    s = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return { installed: true, running: false, dnsName: null, ipv4: null, httpsAvailable: false, error: "Could not read tailscale status" };
  }
  const self = (s.Self ?? {}) as Record<string, unknown>;
  const ips = Array.isArray(self.TailscaleIPs) ? (self.TailscaleIPs as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const dns = typeof self.DNSName === "string" && self.DNSName ? self.DNSName.replace(/\.$/, "") : null;
  const certDomains = Array.isArray(s.CertDomains) ? s.CertDomains : [];
  const running = s.BackendState === "Running";
  return {
    installed: true,
    running,
    dnsName: dns,
    ipv4: ips.find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)) ?? null,
    httpsAvailable: certDomains.length > 0,
    error: running ? null : `Tailscale is not connected (state: ${String(s.BackendState ?? "unknown")})`,
  };
}
