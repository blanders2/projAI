import { z } from "zod";

/**
 * Artifacts: files of a known kind found in a project's locations (a schematic, a board), with ways to preview and
 * open them. What counts as one is decided by rules: built-in ones for common EDA tools, plus your own.
 */

/** A command to run on the computer that holds the file. Placeholders: {file} {dir} {stem} {target} {out}. */
export const ArtifactCommand = z.object({
  command: z.array(z.string()).min(1),
  /** The file the command works on, if not the artifact's own file, e.g. "{dir}/{stem}.kicad_sch". */
  target: z.string().nullable(),
});
export type ArtifactCommand = z.infer<typeof ArtifactCommand>;

export const ArtifactIcon = z.enum(["schematic", "pcb", "simulation", "document", "file"]);
export type ArtifactIcon = z.infer<typeof ArtifactIcon>;

export const ArtifactRule = z.object({
  id: z.string().min(1),
  /** e.g. "KiCad project" */
  name: z.string().min(1),
  icon: ArtifactIcon,
  /** Globs (relative to the location, "/" separators, case-insensitive) for the file that is the artifact. */
  patterns: z.array(z.string().min(1)).min(1),
  /** Files in the same folder that belong to it (KiCad: its sheets and board), so they aren't listed on their own. */
  members: z.array(z.string()),
  /** Text the first 512 bytes must contain (to tell e.g. an Eagle .sch from other .sch files). */
  magic: z.string().nullable(),
  /** Renders images (SVG/PNG) for the preview, into {out}. */
  preview: ArtifactCommand.nullable(),
  /** Writes a text file into {out} that agents get when the artifact is @-mentioned (e.g. a netlist). */
  agentText: ArtifactCommand.nullable(),
  /** Command to open it on this computer; null = the system's default app. */
  openWith: z.array(z.string()).nullable(),
  builtin: z.boolean(),
  enabled: z.boolean(),
});
export type ArtifactRule = z.infer<typeof ArtifactRule>;

export const Artifact = z.object({
  /** `<ruleId>:<path>` */
  id: z.string(),
  ruleId: z.string(),
  /** Relative to the location, with "/". */
  path: z.string(),
  name: z.string(),
  members: z.array(z.string()),
  size: z.number(),
  mtimeMs: z.number(),
});
export type Artifact = z.infer<typeof Artifact>;

export const LocationArtifacts = z.object({
  repoId: z.string(),
  artifacts: z.array(Artifact),
  scannedAt: z.string(),
  error: z.string().nullable(),
  truncated: z.boolean(),
});
export type LocationArtifacts = z.infer<typeof LocationArtifacts>;

/** A local working copy of an artifact from another computer (opened from projAI). */
export const ArtifactCopy = z.object({
  repoId: z.string(),
  artifactId: z.string(),
  localDir: z.string(),
  copiedAt: z.string(),
});
export type ArtifactCopy = z.infer<typeof ArtifactCopy>;

const kicadTarget = "{dir}/{stem}.kicad_sch";
const kicadSvg = (target: string | null): ArtifactCommand => ({ command: ["kicad-cli", "sch", "export", "svg", "--output", "{out}", "{target}"], target });
const kicadNetlist = (target: string | null): ArtifactCommand => ({
  command: ["kicad-cli", "sch", "export", "netlist", "--format", "kicadxml", "--output", "{out}/netlist.xml", "{target}"],
  target,
});
const rule = (r: Omit<ArtifactRule, "builtin" | "enabled" | "members" | "magic" | "preview" | "agentText" | "openWith"> & Partial<ArtifactRule>): ArtifactRule => ({
  members: [],
  magic: null,
  preview: null,
  agentText: null,
  openWith: null,
  builtin: true,
  enabled: true,
  ...r,
});

/** Built in: common schematic and PCB tools. Earlier rules claim files first (a KiCad project claims its sheets). */
export const BUILTIN_ARTIFACT_RULES: ArtifactRule[] = [
  rule({
    id: "kicad-project",
    name: "KiCad project",
    icon: "schematic",
    patterns: ["**/*.kicad_pro"],
    members: ["*.kicad_sch", "*.kicad_pcb", "*.kicad_prl", "*.kicad_sym", "sym-lib-table", "fp-lib-table"],
    preview: kicadSvg(kicadTarget),
    agentText: kicadNetlist(kicadTarget),
  }),
  rule({ id: "kicad-schematic", name: "KiCad schematic", icon: "schematic", patterns: ["**/*.kicad_sch"], preview: kicadSvg(null), agentText: kicadNetlist(null) }),
  rule({
    id: "kicad-pcb",
    name: "KiCad board",
    icon: "pcb",
    patterns: ["**/*.kicad_pcb"],
    preview: { command: ["kicad-cli", "pcb", "export", "svg", "--layers", "F.Cu,B.Cu,F.SilkS,Edge.Cuts", "--output", "{out}/board.svg", "{file}"], target: null },
  }),
  rule({ id: "altium-project", name: "Altium project", icon: "schematic", patterns: ["**/*.prjpcb"], members: ["*.schdoc", "*.pcbdoc", "*.outjob"] }),
  rule({ id: "altium-schematic", name: "Altium schematic", icon: "schematic", patterns: ["**/*.schdoc"] }),
  rule({ id: "altium-pcb", name: "Altium board", icon: "pcb", patterns: ["**/*.pcbdoc"] }),
  rule({ id: "eagle-schematic", name: "Eagle schematic", icon: "schematic", patterns: ["**/*.sch"], magic: "<eagle" }),
  rule({ id: "eagle-board", name: "Eagle board", icon: "pcb", patterns: ["**/*.brd"], magic: "<eagle" }),
  rule({ id: "ltspice", name: "LTspice schematic", icon: "simulation", patterns: ["**/*.asc"], magic: "Version 4" }),
  rule({ id: "orcad", name: "OrCAD design", icon: "schematic", patterns: ["**/*.opj", "**/*.dsn"] }),
];

/** Built-ins (with your on/off choices) followed by your own rules. */
export function effectiveRules(custom: readonly ArtifactRule[], disabled: readonly string[]): ArtifactRule[] {
  return [...BUILTIN_ARTIFACT_RULES.map((r) => ({ ...r, enabled: !disabled.includes(r.id) })), ...custom.map((r) => ({ ...r, builtin: false }))];
}

/** A glob as a regular expression: `**` any folders, `*` within a name, `?` one character, `{a,b}` either. Case-insensitive. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        // "**/" matches zero or more folders; a trailing "**" anything.
        if (glob[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end < 0) re += "\\{";
      else {
        re += `(?:${glob
          .slice(i + 1, end)
          .split(",")
          .map((x) => x.replace(/[.+^$()|[\]\\]/g, "\\$&"))
          .join("|")})`;
        i = end;
      }
    } else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const stemOf = (p: string) => base(p).replace(/\.[^.]+$/, "");

export interface FileInfo {
  path: string;
  size: number;
  mtimeMs: number;
}

/** Files any enabled rule could care about (to stat or read only those). */
export function candidatePaths(paths: readonly string[], rules: readonly ArtifactRule[]): string[] {
  const res = rules.filter((r) => r.enabled).flatMap((r) => [...r.patterns.map(globToRegExp), ...r.members.map((m) => globToRegExp(`**/${m}`))]);
  return paths.filter((p) => !p.endsWith("/") && res.some((re) => re.test(p)));
}

/**
 * Finds artifacts among a location's files. Rules go in order; a file claimed by an earlier artifact (as itself or
 * as a member, e.g. a KiCad project's sheets) isn't listed again. `magicOk` says whether a file passed its rule's
 * content check (rules without one always pass).
 */
export function detectArtifacts(
  files: readonly FileInfo[],
  rules: readonly ArtifactRule[],
  magicOk: (ruleId: string, path: string) => boolean = () => true,
  limit = 500,
): Artifact[] {
  const claimed = new Set<string>();
  const out: Artifact[] = [];
  for (const r of rules) {
    if (!r.enabled) continue;
    const patterns = r.patterns.map(globToRegExp);
    const members = r.members.map(globToRegExp);
    for (const f of files) {
      if (out.length >= limit) return out;
      if (claimed.has(f.path) || !patterns.some((re) => re.test(f.path))) continue;
      if (r.magic && !magicOk(r.id, f.path)) continue;
      const dir = dirOf(f.path);
      const mine = files.filter((m) => m.path !== f.path && dirOf(m.path) === dir && members.some((re) => re.test(base(m.path))) && !claimed.has(m.path));
      claimed.add(f.path);
      for (const m of mine) claimed.add(m.path);
      out.push({
        id: `${r.id}:${f.path}`,
        ruleId: r.id,
        path: f.path,
        name: stemOf(f.path),
        members: mine.map((m) => m.path),
        size: [f, ...mine].reduce((a, x) => a + x.size, 0),
        mtimeMs: Math.max(f.mtimeMs, ...mine.map((m) => m.mtimeMs)),
      });
    }
  }
  return out;
}

/**
 * A command with its placeholders filled: {file} (absolute path of the artifact's file), {dir}, {stem}, {target}
 * (the command's own target, itself filled), {out} (a fresh output folder). Paths keep the computer's separators.
 */
export function fillCommand(cmd: ArtifactCommand, file: string, out: string): { argv: string[]; target: string } {
  const sep = file.includes("\\") && !file.includes("/") ? "\\" : "/";
  const cut = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"));
  const dir = cut >= 0 ? file.slice(0, cut) : ".";
  const stem = file.slice(cut + 1).replace(/\.[^.]+$/, "");
  const vars = (s: string, target: string) =>
    s.replace(/\{(file|dir|stem|target|out)\}/g, (_, k: string) => ({ file, dir, stem, target, out })[k as "file"]!).replace(/\//g, sep === "\\" ? "\\" : "/");
  const target = cmd.target ? vars(cmd.target, file) : file;
  return { argv: cmd.command.map((a, i) => (i === 0 ? a : vars(a, target))), target };
}
