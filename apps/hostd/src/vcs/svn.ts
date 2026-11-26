import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import {
  countSvnLog,
  parseSvnInfo,
  parseSvnStatus,
  parseSvnSummarize,
  svnBranchPath,
  svnIsDirty,
  svnStatusLetter,
  validBranchName,
  type ChangedFile,
  type SvnInfo,
} from "@projai/contracts";
import { expandHome } from "../paths.ts";
import type { Vcs } from "./types.ts";

/**
 * Subversion (roadmap 18), through the `svn` command on this computer (`--xml` output, read in contracts `svn.ts`).
 * Always `--non-interactive`: a missing password or an unknown server certificate fails instead of waiting for an
 * answer nobody can give. Signing in is svn's own (SSH keys for `svn+ssh://`, cached credentials for `https://`).
 * There are no local commits: "ahead" is always 0, and new branches are made on the server (`svn copy`), so only when
 * asked to (`serverBranch`), which projAI confirms with you first.
 */

const SVN_ENV = { ...process.env, SVN_EDITOR: "false" };

function run(cmd: string, cwd: string, args: string[], timeoutMs = 60_000, encoding: "utf8" | "buffer" = "utf8"): Promise<string | Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      cmd === "svn" ? ["--non-interactive", ...args] : args,
      { cwd, env: SVN_ENV, timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024, windowsHide: true, encoding: encoding === "buffer" ? "buffer" : "utf8" },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new Error(`${cmd} isn't installed on this computer (or not on its PATH)`));
        const detail = String(stderr || err.message).trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ");
        reject(new Error(detail || `${cmd} ${args[0]} failed`));
      },
    );
  });
}
const svn = (cwd: string, args: string[], timeoutMs?: number) => run("svn", cwd, args, timeoutMs) as Promise<string>;

/** A file or folder name as an svn target: a trailing "@" keeps an "@" in the name from reading as a revision. */
const target = (p: string) => `${p}@`;
const isRevision = (rev: string) => /^(\d+|BASE|HEAD)$/.test(rev);

async function info(dir: string, remote = false): Promise<SvnInfo> {
  return parseSvnInfo(await svn(dir, ["info", "--xml", remote ? (await info(dir)).url : "."], remote ? 60_000 : 15_000));
}

/** The highest revision in the working copy (folders lag behind their files after a commit), from `svnversion`. */
async function wcRevision(dir: string, fallback: string | null): Promise<string | null> {
  const out = await (run("svnversion", dir, ["-n", "."], 30_000) as Promise<string>).catch(() => "");
  const top = /(\d+)[MSP]*$/.exec(out.trim());
  return top ? top[1]! : fallback;
}

/** What hostd last learned from the server per checkout: its latest change there, and how far behind we were. */
const lastFetch = new Map<string, { at: string; serverChanged: number; behind: number }>();

async function changedFiles(root: string, entries: { path: string; item: string }[]): Promise<string[]> {
  const out: string[] = [];
  for (const e of entries) {
    const st = await fs.stat(path.join(root, e.path)).catch(() => null);
    if (st?.isFile()) out.push(e.path);
  }
  return out;
}

/** Every file under `rel` (an unversioned folder), skipping hidden ones. */
async function walk(root: string, rel: string, out: string[], max: number) {
  const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (out.length >= max || e.name.startsWith(".")) continue;
    const p = `${rel}/${e.name}`;
    if (e.isDirectory()) await walk(root, p, out, max);
    else if (e.isFile()) out.push(p);
  }
}

export const svnVcs: Vcs = {
  kind: "svn",
  marker: ".svn",

  async detect(dir) {
    return svn(dir, ["info", "--xml", "."], 15_000).then(
      () => true,
      () => false,
    );
  },

  async status(dir, fetch) {
    const i = await info(dir);
    const [statusXml, revision] = await Promise.all([svn(dir, ["status", "--xml", "--ignore-externals", "."], 60_000), wcRevision(dir, i.revision)]);
    const dirty = parseSvnStatus(statusXml).filter(svnIsDirty).length;
    let fetchError: string | null = null;
    if (fetch) {
      try {
        // The server: its latest change to this path, then how many revisions we're missing.
        const server = await info(dir, true);
        const serverChanged = Number(server.lastChanged ?? 0);
        const have = Number(revision ?? 0);
        const behind = serverChanged > have ? countSvnLog(await svn(dir, ["log", "--xml", "-q", "-r", `${have + 1}:${server.revision}`, target(i.url)], 120_000)) : 0;
        lastFetch.set(dir, { at: new Date().toISOString(), serverChanged, behind });
      } catch (err) {
        fetchError = err instanceof Error ? err.message : String(err);
      }
    }
    const known = lastFetch.get(dir);
    // After an update the checkout has caught up with what the server had then.
    const behind = known && Number(revision ?? 0) < known.serverChanged ? known.behind : 0;
    return {
      vcs: "svn",
      branch: i.path || "/",
      // What "behind" is counted against: the same path on the server.
      upstream: `^/${i.path}`,
      ahead: 0,
      behind,
      dirty,
      fetchedAt: known?.at ?? null,
      fetchError,
      revision,
      remoteUrl: i.root,
      identity: i.uuid ? `svn:${i.uuid}` : null,
    };
  },

  async files(root) {
    // `svn status` outside a checkout only warns (and succeeds): check first, so a plain folder falls back to a walk.
    await info(root);
    const entries = parseSvnStatus(await svn(root, ["status", "--xml", "-v", "--ignore-externals", "."], 60_000)).filter((e) => e.path !== ".");
    const versioned = await changedFiles(
      root,
      entries.filter((e) => e.item !== "unversioned" && e.item !== "deleted" && e.item !== "missing"),
    );
    // New folders the agent made aren't versioned yet: their files count too (svn lists only the folder).
    const extra: string[] = [];
    for (const e of entries.filter((x) => x.item === "unversioned")) {
      const st = await fs.stat(path.join(root, e.path)).catch(() => null);
      if (st?.isFile()) extra.push(e.path);
      else if (st?.isDirectory()) await walk(root, e.path, extra, 50_000);
    }
    return [...versioned, ...extra];
  },

  async changes(root, baseInput) {
    const base = baseInput && isRevision(baseInput) ? baseInput : await wcRevision(root, (await info(root)).revision);
    const files: ChangedFile[] = [];
    if (base) {
      // Against a revision in the repository: what was committed since, and what's changed here.
      const summary = parseSvnSummarize(await svn(root, ["diff", "--summarize", "--xml", "--ignore-properties", "-r", base, "."], 120_000));
      for (const p of summary) if (p.kind !== "dir" && p.item !== "none") files.push({ path: p.path, status: svnStatusLetter(p.item) });
    }
    const status = parseSvnStatus(await svn(root, ["status", "--xml", "--ignore-externals", "."], 60_000));
    for (const e of status) {
      if (e.item !== "unversioned" || files.some((f) => f.path === e.path)) continue;
      const st = await fs.stat(path.join(root, e.path)).catch(() => null);
      if (st?.isFile()) files.push({ path: e.path, status: "?" });
      else if (st?.isDirectory()) {
        const inside: string[] = [];
        await walk(root, e.path, inside, 5_000);
        for (const p of inside) files.push({ path: p, status: "?" });
      }
    }
    return { base, files: files.sort((a, b) => a.path.localeCompare(b.path)) };
  },

  async show(root, rev, rels) {
    if (!isRevision(rev)) throw new Error(`Not a revision: ${rev}`);
    const files: { rel: string; data: string | null }[] = [];
    for (const rel of rels) {
      const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
      const data = await (run("svn", root, ["cat", "-r", rev, target(clean)], 60_000, "buffer") as Promise<Buffer>).catch(() => null);
      files.push({ rel: clean, data: data ? data.toString("base64") : null });
    }
    return { files };
  },

  // A separate checkout is another `svn checkout`, of the branch's URL.
  async checkoutAdd(repo, dirInput, branch, opts) {
    if (!validBranchName(branch)) throw new Error(`"${branch}" isn't a valid branch name`);
    const dir = path.resolve(expandHome(dirInput.trim()));
    const entries = await fs.readdir(dir).catch(() => null);
    if (entries && entries.length) throw new Error(`${dir} already exists and isn't empty`);
    const i = await info(repo);
    const exists = (p: string) =>
      svn(repo, ["info", "--xml", target(`${i.root}/${p}`)], 60_000).then(
        () => true,
        () => false,
      );
    const wanted = svnBranchPath(branch);
    // As typed ("branches/foo", "trunk"), else under branches/.
    const found = (await exists(branch.replace(/^\^?\/+/, ""))) ? branch.replace(/^\^?\/+/, "") : (await exists(wanted)) ? wanted : null;
    let newBranch = false;
    if (!found) {
      if (!opts?.serverBranch) {
        throw new Error(`NEEDS_SERVER_BRANCH ${i.root}/${wanted}: making it is a commit on the SVN server (from ${i.path || "/"} at r${await wcRevision(repo, i.revision)})`);
      }
      const from = await wcRevision(repo, i.revision);
      await svn(repo, ["copy", `${i.url}@${from ?? "HEAD"}`, `${i.root}/${wanted}`, "-m", `Branch ${wanted} from ${i.path || "/"}@${from} (made with projAI)`], 120_000);
      newBranch = true;
    }
    await fs.mkdir(path.dirname(dir), { recursive: true });
    await svn(repo, ["checkout", "-q", target(`${i.root}/${found ?? wanted}`), dir], 30 * 60_000);
    return { dir, newBranch };
  },

  async checkoutState(dirInput) {
    const dir = path.resolve(expandHome(dirInput));
    if (!(await fs.stat(dir).catch(() => null))) return { dirty: 0, unpushed: 0 };
    const entries = parseSvnStatus(await svn(dir, ["status", "--xml", "--ignore-externals", "."], 60_000));
    // No local commits in SVN: nothing is ever "unpushed", only uncommitted.
    return { dirty: entries.filter(svnIsDirty).length, unpushed: 0 };
  },

  async checkoutRemove(_repo, dirInput, force) {
    const dir = path.resolve(expandHome(dirInput));
    if (!(await fs.stat(dir).catch(() => null))) return;
    // Only ever a checkout's own root: never delete a folder that isn't one.
    if (!(await fs.stat(path.join(dir, ".svn")).catch(() => null))) throw new Error(`${dir} isn't an SVN checkout's top folder; not removing it`);
    if (!force && (await this.checkoutState(dir)).dirty) throw new Error(`${dir} has uncommitted changes`);
    await fs.rm(dir, { recursive: true, force: true });
  },
};
