/**
 * "Open in shell" runs a terminal on the computer you run projAI on: in the folder for this computer's instances, or
 * running `ssh` for other computers'. The terminal is `HubSettings.terminal` (a preset below or your own command), or
 * the first preset found when that is null.
 *
 * Placeholders: {cwd} (the folder), {title} (e.g. "api on lab-server") and {command} (the command to run, spread into
 * as many arguments as it has). To open a folder there is no command: {command} is left out, and so is a "-e" or "--"
 * right before it.
 */

export type TerminalPreset = { id: string; label: string; command: string[]; platforms: string[] };

export const TERMINALS: TerminalPreset[] = [
  {
    id: "terminalgoblin",
    label: "TerminalGoblin",
    command: ["terminalgoblin", "--cwd", "{cwd}", "--title", "{title}", "-e", "{command}"],
    platforms: ["linux"],
  },
  { id: "gnome-terminal", label: "GNOME Terminal", command: ["gnome-terminal", "--working-directory={cwd}", "--title={title}", "--", "{command}"], platforms: ["linux"] },
  { id: "konsole", label: "Konsole", command: ["konsole", "--workdir", "{cwd}", "-e", "{command}"], platforms: ["linux"] },
  { id: "kitty", label: "kitty", command: ["kitty", "--directory", "{cwd}", "--title", "{title}", "{command}"], platforms: ["linux", "darwin"] },
  { id: "wezterm", label: "WezTerm", command: ["wezterm", "start", "--cwd", "{cwd}", "--", "{command}"], platforms: ["linux", "darwin", "win32"] },
  { id: "alacritty", label: "Alacritty", command: ["alacritty", "--working-directory", "{cwd}", "--title", "{title}", "-e", "{command}"], platforms: ["linux", "darwin", "win32"] },
  { id: "x-terminal-emulator", label: "System default (x-terminal-emulator)", command: ["x-terminal-emulator", "-e", "{command}"], platforms: ["linux"] },
  { id: "wt", label: "Windows Terminal", command: ["wt", "-d", "{cwd}", "--title", "{title}", "{command}"], platforms: ["win32"] },
];

/** The presets offered on a platform. */
export const terminalsFor = (platform: string) => TERMINALS.filter((t) => t.platforms.includes(platform));

/** Which preset a saved command is (for Settings), or null for your own. */
export function terminalPresetOf(command: readonly string[] | null): TerminalPreset | null {
  if (!command) return null;
  return TERMINALS.find((p) => p.command.length === command.length && p.command.every((a, i) => a === command[i])) ?? null;
}

/** The terminal command with its placeholders filled in; `run` null opens a shell in `cwd`. */
export function terminalArgv(template: readonly string[], v: { cwd: string; title: string; run: string[] | null }): string[] {
  const wt = isWindowsTerminal(template[0] ?? "");
  const value = (s: string) => (wt ? s.replace(/;/g, "\\;") : s);
  const out: string[] = [];
  template.forEach((a, i) => {
    if (a === "{command}") {
      if (v.run) out.push(...(wt ? v.run.map(wtCommandArg) : v.run));
      return;
    }
    // No command: leave out the flag that introduces it.
    if (!v.run && (a === "-e" || a === "--") && template[i + 1] === "{command}") return;
    out.push(a.replace(/\{(cwd|title)\}/g, (_, k: "cwd" | "title") => value(v[k])));
  });
  return out;
}

/** Windows Terminal: `wt`, `wt.exe` or a path to it. */
export const isWindowsTerminal = (cmd: string) => /(^|[\\/])wt(\.exe)?$/i.test(cmd);

/**
 * One argument of the command Windows Terminal runs, escaped for how wt rebuilds that command: it splits its own
 * command line at every ";" not written "\;" (each part is another tab), and joins the command's arguments with
 * spaces, wrapping those that hold a space in quotes without escaping anything inside. So the quotes (and the
 * backslashes before them) are escaped here as the program it starts (e.g. ssh) reads its arguments.
 */
export function wtCommandArg(a: string): string {
  let s = a.replace(/(\\*)"/g, '$1$1\\"');
  if (a.includes(" ")) s = s.replace(/(\\+)$/, "$1$1"); // wt adds the closing quote
  return s.replace(/;/g, "\\;");
}

/**
 * The line for `cmd.exe /d /s /c "<line>"` that runs a batch file (`code.cmd`, npm shims) with exactly these
 * arguments: each one quoted as programs read their arguments, then everything cmd.exe would act on escaped with ^,
 * the quotes too, so cmd never sees a quoted part and leaves "&", "%" and the like alone. The method of cross-spawn
 * (https://qntm.org/cmd). Arguments are escaped twice: batch files pass them on with %* (code.cmd, npm's shims), and
 * cmd reads that line again, where an argument's own `\"` would end a quoted part.
 */
export function cmdExeLine(file: string, args: readonly string[]): string {
  const meta = /([()\][%!^"`<>&|;, *?])/g;
  const arg = (a: string) => `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`.replace(meta, "^$1").replace(meta, "^$1");
  return [file.replace(meta, "^$1"), ...args.map(arg)].join(" ");
}
