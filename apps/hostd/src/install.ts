import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENTS, installCommand, parseCommandOverride, type AgentKind } from "@projai/contracts";

/**
 * Agent CLIs on this computer: installing them (the vendor's installer, or npm into ~/.projai/npm, never needing
 * admin rights), and finding them where installers put them. hostd usually runs from a non-interactive ssh
 * command, whose PATH misses what your shell profile (or, on Windows, your user PATH) adds, so those are added too.
 */

const isWindows = process.platform === "win32";

export const npmPrefix = () => path.join(os.homedir(), ".projai", "npm");

/** npm's own script next to this Node (so no shell or PATH lookup is needed), or null to use `npm` from PATH. */
function npmCli(): string | null {
  const dir = path.dirname(process.execPath);
  for (const c of [path.join(dir, "node_modules", "npm", "bin", "npm-cli.js"), path.join(dir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")]) {
    if (existsSync(c)) return c;
  }
  return null;
}

/** Folders your login shell (or Windows user and system PATH) has, plus where agent installers put things. */
export function userPathDirs(): string[] {
  const home = os.homedir();
  const dirs: string[] = [];
  if (isWindows) {
    for (const key of ["HKCU\\Environment", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"]) {
      try {
        const out = execFileSync("reg", ["query", key, "/v", "Path"], { encoding: "utf8", timeout: 5000, windowsHide: true });
        const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(out);
        if (m) dirs.push(...m[1]!.split(";").map((d) => d.replace(/%([^%]+)%/g, (_, v: string) => process.env[v] ?? `%${v}%`)));
      } catch {
        /* no such value */
      }
    }
    dirs.push(path.join(home, ".local", "bin"), path.join(process.env.APPDATA ?? path.join(home, "AppData", "Roaming"), "npm"), npmPrefix());
  } else {
    try {
      // The login shell's PATH (~/.profile, ~/.bash_profile, ~/.zprofile), behind a marker in case they print things.
      const out = execFileSync(process.env.SHELL || "/bin/sh", ["-lc", 'printf "__PROJAI_PATH__%s" "$PATH"'], {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const i = out.lastIndexOf("__PROJAI_PATH__");
      if (i >= 0) dirs.push(...out.slice(i + "__PROJAI_PATH__".length).split(":"));
    } catch {
      /* no usable login shell */
    }
    dirs.push(path.join(home, ".local", "bin"), path.join(npmPrefix(), "bin"), path.join(home, ".npm-global", "bin"), "/usr/local/bin", "/opt/homebrew/bin");
  }
  return [...new Set(dirs.map((d) => d.trim()).filter((d) => d && path.isAbsolute(d) && existsSync(d)))];
}

/** Adds those folders to this process's PATH (after what's there), so agents are found and can find their tools. */
export function augmentPath(dirs: string[] = userPathDirs()) {
  const current = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const norm = (d: string) => (isWindows ? d.toLowerCase().replace(/[\\/]+$/, "") : d.replace(/\/+$/, ""));
  const have = new Set(current.map(norm));
  const added = dirs.filter((d) => !have.has(norm(d)));
  if (added.length) process.env.PATH = [...current, ...added].join(path.delimiter);
  return added;
}

export type Runner = (argv: string[]) => Promise<{ code: number | null; output: string }>;

/** Runs a command without a terminal, keeping the end of its output; installers get 15 minutes. */
export const runCommand: Runner = (argv) =>
  new Promise((resolve) => {
    const shell = isWindows && /\.(cmd|bat)$/i.test(argv[0]!);
    const child = spawn(argv[0]!, argv.slice(1), { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell, env: { ...process.env, CI: "1" } });
    let output = "";
    const keep = (d: Buffer) => {
      output = (output + d.toString("utf8")).slice(-6000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => child.kill(), 15 * 60_000);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: null, output: `${output}\n${err.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });

export async function installAgent(kind: AgentKind, run: Runner = runCommand, platform: string = process.platform) {
  // PROJAI_INSTALL_<KIND> runs your own installer instead (a mirror, an internal package; tests use it too).
  const override = parseCommandOverride(process.env[`PROJAI_INSTALL_${kind.toUpperCase()}`]);
  const { argv, display } = override
    ? { argv: override, display: override.join(" ") }
    : installCommand(kind, platform, { node: process.execPath, npmCli: npmCli(), prefix: npmPrefix() });
  const r = await run(argv);
  // Strip terminal colours from the installer's output.
  const output = r.output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
  return { ok: r.code === 0, command: display, output: output || (r.code === 0 ? "Done." : `${AGENTS[kind].label}'s installer failed (exit ${r.code ?? "?"})`) };
}
