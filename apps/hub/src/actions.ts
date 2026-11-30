import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cmdExeLine, remoteRunCommand, remoteShellCommand, terminalArgv, terminalsFor, vscodeArgs, type Host, type Repo } from "@projai/contracts";

/**
 * "Open in VS Code" and "Open in shell" run on the machine the hub runs on
 * (your desktop), not on the repo's host. Remote repos are reached via ssh.
 */

function quoteForDisplay(a: string) {
  return /^[\w@%+=:,./\\-]+$/.test(a) ? a : JSON.stringify(a);
}

/**
 * Starts a program on this computer, detached; resolves with the command as you could type it. Never through a
 * shell, which would split arguments at spaces and act on "&&", ";" or "%" in them (an ssh command for another
 * computer has all of these). Windows batch files (`code` is code.cmd) can only run in cmd.exe: their arguments are
 * escaped for it (`cmdExeLine`).
 */
export function launch(cmd: string, args: string[], opts: { cwd?: string } = {}): Promise<string> {
  const display = [cmd, ...args].map(quoteForDisplay).join(" ");
  let file = cmd;
  let argv = args;
  const batch = process.platform === "win32" ? findOnPath(cmd) : null;
  const viaCmd = !!batch && /\.(cmd|bat)$/i.test(batch);
  if (viaCmd) {
    file = process.env.ComSpec || "cmd.exe";
    argv = ["/d", "/s", "/c", `"${cmdExeLine(batch!, args)}"`];
  }
  return new Promise((resolve, reject) => {
    const child = spawn(file, argv, {
      cwd: opts.cwd,
      detached: true,
      stdio: "ignore",
      // cmd.exe's own console window isn't wanted; the program it starts opens its own.
      windowsHide: viaCmd,
      windowsVerbatimArguments: viaCmd,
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

/**
 * The file `cmd` runs on this computer: a path as it is, else the first match on PATH. On Windows a name without an
 * extension takes those of PATHEXT, as Windows does (VS Code's bin folder has both a `code` sh script and code.cmd).
 */
export function findOnPath(cmd: string): string | null {
  const win = process.platform === "win32";
  const names = win && !path.extname(cmd) ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((e) => cmd + e) : [cmd];
  const dirs = /[\\/]/.test(cmd) ? [""] : (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    for (const n of names) {
      const p = d ? path.join(d, n) : n;
      if (fs.existsSync(p) && !fs.statSync(p).isDirectory()) return p;
    }
  }
  return null;
}

/** Is `cmd` an executable on this computer's PATH (Windows: with its extensions)? */
export const onPath = (cmd: string) => findOnPath(cmd) !== null;

/** Terminal presets found on this computer. */
export function installedTerminals(): string[] {
  return terminalsFor(process.platform)
    .filter((t) => onPath(t.command[0]!))
    .map((t) => t.id);
}

/**
 * The terminal to open: PROJAI_TERMINAL ("kitty -e", for tests), your choice in Settings (`saved`), else the first
 * preset found for this OS. macOS without one of those uses Terminal.app through osascript.
 */
function terminalCommand(saved: string[] | null, run: string[] | null, cwd: string, title: string): { cmd: string; args: string[]; cwd?: string } {
  const override = process.env.PROJAI_TERMINAL?.trim();
  if (override) {
    const [cmd, ...pre] = override.split(/\s+/);
    return { cmd: cmd!, args: [...pre, ...(run ?? [])], cwd };
  }
  const template = saved ?? terminalsFor(process.platform).find((t) => onPath(t.command[0]!))?.command ?? null;
  if (template) {
    const [cmd, ...args] = terminalArgv(template, { cwd, title, run });
    return { cmd: cmd!, args, cwd };
  }
  if (process.platform === "darwin") {
    if (!run) return { cmd: "open", args: ["-a", "Terminal", cwd] };
    return {
      cmd: "osascript",
      args: ["-e", `tell application "Terminal" to do script ${JSON.stringify(run.map(quoteForDisplay).join(" "))}`, "-e", 'tell application "Terminal" to activate'],
    };
  }
  throw new Error("No terminal found on this computer. Choose one in Settings → General.");
}

export function openInShell(repo: Repo, host: Host, terminal: string[] | null): Promise<string> {
  const title = host.kind === "local" ? repo.name : `${repo.name} on ${host.name}`;
  if (host.kind === "local") {
    const t = terminalCommand(terminal, null, repo.path, title);
    return launch(t.cmd, t.args, { cwd: t.cwd });
  }
  const remote = remoteShellCommand(repo.path, host.platform);
  const t = terminalCommand(terminal, ["ssh", "-t", host.sshTarget ?? "", remote], os.homedir(), title);
  return launch(t.cmd, t.args, { cwd: t.cwd });
}

/**
 * Runs an agent's CLI (`argv`, as found on its computer) in a terminal on this computer: in `cwd` here, or through
 * `ssh -t` in `cwd` on another computer.
 */
export function openInTerminal(argv: string[], cwd: string, host: Host, title: string, terminal: string[] | null): Promise<string> {
  if (host.kind === "local") {
    const t = terminalCommand(terminal, argv, cwd, title);
    return launch(t.cmd, t.args, { cwd: t.cwd });
  }
  const t = terminalCommand(terminal, ["ssh", "-t", host.sshTarget ?? "", remoteRunCommand(cwd, argv, host.platform)], os.homedir(), title);
  return launch(t.cmd, t.args, { cwd: t.cwd });
}

/** Opens a link with the app that handles it (claude:// is Claude's desktop app). PROJAI_OPENER overrides it (tests). */
export function openUrl(url: string): Promise<string> {
  const override = process.env.PROJAI_OPENER?.trim();
  if (override) {
    const [cmd, ...pre] = override.split(/\s+/);
    return launch(cmd!, [...pre, url]);
  }
  if (process.platform === "darwin") return launch("open", [url]);
  if (process.platform === "win32") return launch("rundll32", ["url.dll,FileProtocolHandler", url]);
  return launch("xdg-open", [url]);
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
  // Explorer opens a file in its default app (cmd's `start` would need its own quoting).
  if (process.platform === "win32") return launch("explorer", [file]);
  return launch("xdg-open", [file]);
}
