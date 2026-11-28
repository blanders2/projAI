import os from "node:os";
import path from "node:path";

/** "~" and "~/x" are this computer's home. */
export function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** `rel` inside `root`, or an error: nothing outside that folder is touched. */
export function inside(root: string, rel: string | null): string {
  const base = path.resolve(root);
  const target = path.resolve(base, rel ?? ".");
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error(`${rel} is outside this location`);
  return target;
}
