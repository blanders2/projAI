import { z } from "zod";

/**
 * Sessions used to work in several locations of a project, reaching other computers' ones through projAI's
 * location tools. That was removed: a session works in its own location, and other folders are added in the agent's
 * own app. What's left lets older Claude conversations that used those tools still be read (claudeMap.ts).
 */

export const LocationToolName = z.enum(["list_files", "read_file", "search_files", "write_file", "edit_file", "run_command"]);
export type LocationToolName = z.infer<typeof LocationToolName>;
/** The MCP server the location tools had when sessions ran inside projAI. */
export const LOCATION_SERVER = "projai_locations";

/** Joins a location's root and a relative path with that computer's separator. */
export function joinLocationPath(root: string, rel: string): string {
  const win = /^[a-zA-Z]:[\\/]/.test(root) || root.startsWith("\\\\");
  const sep = win ? "\\" : "/";
  const clean = rel === "." ? "" : rel.replace(/[\\/]+/g, sep);
  if (!clean) return root;
  return root.endsWith(sep) ? root + clean : `${root}${sep}${clean}`;
}
