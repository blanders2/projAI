import { z } from "zod";
import { LocationKind } from "./model.ts";

/**
 * Sessions across several locations (roadmap 14). A session runs its agent in its main location and can add other
 * locations of the same project. Those on the agent's computer become extra working directories; those on other
 * computers are reached through projAI's location tools (hostd -> hub -> hostd on that computer).
 */

/** A location as the agent's computer needs to know it. */
export const SessionLocation = z.object({
  repoId: z.string(),
  /** Short unique name within the session, used in tool calls and in @-mentions (`@backend:src/api.ts`). */
  label: z.string(),
  computer: z.string(),
  path: z.string(),
  kind: LocationKind,
  /** On the agent's computer (an extra working directory) or another one (location tools). */
  remote: z.boolean(),
});
export type SessionLocation = z.infer<typeof SessionLocation>;

/** What hostd gets when the agent starts: everything about the session's other locations. */
export const AgentLocations = z.object({
  /** Same computer: extra working directories. */
  directories: z.array(z.string()),
  /** Other computers: the location tools work on these. */
  remote: z.array(SessionLocation),
  /** Told to the agent (appended to its system prompt, or ahead of the first message). */
  context: z.string(),
});
export type AgentLocations = z.infer<typeof AgentLocations>;

export const LocationToolName = z.enum(["list_files", "read_file", "search_files", "write_file", "edit_file", "run_command"]);
export type LocationToolName = z.infer<typeof LocationToolName>;
/** These change nothing, so they run without asking. */
export const READ_ONLY_LOCATION_TOOLS: readonly LocationToolName[] = ["list_files", "read_file", "search_files"];
export const LOCATION_SERVER = "projai_locations";

/** A file mention read on another computer, sent to the agent along with the ones read locally. */
export const ReadMention = z.discriminatedUnion("kind", [
  z.object({ path: z.string(), abs: z.string(), kind: z.literal("text"), text: z.string() }),
  z.object({ path: z.string(), abs: z.string(), kind: z.literal("image"), mimeType: z.string(), data: z.string() }),
  z.object({ path: z.string(), abs: z.string(), kind: z.literal("dir"), entries: z.array(z.string()) }),
  z.object({ path: z.string(), abs: z.string(), kind: z.literal("skipped"), reason: z.string() }),
]);
export type ReadMention = z.infer<typeof ReadMention>;

interface LocationInput {
  repoId: string;
  name: string;
  computer: string;
}

const slug = (s: string) =>
  s
    .trim()
    .replace(/[\s:@"]+/g, "-")
    .replace(/^-+|-+$/g, "") || "location";

/**
 * Labels for a session's locations (main first): the location's name, with the computer added where two share a
 * name, and a number if that's still not enough. Labels never contain spaces, ":" or "@" (they go in mentions).
 */
export function locationLabels(locations: readonly LocationInput[]): Map<string, string> {
  const count = (xs: string[], x: string) => xs.filter((y) => y.toLowerCase() === x.toLowerCase()).length;
  const names = locations.map((l) => slug(l.name));
  const withComputer = locations.map((l, i) => (count(names, names[i]!) > 1 ? `${names[i]}-${slug(l.computer)}` : names[i]!));
  const out = new Map<string, string>();
  const used: string[] = [];
  locations.forEach((l, i) => {
    let label = withComputer[i]!;
    for (let n = 2; count(used, label) > 0; n++) label = `${withComputer[i]}-${n}`;
    used.push(label);
    out.set(l.repoId, label);
  });
  return out;
}

/**
 * What the agent is told about its locations. Empty when the session has only its main one.
 */
export function locationContext(main: { label: string; computer: string; path: string }, others: readonly SessionLocation[]): string {
  if (!others.length) return "";
  const local = others.filter((l) => !l.remote);
  const remote = others.filter((l) => l.remote);
  const lines = [
    "This session works in several locations of one project (set up in projAI).",
    `- ${main.label}: ${main.path} on ${main.computer}, your working directory.`,
    ...local.map((l) => `- ${l.label}: ${l.path}, an additional working directory on the same computer: use your usual tools with this path.`),
    ...remote.map((l) => `- ${l.label}: ${l.path} on ${l.computer}, another computer.`),
  ];
  if (remote.length) {
    lines.push(
      "",
      `Locations on other computers are not on this file system. Reach them only with the ${LOCATION_SERVER} tools ` +
        "(list_files, read_file, search_files, write_file, edit_file, run_command), naming the location and a path " +
        "relative to it. Writes, edits and commands there ask the user first, like your own.",
    );
  }
  lines.push("", 'In messages, "@label:path" refers to a file in another location, e.g. @' + `${others[0]!.label}:README.md.`);
  return lines.join("\n");
}

/**
 * A mention that names another location (`backend:src/api.ts`): that location's label and the path inside it.
 * Anything else (a plain path, `C:\x` on Windows) is null.
 */
export function splitLocationMention(mention: string, labels: readonly string[]): { label: string; path: string } | null {
  const i = mention.indexOf(":");
  if (i < 2) return null;
  const label = mention.slice(0, i);
  const hit = labels.find((l) => l.toLowerCase() === label.toLowerCase());
  if (!hit) return null;
  return { label: hit, path: mention.slice(i + 1).replace(/^[/\\]+/, "") || "." };
}

/** Joins a location's root and a relative path with that computer's separator. */
export function joinLocationPath(root: string, rel: string): string {
  const win = /^[a-zA-Z]:[\\/]/.test(root) || root.startsWith("\\\\");
  const sep = win ? "\\" : "/";
  const clean = rel === "." ? "" : rel.replace(/[\\/]+/g, sep);
  if (!clean) return root;
  return root.endsWith(sep) ? root + clean : `${root}${sep}${clean}`;
}
