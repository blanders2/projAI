import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * `projai service install|uninstall|status`: runs the hub as a systemd user
 * service on Linux, so agents keep working and your phone can connect while
 * the desktop window is closed. The desktop app attaches to it when present.
 */

export const UNIT_NAME = "projai.service";
const unitPath = () => path.join(os.homedir(), ".config", "systemd", "user", UNIT_NAME);

/** Quotes a value for a systemd Environment= line (and escapes % specifiers). */
function systemdQuote(v: string): string {
  return `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;
}

export interface UnitInput {
  node: string;
  hubScript: string;
  env: Record<string, string | undefined>;
}

/**
 * Services start with a minimal environment. Capture what agents and ssh need
 * from the shell that runs `install`: PATH (claude, gemini, nvm's node) and the
 * ssh agent socket.
 */
export function serviceUnit({ node, hubScript, env }: UnitInput): string {
  const keep = ["PATH", "SSH_AUTH_SOCK", "PROJAI_HOME", "PROJAI_PORT", "PROJAI_REMOTE_PORT", "CLAUDE_CODE_EXECUTABLE"];
  const lines = keep.filter((k) => env[k]).map((k) => `Environment=${systemdQuote(`${k}=${env[k]}`)}`);
  return `[Unit]
Description=projAI hub (projects, repos, agent sessions, remote access)
After=network-online.target

[Service]
Type=simple
ExecStart=${systemdQuote(node)} ${systemdQuote(hubScript)}
Environment="PROJAI_SERVICE=1"
${lines.join("\n")}
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`;
}

function systemctl(...args: string[]): string {
  return execFileSync("systemctl", ["--user", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function runServiceCommand(cmd: string | undefined, hubScript: string): number {
  if (process.platform !== "linux") {
    console.error(`Background service install is Linux-only for now (this is ${process.platform}). Run the hub with \`pnpm start:web\` instead.`);
    return 1;
  }
  switch (cmd) {
    case "install": {
      const unit = serviceUnit({ node: process.execPath, hubScript, env: process.env });
      fs.mkdirSync(path.dirname(unitPath()), { recursive: true });
      fs.writeFileSync(unitPath(), unit);
      systemctl("daemon-reload");
      systemctl("enable", "--now", UNIT_NAME);
      console.log(`Installed and started ${UNIT_NAME} (${unitPath()}).`);
      console.log("It starts when you log in. To keep it running while logged out too: loginctl enable-linger $USER");
      console.log("After rebuilding projAI, restart it: systemctl --user restart projai");
      console.log("Installed or moved an agent CLI? Run `service install` again so the service sees your current PATH.");
      return 0;
    }
    case "uninstall": {
      try {
        systemctl("disable", "--now", UNIT_NAME);
      } catch {
        /* not installed */
      }
      fs.rmSync(unitPath(), { force: true });
      systemctl("daemon-reload");
      console.log(`Removed ${UNIT_NAME}.`);
      return 0;
    }
    case "status": {
      try {
        process.stdout.write(systemctl("status", "--no-pager", UNIT_NAME));
      } catch (err) {
        process.stdout.write(String((err as { stdout?: string }).stdout ?? "") || `${UNIT_NAME} is not installed.\n`);
      }
      return 0;
    }
    default:
      console.error("Usage: projai service install | uninstall | status");
      return 1;
  }
}
