import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { compareLabel, DIFF_TOOLS, diffCommand, diffPresetOf, isVersioned, joinLocationPath, safeName, shortRevision, VCS_INFO, type Repo, type VcsKind } from "@projai/contracts";
import { launch } from "./actions.ts";
import type { ArtifactService } from "./artifactService.ts";
import type { HostManager } from "./hostManager.ts";
import type { Store } from "./store.ts";

/**
 * Compare, don't edit (roadmap 15): opens two files or folders in your diff tool on this computer. Local files are
 * compared in place; files on other computers are copied into `<dataDir>/compare/<run>/` first (folders named after
 * their computer and location), and changes made to those copies are not sent back.
 */

const MAX_COPY = 200 * 1024 * 1024;
const KEEP_MS = 24 * 3600_000;

/** Is `cmd` an executable on this computer's PATH (Windows: with its extensions)? */
function onPath(cmd: string): boolean {
  if (path.isAbsolute(cmd)) return fs.existsSync(cmd);
  const exts = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  return (process.env.PATH ?? "").split(path.delimiter).some((d) => d && exts.some((e) => fs.existsSync(path.join(d, cmd + e))));
}

export class CompareService {
  private root: string;

  constructor(
    private store: Store,
    private hosts: HostManager,
    dataDir: string,
    private log: (m: string) => void,
    private artifacts: ArtifactService,
  ) {
    this.root = path.join(dataDir, "compare");
  }

  /** Known diff tools found on this computer. */
  tools(): string[] {
    return DIFF_TOOLS.filter((t) => onPath(t.command[0]!)).map((t) => t.id);
  }

  private tool(): { command: string[]; folders: boolean } {
    const saved = this.store.getHubSettings().diffTool;
    if (saved) return { command: saved, folders: diffPresetOf(saved)?.folders ?? true };
    const found = DIFF_TOOLS.find((t) => onPath(t.command[0]!));
    if (!found) throw new Error("No diff tool found on this computer. Choose one in Settings → General (Beyond Compare, Meld, WinMerge, KDiff3, VS Code or your own).");
    return found;
  }

  private async open(left: string, right: string, leftLabel: string, rightLabel: string, folders: boolean) {
    const tool = this.tool();
    if (folders && !tool.folders) throw new Error("Your diff tool compares files only. Compare one file, or choose a tool that compares folders in Settings → General.");
    const argv = diffCommand(tool.command, { left, right, leftLabel, rightLabel });
    const command = await launch(argv[0]!, argv.slice(1));
    this.log(`[compare] ${command}`);
    return { command };
  }

  /** A fresh folder for this run's copies; runs older than a day are removed. */
  private freshDir(): string {
    fs.mkdirSync(this.root, { recursive: true });
    for (const d of fs.readdirSync(this.root)) {
      const p = path.join(this.root, d);
      if (Date.now() - fs.statSync(p).mtimeMs > KEEP_MS) fs.rmSync(p, { recursive: true, force: true });
    }
    const dir = path.join(this.root, `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`);
    fs.mkdirSync(dir);
    return dir;
  }

  /** Writes files (base64) under `dir`; a missing one (null) becomes an empty file only when `placeholder`. */
  private write(dir: string, files: { rel: string; data: string | null }[], placeholder = false) {
    fs.mkdirSync(dir, { recursive: true });
    for (const f of files) {
      if (f.data === null && !placeholder) continue;
      const target = path.resolve(dir, ...f.rel.split("/"));
      if (!target.startsWith(path.resolve(dir) + path.sep)) throw new Error(`Refusing to write outside the compare folder: ${f.rel}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.data === null ? "" : Buffer.from(f.data, "base64"));
    }
  }

  private repoAndHost(repoId: string) {
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new Error("That location is no longer in the project");
    const host = this.store.getHost(repo.hostId);
    return { repo, host, local: host?.kind === "local", computer: host?.kind === "local" ? null : (host?.name ?? repo.hostId) };
  }

  // ---- a session's changes -------------------------------------------------------------

  private sessionRepo(sessionId: string): Repo & { kind: VcsKind } {
    const session = this.store.getSession(sessionId);
    if (!session) throw new Error("No such session");
    const repo = this.store.getRepo(session.repoId);
    if (!repo) throw new Error("This session's location was removed");
    if (!isVersioned(repo)) throw new Error("This session runs in a folder, which has no version history to compare against");
    return repo;
  }

  async changes(sessionId: string) {
    const session = this.store.getSession(sessionId);
    try {
      const repo = this.sessionRepo(sessionId);
      const r = await (await this.hosts.peer(repo.hostId)).call("vcs.changes", { vcs: repo.kind, path: repo.path, base: session?.baseRevision ?? null }, { timeoutMs: 60_000 });
      const rev = r.base ? shortRevision(r.base) : "none yet";
      return { base: r.base, baseLabel: session?.baseRevision ? `since the session started (${rev})` : `since the last ${VCS_INFO[repo.kind].revision} (${rev})`, files: r.files, error: null };
    } catch (err) {
      return { base: null, baseLabel: "", files: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** One changed file (its version at the start against now), or all of them as two folders. */
  async session(sessionId: string, file: string | null) {
    const repo = this.sessionRepo(sessionId);
    const where = this.repoAndHost(repo.id);
    const ch = await this.changes(sessionId);
    if (ch.error) throw new Error(ch.error);
    const list = file ? [file] : ch.files.map((f) => f.path);
    if (!list.length) throw new Error(`Nothing has changed ${ch.baseLabel}`);
    const peer = await this.hosts.peer(repo.hostId);
    // No revision yet (a new repository): every file is new.
    const before = ch.base
      ? await peer.call("vcs.show", { vcs: repo.kind, path: repo.path, rev: ch.base, files: list }, { timeoutMs: 120_000 })
      : { files: list.map((rel) => ({ rel, data: null })) };
    const short = ch.base ? shortRevision(ch.base) : "start";
    const run = this.freshDir();
    const leftLabel = compareLabel(repo.name, where.computer, file, `at ${short}`);
    const rightLabel = compareLabel(repo.name, where.computer, file, "now");
    const leftDir = path.join(run, safeName(`${repo.name}@${short}`));
    // One file: a missing side (added or deleted) is an empty file, so the diff tool can open it.
    this.write(leftDir, before.files, !!file);
    if (file && where.local) {
      // This computer: the real file on the right.
      const right = joinLocationPath(repo.path, file);
      if (!fs.existsSync(right)) this.write(path.join(run, "deleted"), [{ rel: file, data: null }], true);
      return this.open(path.join(leftDir, ...file.split("/")), fs.existsSync(right) ? right : path.join(run, "deleted", ...file.split("/")), leftLabel, rightLabel, false);
    }
    const now = await peer.call("fs.readFiles", { root: repo.path, files: list, maxBytes: MAX_COPY }, { timeoutMs: 300_000 });
    const rightDir = path.join(run, safeName(`${repo.name}-now${where.computer ? `-${where.computer}` : ""}`));
    this.write(rightDir, now.files, !!file);
    return file
      ? this.open(path.join(leftDir, ...file.split("/")), path.join(rightDir, ...file.split("/")), leftLabel, rightLabel, false)
      : this.open(leftDir, rightDir, leftLabel, rightLabel, true);
  }

  // ---- two instances of a repository ----------------------------------------------------------

  /** One side: in place on this computer, else copied here (one file, or the files git lists). */
  private async side(repoId: string, file: string | null, run: string) {
    const w = this.repoAndHost(repoId);
    const label = compareLabel(w.repo.name, w.computer, file);
    if (w.local) return { path: file ? joinLocationPath(w.repo.path, file) : w.repo.path, label };
    const r = await (await this.hosts.peer(w.repo.hostId)).call("fs.readFiles", { root: w.repo.path, files: file ? [file] : null, maxBytes: MAX_COPY }, { timeoutMs: 600_000 });
    const dir = path.join(run, safeName(`${w.repo.name}-${w.computer}`));
    this.write(dir, r.files, !!file);
    return { path: file ? path.join(dir, ...file.split("/")) : dir, label };
  }

  async instances(leftId: string, rightId: string, file: string | null) {
    if (leftId === rightId) throw new Error("Pick two different instances");
    const run = this.freshDir();
    const [l, r] = [await this.side(leftId, file, run), await this.side(rightId, file, run)];
    return this.open(l.path, r.path, l.label, r.label, !file);
  }

  // ---- an artifact's working copy against its original ----------------------------------------------

  async artifactCopy(repoId: string, artifactId: string) {
    const copy = this.artifacts.copies().find((c) => c.repoId === repoId && c.artifactId === artifactId);
    if (!copy) throw new Error("There's no local copy of that file; open it first");
    const artifact = this.artifacts.list().find((a) => a.repoId === repoId)?.artifacts.find((a) => a.id === artifactId);
    if (!artifact) throw new Error("That file isn't found on its computer any more");
    const w = this.repoAndHost(repoId);
    const dirRel = artifact.path.includes("/") ? artifact.path.slice(0, artifact.path.lastIndexOf("/")) : ".";
    const root = joinLocationPath(w.repo.path, dirRel);
    const r = await (await this.hosts.peer(w.repo.hostId)).call("fs.readFiles", { root, files: null, maxBytes: MAX_COPY }, { timeoutMs: 600_000 });
    const run = this.freshDir();
    const original = path.join(run, safeName(`${w.repo.name}-${w.computer ?? "original"}`));
    this.write(original, r.files);
    return this.open(original, copy.localDir, compareLabel(w.repo.name, w.computer, dirRel, "original"), compareLabel(w.repo.name, null, dirRel, "your copy"), true);
  }
}
