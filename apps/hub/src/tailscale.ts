import { execFile } from "node:child_process";
import { parseTailscaleStatus, type TailscaleInfo } from "@projai/contracts";

/**
 * Thin wrapper around the `tailscale` CLI. projAI never configures Tailscale
 * behind the user's back: `serve` is only called when the user picks the
 * "Tailscale (HTTPS)" remote mode, and turned off when they leave it.
 */

/** Overridable for tests and unusual installs. Read per call so it can change at runtime. */
const tsBinary = () => process.env.PROJAI_TAILSCALE ?? "tailscale";

function run(args: string[], timeoutMs = 10_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(tsBinary(), args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : -1) : 0;
      const missing = (err as NodeJS.ErrnoException | null)?.code === "ENOENT";
      resolve({ code: missing ? 127 : code, stdout: String(stdout), stderr: String(stderr || (err && !stdout ? err.message : "")) });
    });
  });
}

const NOT_INSTALLED: TailscaleInfo = {
  installed: false,
  running: false,
  dnsName: null,
  ipv4: null,
  httpsAvailable: false,
  error: "Tailscale is not installed on this computer (https://tailscale.com/download)",
};

export async function tailscaleInfo(): Promise<TailscaleInfo> {
  const r = await run(["status", "--json"]);
  if (r.code === 127) return NOT_INSTALLED;
  // `status --json` prints JSON even when logged out; parse whatever we got.
  if (r.stdout.trim().startsWith("{")) return parseTailscaleStatus(r.stdout);
  return { ...NOT_INSTALLED, installed: true, error: r.stderr.trim() || "Could not read tailscale status" };
}

export const serveCommand = (port: number) => `tailscale serve --bg http://127.0.0.1:${port}`;
export const serveOffCommand = () => "tailscale serve --https=443 off";

/** Publishes 127.0.0.1:<port> on https://<machine>.<tailnet>.ts.net via `tailscale serve`. */
export async function serveOn(port: number): Promise<{ ok: boolean; error: string | null }> {
  const r = await run(["serve", "--bg", `http://127.0.0.1:${port}`], 30_000);
  if (r.code === 0) return { ok: true, error: null };
  const msg = (r.stderr || r.stdout).trim();
  // On Linux, serve needs root unless the user is the Tailscale operator.
  const hint = /access denied|operator|permission/i.test(msg) ? " Run `sudo tailscale set --operator=$USER` once, then try again." : "";
  return { ok: false, error: `tailscale serve failed: ${msg.split("\n").slice(-3).join(" ")}${hint}` };
}

export async function serveOff(): Promise<void> {
  await run(["serve", "--https=443", "off"], 15_000);
}
