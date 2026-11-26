import fs from "node:fs/promises";
import path from "node:path";
import { listFiles } from "./attachments.ts";
import { inside } from "./locationFiles.ts";

/**
 * Files as they are now, for comparing on the hub's computer (roadmap 15). What changed and files at a revision come
 * from the version-control layer (`vcs/`).
 */

/** Files as they are now (null data: missing), within `root`; null `files`: everything its version control lists (or all, in a folder). */
export async function readFiles(root: string, rels: string[] | null, maxBytes: number) {
  const list = rels ?? (await listFiles(root)).filter((p) => !p.endsWith("/"));
  const files: { rel: string; data: string | null }[] = [];
  let total = 0;
  for (const rel of list) {
    const abs = inside(root, rel);
    const st = await fs.stat(abs).catch(() => null);
    if (!st?.isFile()) {
      files.push({ rel, data: null });
      continue;
    }
    total += st.size;
    if (total > maxBytes) throw new Error(`More than ${Math.round(maxBytes / 1048576)} MB to copy from ${root}; compare a single file instead`);
    files.push({ rel: rel.split(path.sep).join("/"), data: (await fs.readFile(abs)).toString("base64") });
  }
  return { files };
}
