import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import type { ChangedFile } from "@projai/contracts";
import { listFiles } from "./attachments.ts";
import { GIT_ENV } from "./git.ts";
import { inside } from "./locationFiles.ts";

/**
 * What the hub needs to compare things on this computer (roadmap 15): what changed in a checkout since a commit,
 * files as they were at a commit, and files as they are now. The diff tool itself runs on the hub's computer.
 */

function git(cwd: string, args: string[], encoding: "utf8" | "buffer" = "utf8"): Promise<string | Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-C", cwd, ...args],
      { env: GIT_ENV, timeout: 60_000, maxBuffer: 256 * 1024 * 1024, windowsHide: true, encoding: encoding === "buffer" ? "buffer" : "utf8" },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        reject(new Error(String(stderr || err.message).trim().split(/\r?\n/).slice(-2).join(" ") || `git ${args[0]} failed`));
      },
    );
  });
}

/** Files changed since `base` (or HEAD) in the working tree, plus untracked ones; `base` resolved to a commit. */
export async function gitChanges(root: string, baseInput: string | null): Promise<{ base: string | null; files: ChangedFile[] }> {
  const base = await git(root, ["rev-parse", "--verify", "--quiet", `${baseInput ?? "HEAD"}^{commit}`])
    .then((s) => String(s).trim() || null)
    .catch(() => null);
  const files: ChangedFile[] = [];
  if (base) {
    // -z: NUL-separated "status\0path" (renames: "Rxx\0old\0new").
    const out = String(await git(root, ["diff", "--name-status", "-z", "--find-renames", base]));
    const parts = out.split("\0").filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const status = parts[i]!;
      if (status.startsWith("R") || status.startsWith("C")) {
        files.push({ path: parts[i + 2]!, status: status[0]! });
        i += 2;
      } else {
        files.push({ path: parts[i + 1]!, status: status[0]! });
        i += 1;
      }
    }
  }
  const untracked = String(await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]));
  for (const p of untracked.split("\0").filter(Boolean)) if (!files.some((f) => f.path === p)) files.push({ path: p, status: "?" });
  return { base, files: files.sort((a, b) => a.path.localeCompare(b.path)) };
}

/** Files at a revision, base64 (null: the file isn't in that revision). */
export async function gitShow(root: string, rev: string, rels: string[]) {
  if (!/^[\w./~^-]+$/.test(rev) || rev.startsWith("-")) throw new Error(`Not a revision: ${rev}`);
  const files: { rel: string; data: string | null }[] = [];
  for (const rel of rels) {
    const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
    const data = await git(root, ["show", `${rev}:${clean}`], "buffer").catch(() => null);
    files.push({ rel: clean, data: data ? (data as Buffer).toString("base64") : null });
  }
  return { files };
}

/** Files as they are now (null data: missing), within `root`; null `files`: everything git lists (or all, in a folder). */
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
