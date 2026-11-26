import path from "node:path";
import fs from "node:fs/promises";
import type { VcsKind } from "@projai/contracts";
import { gitVcs } from "./git.ts";
import { svnVcs } from "./svn.ts";
import type { Vcs } from "./types.ts";

/** The version-control systems hostd knows, in the order they're tried (roadmap 16). */
export const VCSES: readonly Vcs[] = [gitVcs, svnVcs];

export function vcsFor(kind: VcsKind): Vcs {
  const v = VCSES.find((x) => x.kind === kind);
  if (!v) throw new Error(`This computer's projAI doesn't know ${kind} checkouts`);
  return v;
}

/** Which system `dir` (or a folder above it) is a checkout of, if any. */
export async function detectVcs(dir: string): Promise<VcsKind | null> {
  for (const v of VCSES) if (await v.detect(dir)) return v.kind;
  return null;
}

/** Which system's root marker `dir` holds itself (cheap enough for every folder in a listing). */
export async function markedVcs(dir: string): Promise<VcsKind | null> {
  for (const v of VCSES) {
    if (await fs.stat(path.join(dir, v.marker)).then(() => true, () => false)) return v.kind;
  }
  return null;
}

/** The files a checkout lists (tracked plus untracked, not ignored); throws if `root` isn't in a checkout. */
export async function vcsFiles(root: string): Promise<string[]> {
  for (const v of VCSES) {
    const files = await v.files(root).catch(() => null);
    if (files) return files;
  }
  throw new Error(`${root} isn't a checkout`);
}

export type { Vcs };
