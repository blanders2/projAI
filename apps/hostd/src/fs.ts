import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DirEntry, DirListing } from "@projai/contracts";

const MAX_ENTRIES = 2000;
const isWindows = process.platform === "win32";

/** Sentinel for "list the drives" on Windows. */
const DRIVES = "";

async function isGitRepo(dir: string): Promise<boolean> {
  // `.git` is a directory in normal clones and a file in worktrees/submodules.
  try {
    await fs.stat(path.join(dir, ".git"));
    return true;
  } catch {
    return false;
  }
}

function resolveInput(input: string | null): string {
  const home = os.homedir();
  if (input === null || input.trim() === "" || input.trim() === "~") return home;
  let p = input.trim();
  if (p.startsWith("~/") || p.startsWith("~\\")) p = path.join(home, p.slice(2));
  if (isWindows && /^[a-zA-Z]:$/.test(p)) p += "\\";
  return path.resolve(p);
}

function listDrives(): DirListing {
  const entries: DirEntry[] = [];
  for (let c = 65; c <= 90; c++) {
    const root = `${String.fromCharCode(c)}:\\`;
    if (existsSync(root)) entries.push({ name: root, path: root, isGitRepo: false, hidden: false });
  }
  return { path: DRIVES, parent: null, isGitRepo: false, home: os.homedir(), separator: "\\", entries, truncated: false };
}

export async function listDir(input: string | null): Promise<DirListing> {
  if (isWindows && input === DRIVES) return listDrives();
  const dir = resolveInput(input);

  let dirents;
  try {
    dirents = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new Error(`No such folder: ${dir}`);
    if (code === "ENOTDIR") throw new Error(`Not a folder: ${dir}`);
    if (code === "EACCES" || code === "EPERM") throw new Error(`Permission denied: ${dir}`);
    throw err;
  }

  // Follow symlinks so linked folders (common for ~/src setups) show up.
  const folders: { name: string; full: string }[] = [];
  for (const d of dirents) {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) folders.push({ name: d.name, full });
    else if (d.isSymbolicLink()) {
      try {
        if ((await fs.stat(full)).isDirectory()) folders.push({ name: d.name, full });
      } catch {
        /* dangling link */
      }
    }
  }
  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
  const truncated = folders.length > MAX_ENTRIES;
  const shown = folders.slice(0, MAX_ENTRIES);

  const entries: DirEntry[] = await Promise.all(
    shown.map(async (f) => ({
      name: f.name,
      path: f.full,
      isGitRepo: f.name === ".git" ? false : await isGitRepo(f.full),
      hidden: f.name.startsWith("."),
    })),
  );

  const up = path.dirname(dir);
  const parent = up !== dir ? up : isWindows ? DRIVES : null;

  return {
    path: dir,
    parent,
    isGitRepo: await isGitRepo(dir),
    home: os.homedir(),
    separator: isWindows ? "\\" : "/",
    entries,
    truncated,
  };
}
