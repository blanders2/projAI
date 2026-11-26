import { spawn } from "node:child_process";
import { remoteShellCommand, vscodeArgs, type Host, type Repo } from "@projai/contracts";

/**
 * "Open in VS Code" and "Open in shell" run on the machine the hub runs on
 * (your desktop), not on the repo's host. Remote repos are reached via ssh.
 */

function quoteForDisplay(a: string) {
  return /^[\w@%+=:,./\\-]+$/.test(a) ? a : JSON.stringify(a);
}

/** Starts a program on this computer, detached; resolves with the command as you could type it. */
export function launch(cmd: string, args: string[], opts: { cwd?: string } = {}): Promise<string> {
  const display = [cmd, ...args].map(quoteForDisplay).join(" ");
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      detached: true,
      stdio: "ignore",
      windowsHide: false,
      // `code` is a .cmd shim on Windows, which needs a shell to run.
      shell: process.platform === "win32",
    });
    child.once("error", (err) => reject(new Error(`Could not run ${cmd}: ${err.message}`)));
    child.once("spawn", () => {
      child.unref();
      resolve(display);
    });
  });
}

export function openInEditor(repo: Repo, host: Host): Promise<string> {
  const editor = process.env.PROJAI_EDITOR ?? "code";
  return launch(editor, vscodeArgs(repo, host));
}

/** Picks a terminal emulator for the hub's own OS. Override with PROJAI_TERMINAL ("kitty -e", "wezterm start --"). */
function terminalCommand(inner: string[] | null, cwd: string | null): { cmd: string; args: string[]; cwd?: string } {
  const override = process.env.PROJAI_TERMINAL?.trim();
  if (override) {
    const [cmd, ...pre] = override.split(/\s+/);
    return { cmd: cmd!, args: [...pre, ...(inner ?? [])], cwd: cwd ?? undefined };
  }
  switch (process.platform) {
    case "darwin":
      if (!inner) return { cmd: "open", args: ["-a", "Terminal", cwd ?? "."] };
      return {
        cmd: "osascript",
        args: ["-e", `tell application "Terminal" to do script ${JSON.stringify(inner.map(quoteForDisplay).join(" "))}`, "-e", 'tell application "Terminal" to activate'],
      };
    case "win32":
      // Windows Terminal; `start` keeps a console window open if wt is missing.
      if (!inner) return { cmd: "wt", args: ["-d", cwd ?? "."] };
      return { cmd: "wt", args: inner };
    default:
      return { cmd: "x-terminal-emulator", args: inner ? ["-e", ...inner] : [], cwd: cwd ?? undefined };
  }
}

export function openInShell(repo: Repo, host: Host): Promise<string> {
  if (host.kind === "local") {
    const t = terminalCommand(null, repo.path);
    return launch(t.cmd, t.args, { cwd: t.cwd });
  }
  const remote = remoteShellCommand(repo.path, host.platform);
  const t = terminalCommand(["ssh", "-t", host.sshTarget ?? "", remote], null);
  return launch(t.cmd, t.args, { cwd: t.cwd });
}

/**
 * Opens a file on this computer: with the given command (an artifact rule's "open with"), else the system's default
 * app. PROJAI_OPEN_COMMAND overrides the default (e.g. for tests).
 */
export function openFile(file: string, openWith: string[] | null): Promise<string> {
  if (openWith?.length) {
    const [cmd, ...args] = openWith.map((a) => a.replace(/\{file\}/g, file));
    return launch(cmd!, args.includes(file) ? args : [...args, file]);
  }
  const override = process.env.PROJAI_OPEN_COMMAND?.trim();
  if (override) {
    const [cmd, ...pre] = override.split(/\s+/);
    return launch(cmd!, [...pre, file]);
  }
  if (process.platform === "darwin") return launch("open", [file]);
  if (process.platform === "win32") return launch("cmd", ["/c", "start", '""', file]);
  return launch("xdg-open", [file]);
}
