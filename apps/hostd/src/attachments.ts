import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fuzzyFiles, type ArtifactCommand } from "@projai/contracts";
import { exportForAgent } from "./artifacts.ts";

/**
 * @-mentions on the repo's machine: listing files to pick from, and reading the
 * mentioned ones when a message is sent.
 */

const LIST_TTL_MS = 15_000;
const MAX_LISTED = 50_000;
const MAX_TEXT_BYTES = 256 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_DIR_ENTRIES = 200;
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "out", "target", ".next", ".venv", "__pycache__"]);
const IMAGE_EXT: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

const cache = new Map<string, { at: number; files: Promise<string[]> }>();

/** Files (and the folders they're in, ending in "/") under `root`, relative with "/". Cached briefly. */
export function listFiles(root: string): Promise<string[]> {
  const hit = cache.get(root);
  if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.files;
  const files = gitFiles(root)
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

function gitFiles(root: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 20_000 },
      (err, stdout) => (err ? reject(err) : resolve(stdout.split("\0").filter(Boolean).slice(0, MAX_LISTED))),
    );
  });
}

/** Not a git repo: walk the folder, skipping hidden and build folders. */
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

export type MentionContent =
  | { path: string; abs: string; kind: "text"; text: string }
  | { path: string; abs: string; kind: "image"; mimeType: string; data: string }
  | { path: string; abs: string; kind: "dir"; entries: string[] }
  | { path: string; abs: string; kind: "skipped"; reason: string };

/**
 * Reads what each mentioned path points at, relative to `cwd` (absolute paths work too). Paths that don't exist
 * are left out: "@something" in a message isn't always a file.
 */
export async function readMentions(
  cwd: string,
  paths: readonly string[],
  exports: { patterns: string[]; command: ArtifactCommand }[] = [],
): Promise<MentionContent[]> {
  const out: MentionContent[] = [];
  for (const p of paths) {
    const abs = path.resolve(cwd, p);
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat) continue;
    if (stat.isDirectory()) {
      const entries = await fs.readdir(abs, { withFileTypes: true }).catch(() => []);
      const names = entries
        .filter((e) => !SKIP_DIRS.has(e.name))
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
        .sort();
      out.push({ path: p, abs, kind: "dir", entries: names.length > MAX_DIR_ENTRIES ? [...names.slice(0, MAX_DIR_ENTRIES), `… ${names.length - MAX_DIR_ENTRIES} more`] : names });
      continue;
    }
    if (!stat.isFile()) continue;
    // Artifacts agents can't read well (a schematic) go as what their tool exports (a netlist), when it can.
    const exported = exports.length ? await exportForAgent(cwd, p, exports) : null;
    if (exported !== null) {
      out.push({ path: p, abs, kind: "text", text: exported });
      continue;
    }
    const mimeType = IMAGE_EXT[path.extname(abs).toLowerCase()];
    if (mimeType) {
      if (stat.size > MAX_IMAGE_BYTES) out.push({ path: p, abs, kind: "skipped", reason: "image larger than 5 MB" });
      else out.push({ path: p, abs, kind: "image", mimeType, data: (await fs.readFile(abs)).toString("base64") });
      continue;
    }
    if (stat.size > MAX_TEXT_BYTES) {
      out.push({ path: p, abs, kind: "skipped", reason: `${Math.round(stat.size / 1024)} KB is too large to include; read it with your tools if needed` });
      continue;
    }
    const buf = await fs.readFile(abs);
    if (buf.subarray(0, 8192).includes(0)) out.push({ path: p, abs, kind: "skipped", reason: "binary file" });
    else out.push({ path: p, abs, kind: "text", text: buf.toString("utf8") });
  }
  return out;
}

/** A mention as plain text, for agents that take text only (and for Claude, which gets files this way). */
export function mentionAsText(m: MentionContent): string {
  switch (m.kind) {
    case "text":
      return `<file path="${m.path}">\n${m.text}${m.text.endsWith("\n") ? "" : "\n"}</file>`;
    case "dir":
      return `<directory path="${m.path}">\n${m.entries.join("\n")}\n</directory>`;
    case "skipped":
      return `(@${m.path} was mentioned but not attached: ${m.reason}.)`;
    case "image":
      return `(@${m.path} is attached as an image.)`;
  }
}
