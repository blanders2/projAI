import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { candidatePaths, detectArtifacts, fillCommand, globToRegExp, type ArtifactCommand, type ArtifactRule } from "@projai/contracts";
import { listFiles } from "./attachments.ts";

/**
 * Artifacts on this computer: scanning a location by the hub's rules, running a rule's command (preview images,
 * text for agents), and copying files for working copies on another computer.
 */

const MAX_LISTED = 50_000;
const SKIP = new Set([".git", "node_modules"]);

export async function scanArtifacts(root: string, rules: ArtifactRule[]) {
  const all = (await listFiles(root)).filter((p) => !p.endsWith("/"));
  const candidates = candidatePaths(all, rules);
  const infos = (
    await Promise.all(
      candidates.map(async (p) => {
        const st = await fs.stat(path.join(root, p)).catch(() => null);
        return st?.isFile() ? { path: p, size: st.size, mtimeMs: Math.round(st.mtimeMs) } : null;
      }),
    )
  ).filter((x): x is { path: string; size: number; mtimeMs: number } => x !== null);
  // Content checks, only where a rule asks for one.
  const passed = new Set<string>();
  for (const r of rules.filter((x) => x.enabled && x.magic)) {
    const res = r.patterns.map(globToRegExp);
    for (const f of infos.filter((i) => res.some((re) => re.test(i.path)))) {
      const head = await readHead(path.join(root, f.path));
      if (head.toLowerCase().includes(r.magic!.toLowerCase())) passed.add(`${r.id}\0${f.path}`);
    }
  }
  return {
    artifacts: detectArtifacts(infos, rules, (ruleId, p) => passed.has(`${ruleId}\0${p}`)),
    truncated: all.length >= MAX_LISTED,
  };
}

async function readHead(file: string): Promise<string> {
  const h = await fs.open(file, "r").catch(() => null);
  if (!h) return "";
  try {
    const buf = Buffer.alloc(512);
    const { bytesRead } = await h.read(buf, 0, 512, 0);
    return buf.subarray(0, bytesRead).toString("latin1");
  } finally {
    await h.close();
  }
}

/** Runs a rule's command on a file with a fresh output folder, and returns the files it wrote there. */
export async function renderArtifact(file: string, cmd: ArtifactCommand, maxBytes: number) {
  const out = await fs.mkdtemp(path.join(os.tmpdir(), "projai-render-"));
  try {
    const { argv } = fillCommand(cmd, file, out);
    await new Promise<void>((resolve, reject) => {
      execFile(argv[0]!, argv.slice(1), { cwd: path.dirname(file), timeout: 120_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, _stdout, stderr) => {
        if (!err) return resolve();
        const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
        const detail = String(stderr || err.message).trim().split(/\r?\n/).slice(-3).join(" ");
        reject(new Error(missing ? `${argv[0]} isn't installed on this computer (or not on PATH)` : `${argv[0]} failed: ${detail}`));
      });
    });
    const files: { name: string; data: string }[] = [];
    let total = 0;
    for (const rel of await walk(out)) {
      const data = await fs.readFile(path.join(out, rel));
      total += data.length;
      if (total > maxBytes) throw new Error(`The output is larger than ${Math.round(maxBytes / 1048576)} MB`);
      files.push({ name: rel, data: data.toString("base64") });
    }
    if (!files.length) throw new Error(`${argv[0]} wrote nothing`);
    return { files };
  } finally {
    await fs.rm(out, { recursive: true, force: true });
  }
}

/** Relative paths of every file under dir ("/" separators), skipping .git and node_modules. */
async function walk(dir: string, limit = 5000): Promise<string[]> {
  const out: string[] = [];
  const queue = [""];
  while (queue.length) {
    const rel = queue.shift()!;
    for (const e of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) queue.push(p);
      } else if (e.isFile()) {
        out.push(p);
        if (out.length > limit) throw new Error(`More than ${limit} files in ${dir}`);
      }
    }
  }
  return out.sort();
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

export async function readTree(dir: string, maxBytes: number) {
  const files: { rel: string; data: string; sha256: string }[] = [];
  let total = 0;
  for (const rel of await walk(dir)) {
    const data = await fs.readFile(path.join(dir, rel));
    total += data.length;
    if (total > maxBytes) throw new Error(`${dir} holds more than ${Math.round(maxBytes / 1048576)} MB; too big to copy`);
    files.push({ rel, data: data.toString("base64"), sha256: sha256(data) });
  }
  return { files };
}

export async function hashTree(dir: string) {
  const files: { rel: string; sha256: string }[] = [];
  for (const rel of await walk(dir)) files.push({ rel, sha256: sha256(await fs.readFile(path.join(dir, rel))) });
  return { files };
}

/** Writes files into dir; a path that would leave dir is refused. */
export async function writeFiles(dir: string, files: { rel: string; data: string }[]) {
  const root = path.resolve(dir);
  for (const f of files) {
    const target = path.resolve(root, f.rel);
    if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`Refusing to write outside ${dir}: ${f.rel}`);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, Buffer.from(f.data, "base64"));
  }
}

/**
 * An @-mentioned file an export applies to (e.g. a KiCad schematic -> netlist): the exported text, or null to fall
 * back to sending the file itself (no exporter installed, or it failed).
 */
export async function exportForAgent(cwd: string, rel: string, exports: { patterns: string[]; command: ArtifactCommand }[]): Promise<string | null> {
  const relSlash = rel.replace(/\\/g, "/");
  const ex = exports.find((e) => e.patterns.some((p) => globToRegExp(p).test(relSlash)));
  if (!ex) return null;
  try {
    const { files } = await renderArtifact(path.resolve(cwd, rel), ex.command, 2 * 1024 * 1024);
    const text = files
      .map((f) => Buffer.from(f.data, "base64").toString("utf8"))
      .join("\n")
      .slice(0, 256 * 1024);
    return `(${ex.command.command[0]} exported this from ${rel}; the file itself isn't easy to read.)\n${text}`;
  } catch {
    return null;
  }
}
