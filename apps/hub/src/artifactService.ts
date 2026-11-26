import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ArtifactRule as ArtifactRuleSchema,
  effectiveRules,
  type Artifact,
  type ArtifactCopy,
  type ArtifactRule,
  type Host,
  type LocationArtifacts,
  type Repo,
} from "@projai/contracts";
import { z } from "zod";
import { openFile } from "./actions.ts";
import type { HostManager } from "./hostManager.ts";
import type { Store } from "./store.ts";

const SCAN_MS = 10 * 60_000;
const PREVIEW_MAX = 20 * 1024 * 1024;
const COPY_MAX = 200 * 1024 * 1024;
const MANIFEST = ".projai-copy.json";
const PREVIEW_TYPES: Record<string, string> = { ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };

const Saved = z.object({ custom: z.array(ArtifactRuleSchema), disabled: z.array(z.string()) });
const Manifest = z.object({ repoId: z.string(), artifactId: z.string(), remoteDir: z.string(), files: z.record(z.string(), z.string()) });
type Manifest = z.infer<typeof Manifest>;

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Joins a location path and an artifact's "/" path in the computer's own style. */
function hostPath(repo: Repo, host: Host | undefined, rel: string) {
  const win = host?.platform === "win32" || /^[a-zA-Z]:\\/.test(repo.path);
  return win ? `${repo.path.replace(/\\+$/, "")}\\${rel.replace(/\//g, "\\")}` : `${repo.path.replace(/\/+$/, "")}/${rel}`;
}
const hostDirname = (p: string) => p.slice(0, Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")));

/** Local files under dir ("/" relative paths) with their hashes, skipping the manifest. */
function localTree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && p !== MANIFEST) out.set(p, sha256(fs.readFileSync(path.join(dir, p))));
    }
  };
  if (fs.existsSync(dir)) walk("");
  return out;
}

/**
 * Artifacts: scans locations on their computers by the rules, renders previews there (cached on the hub, served at
 * /api/previews/...), opens them on this computer (via a working copy for other computers) and sends changes back.
 */
export class ArtifactService {
  private results = new Map<string, LocationArtifacts>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private scanning = new Set<string>();
  private previewsDir: string;
  private copiesDir: string;

  constructor(
    private store: Store,
    private hosts: HostManager,
    private changed: () => void,
    private log: (m: string) => void,
    dataDir: string,
  ) {
    this.previewsDir = path.join(dataDir, "previews");
    this.copiesDir = path.join(dataDir, "copies");
  }

  start() {
    // Give hosts a moment to connect, then scan; again every few minutes.
    setTimeout(() => void this.scanAll(), 3000).unref?.();
    this.timer = setInterval(() => void this.scanAll(), SCAN_MS);
    this.timer.unref?.();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  // ---- rules ---------------------------------------------------------------------
  private saved() {
    const raw = this.store.getSetting("artifacts.rules");
    const parsed = Saved.safeParse(raw ? JSON.parse(raw) : {});
    return parsed.success ? parsed.data : { custom: [], disabled: [] };
  }
  rules(): ArtifactRule[] {
    const s = this.saved();
    return effectiveRules(s.custom, s.disabled);
  }
  setRules(custom: ArtifactRule[], disabled: string[]) {
    const ids = new Set<string>();
    for (const r of custom) {
      if (ids.has(r.id) || r.id.startsWith("kicad-") || r.id.startsWith("altium-")) throw new Error(`Rule id "${r.id}" is taken`);
      ids.add(r.id);
    }
    this.store.setSetting("artifacts.rules", JSON.stringify({ custom, disabled }));
    this.changed();
    void this.scanAll();
  }
  /** What @-mentions of artifacts turn into for agents (e.g. a netlist), from the rules. */
  exports() {
    return this.rules()
      .filter((r) => r.enabled && r.agentText)
      .map((r) => ({ patterns: r.patterns, command: r.agentText! }));
  }

  // ---- scanning ------------------------------------------------------------------
  list(): LocationArtifacts[] {
    const ids = new Set(this.store.listRepos().map((r) => r.id));
    return [...this.results.values()].filter((r) => ids.has(r.repoId));
  }

  async scanAll() {
    const connected = new Set(this.hosts.states().filter((s) => s.state === "connected").map((s) => s.hostId));
    await Promise.all(this.store.listRepos().filter((r) => connected.has(r.hostId) && !r.archived).map((r) => this.scan(r.id)));
  }

  async scan(repoId: string) {
    const repo = this.store.getRepo(repoId);
    if (!repo || this.scanning.has(repoId)) return;
    this.scanning.add(repoId);
    try {
      const rules = this.rules().filter((r) => r.enabled);
      const r = await (await this.hosts.peer(repo.hostId)).call("artifacts.scan", { path: repo.path, rules }, { timeoutMs: 120_000 });
      this.results.set(repoId, { repoId, artifacts: r.artifacts, truncated: r.truncated, scannedAt: new Date().toISOString(), error: null });
    } catch (err) {
      const prev = this.results.get(repoId);
      this.results.set(repoId, {
        repoId,
        artifacts: prev?.artifacts ?? [],
        truncated: prev?.truncated ?? false,
        scannedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.scanning.delete(repoId);
      this.changed();
    }
  }

  private find(repoId: string, artifactId: string): { repo: Repo; host: Host | undefined; artifact: Artifact; rule: ArtifactRule | undefined } {
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new Error("No such repository instance or folder");
    const artifact = this.results.get(repoId)?.artifacts.find((a) => a.id === artifactId);
    if (!artifact) throw new Error("That file is no longer there (rescan the location)");
    return { repo, host: this.store.getHost(repo.hostId), artifact, rule: this.rules().find((r) => r.id === artifact.ruleId) };
  }

  // ---- previews ------------------------------------------------------------------
  /** Rendered on the computer that holds the file; cached until the file changes. */
  async preview(repoId: string, artifactId: string) {
    const { repo, host, artifact, rule } = this.find(repoId, artifactId);
    if (!rule?.preview) throw new Error(`There is no preview for ${rule?.name ?? "this kind of file"}`);
    const key = createHash("sha1").update(`${repoId}:${artifactId}`).digest("hex").slice(0, 16);
    const dir = path.join(this.previewsDir, `${key}-${artifact.mtimeMs}`);
    // The top sheet (the shortest name, e.g. power.svg before power-regulator.svg) first.
    const order = (names: string[]) => [...names].sort((a, b) => a.length - b.length || a.localeCompare(b));
    const urls = (names: string[]) => order(names).map((n) => ({ name: n, url: `/api/previews/${path.basename(dir)}/${encodeURIComponent(n)}` }));
    if (fs.existsSync(dir)) return { images: urls(fs.readdirSync(dir)), cached: true };
    const r = await (await this.hosts.peer(repo.hostId)).call(
      "artifacts.render",
      { file: hostPath(repo, host, artifact.path), command: rule.preview, maxBytes: PREVIEW_MAX },
      { timeoutMs: 150_000 },
    );
    const images = r.files.filter((f) => PREVIEW_TYPES[path.extname(f.name).toLowerCase()]);
    if (!images.length) throw new Error("The preview command made no SVG or PNG images");
    // Older renderings of the same artifact are dropped.
    if (fs.existsSync(this.previewsDir)) for (const d of fs.readdirSync(this.previewsDir)) if (d.startsWith(`${key}-`)) fs.rmSync(path.join(this.previewsDir, d), { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const names: string[] = [];
    for (const f of images) {
      const name = path.basename(f.name.replace(/\\/g, "/"));
      fs.writeFileSync(path.join(dir, name), Buffer.from(f.data, "base64"));
      names.push(name);
    }
    return { images: urls(names), cached: false };
  }

  /** For the HTTP route: a cached preview file, or null. */
  previewFile(rel: string): { path: string; mimeType: string } | null {
    const m = /^([0-9a-f]{16}-\d+)\/([^/]+)$/.exec(rel);
    if (!m) return null;
    const type = PREVIEW_TYPES[path.extname(m[2]!).toLowerCase()];
    const p = path.join(this.previewsDir, m[1]!, m[2]!);
    return type && fs.existsSync(p) ? { path: p, mimeType: type } : null;
  }

  // ---- opening, working copies, sending back --------------------------------------
  copies(): ArtifactCopy[] {
    const raw = this.store.getSetting("artifacts.copies");
    return raw ? (JSON.parse(raw) as ArtifactCopy[]).filter((c) => fs.existsSync(c.localDir)) : [];
  }
  private saveCopies(list: ArtifactCopy[]) {
    this.store.setSetting("artifacts.copies", JSON.stringify(list));
    this.changed();
  }

  async open(repoId: string, artifactId: string) {
    const { repo, host, artifact, rule } = this.find(repoId, artifactId);
    if (host?.kind === "local") {
      const file = hostPath(repo, host, artifact.path);
      await openFile(file, rule?.openWith ?? null);
      return { path: file, copied: false };
    }
    const localDir = await this.copy(repo, host, artifact);
    const file = path.join(localDir, path.basename(artifact.path));
    await openFile(file, rule?.openWith ?? null);
    return { path: file, copied: true };
  }

  /**
   * The artifact's folder from its computer, in a local working copy. An existing copy you changed is kept as it is;
   * an unchanged one is refreshed.
   */
  async copy(repo: Repo, host: Host | undefined, artifact: Artifact): Promise<string> {
    const remoteDir = hostDirname(hostPath(repo, host, artifact.path));
    const localDir = path.join(this.copiesDir, (host?.name ?? repo.hostId).replace(/[^\w.-]+/g, "_"), repo.name.replace(/[^\w.-]+/g, "_"), ...path.dirname(artifact.path).split("/").filter((x) => x && x !== "."));
    const manifest = this.manifest(localDir);
    if (manifest && this.localChanges(localDir, manifest).length) return localDir;
    const tree = await (await this.hosts.peer(repo.hostId)).call("fs.readTree", { dir: remoteDir, maxBytes: COPY_MAX }, { timeoutMs: 300_000 });
    fs.rmSync(localDir, { recursive: true, force: true });
    for (const f of tree.files) {
      const target = path.join(localDir, ...f.rel.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from(f.data, "base64"));
    }
    const m: Manifest = { repoId: repo.id, artifactId: artifact.id, remoteDir, files: Object.fromEntries(tree.files.map((f) => [f.rel, f.sha256])) };
    fs.writeFileSync(path.join(localDir, MANIFEST), JSON.stringify(m, null, 2));
    this.saveCopies([...this.copies().filter((c) => !(c.repoId === repo.id && c.artifactId === artifact.id)), { repoId: repo.id, artifactId: artifact.id, localDir, copiedAt: new Date().toISOString() }]);
    this.log(`[artifacts] copied ${remoteDir} from ${host?.name ?? repo.hostId} to ${localDir}`);
    return localDir;
  }

  private manifest(localDir: string): Manifest | null {
    try {
      return Manifest.parse(JSON.parse(fs.readFileSync(path.join(localDir, MANIFEST), "utf8")));
    } catch {
      return null;
    }
  }
  /** Files you changed or added in the working copy. */
  private localChanges(localDir: string, m: Manifest): string[] {
    return [...localTree(localDir)].filter(([rel, h]) => m.files[rel] !== h).map(([rel]) => rel);
  }

  async sendBack(repoId: string, artifactId: string, force: boolean) {
    const copy = this.copies().find((c) => c.repoId === repoId && c.artifactId === artifactId);
    if (!copy) throw new Error("There is no local working copy of this file");
    const m = this.manifest(copy.localDir);
    if (!m) throw new Error("The working copy's record is missing; open the file again to make a new copy");
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new Error("No such repository instance or folder");
    const changed = this.localChanges(copy.localDir, m);
    if (!changed.length) return { written: [], conflicts: [] };
    const peer = await this.hosts.peer(repo.hostId);
    // Refuse to overwrite files that changed on the other computer since the copy was made.
    const remote = new Map((await peer.call("fs.hashTree", { dir: m.remoteDir }, { timeoutMs: 120_000 })).files.map((f) => [f.rel, f.sha256]));
    const conflicts = changed.filter((rel) => remote.get(rel) !== m.files[rel]);
    if (conflicts.length && !force) return { written: [], conflicts };
    const files = changed.map((rel) => ({ rel, data: fs.readFileSync(path.join(copy.localDir, ...rel.split("/"))).toString("base64") }));
    await peer.call("fs.writeFiles", { dir: m.remoteDir, files }, { timeoutMs: 300_000 });
    const local = localTree(copy.localDir);
    for (const rel of changed) m.files[rel] = local.get(rel)!;
    fs.writeFileSync(path.join(copy.localDir, MANIFEST), JSON.stringify(m, null, 2));
    this.log(`[artifacts] sent ${changed.length} file(s) back to ${m.remoteDir}`);
    void this.scan(repoId);
    return { written: changed, conflicts: force ? conflicts : [] };
  }

  dropCopy(repoId: string, artifactId: string) {
    const list = this.copies();
    const c = list.find((x) => x.repoId === repoId && x.artifactId === artifactId);
    if (c) fs.rmSync(c.localDir, { recursive: true, force: true });
    this.saveCopies(list.filter((x) => x !== c));
  }
}
