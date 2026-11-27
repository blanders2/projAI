import { z } from "zod";

/**
 * Compare, don't edit (roadmap 15): projAI opens two files or folders in the diff tool you use, on the computer you
 * run projAI on. Files on other computers are copied into a temporary folder first, labelled with their computer and
 * path; changes made to those copies in the diff tool are not sent back.
 */

export const DiffToolPreset = z.object({ id: z.string(), label: z.string(), command: z.array(z.string()), folders: z.boolean() });
export type DiffToolPreset = z.infer<typeof DiffToolPreset>;

/** Placeholders: {left} {right} (paths) and {leftLabel} {rightLabel} (what they are, e.g. "api on lab-server"). */
export const DIFF_TOOLS: DiffToolPreset[] = [
  // "-" switches: Beyond Compare on Linux and macOS reads "/lefttitle=..." as more paths (and opens a merge of
  // three); Windows accepts "-" as well as "/".
  { id: "bcompare", label: "Beyond Compare", command: ["bcompare", "{left}", "{right}", "-lefttitle={leftLabel}", "-righttitle={rightLabel}"], folders: true },
  { id: "meld", label: "Meld", command: ["meld", "--label={leftLabel}", "--label={rightLabel}", "{left}", "{right}"], folders: true },
  { id: "winmerge", label: "WinMerge", command: ["WinMergeU", "/e", "/u", "/dl", "{leftLabel}", "/dr", "{rightLabel}", "{left}", "{right}"], folders: true },
  { id: "kdiff3", label: "KDiff3", command: ["kdiff3", "{left}", "{right}", "--L1", "{leftLabel}", "--L2", "{rightLabel}"], folders: true },
  // VS Code compares files only, not folders.
  { id: "vscode", label: "VS Code", command: ["code", "--diff", "{left}", "{right}"], folders: false },
];

/** The command with its placeholders filled in (each argument stays one argument: no shell quoting needed). */
export function diffCommand(command: readonly string[], v: { left: string; right: string; leftLabel: string; rightLabel: string }): string[] {
  return command.map((a) => a.replace(/\{(left|right|leftLabel|rightLabel)\}/g, (_, k: keyof typeof v) => v[k]));
}

/** Saved commands from older presets, read as today's (Beyond Compare's "/" switches broke on Linux). */
const OLD_PRESETS: [string[], string][] = [[["bcompare", "{left}", "{right}", "/lefttitle={leftLabel}", "/righttitle={rightLabel}"], "bcompare"]];

/** A saved diff command, with an older preset's command replaced by the preset's current one. */
export function currentDiffCommand(command: string[]): string[] {
  const old = OLD_PRESETS.find(([c]) => c.length === command.length && c.every((a, i) => a === command[i]));
  return old ? DIFF_TOOLS.find((t) => t.id === old[1])!.command : command;
}

/** Which preset a saved command is (for Settings), or null for your own. */
export function diffPresetOf(command: readonly string[] | null): DiffToolPreset | null {
  if (!command) return null;
  command = currentDiffCommand([...command]);
  return DIFF_TOOLS.find((p) => p.command.length === command.length && p.command.every((a, i) => a === command[i])) ?? null;
}

/** A file changed in a location since a commit (git's letters: M modified, A added, D deleted, R renamed, ? untracked). */
export const ChangedFile = z.object({ path: z.string(), status: z.string() });
export type ChangedFile = z.infer<typeof ChangedFile>;

/** "api on lab-server", or "api" for this computer; with a path inside it when there is one. */
export function compareLabel(location: string, computer: string | null, rel: string | null, what?: string): string {
  return [location, rel && rel !== "." ? `/${rel}` : "", what ? ` (${what})` : "", computer ? ` on ${computer}` : ""].join("");
}

/** A folder name made from a label, for the temporary copies. */
export const safeName = (s: string) => s.replace(/[^\w.@-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "files";
