import fs from "node:fs/promises";
import path from "node:path";
import { fuzzyFiles } from "@projai/contracts";
import { vcsFiles } from "./vcs/index.ts";

/** Files in a location on this computer: listed for searching (the location tools, file pickers). */

const LIST_TTL_MS = 15_000;
const MAX_LISTED = 50_000;
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "out", "target", ".next", ".venv", "__pycache__"]);

const cache = new Map<string, { at: number; files: Promise<string[]> }>();

/** Files (and the folders they're in, ending in "/") under `root`, relative with "/". Cached briefly. */
export function listFiles(root: string): Promise<string[]> {
  const hit = cache.get(root);
  if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.files;
  const files = vcsFiles(root)
    .then((f) => f.slice(0, MAX_LISTED))
    .catch(() => walk(root))
    .then(withFolders);
  cache.set(root, { at: Date.now(), files });
  files.catch(() => cache.delete(root));
  return files;
}

/** Drop the cached listing (after a location tool wrote files there). */
export function forgetFiles(root: string) {
  cache.delete(root);
}

export async function searchFiles(root: string, query: string, limit: number): Promise<string[]> {
  return fuzzyFiles(query, await listFiles(root), limit);
}

/** Not a checkout: walk the folder, skipping hidden and build folders. */
async function walk(root: string): Promise<string[]> {
  const out: string[] = [];
  const queue = [""];
  while (queue.length && out.length < MAX_LISTED) {
    const rel = queue.shift()!;
    const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) queue.push(p);
      } else if (e.isFile()) out.push(p);
    }
  }
  return out;
}

function withFolders(files: string[]): string[] {
  const folders = new Set<string>();
  for (const f of files) {
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++) folders.add(`${parts.slice(0, i).join("/")}/`);
  }
  return [...files, ...folders];
}
