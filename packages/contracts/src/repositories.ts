import type { Host, Repo, RepoStatus } from "./model.ts";
import { shortRevision, VCS_INFO } from "./vcs.ts";

/**
 * Repositories and their instances. A repository is not stored: it is the set of a project's repository
 * instances with the same identity (git: the normalized remote; see `repositoryKey`). An instance with none is a
 * repository of its own.
 */

/**
 * One key for the different spellings of a remote: `git@github.com:Owner/Repo.git`,
 * `https://user@github.com/owner/repo`, `ssh://git@github.com:22/owner/repo.git` -> `github.com/owner/repo`.
 * Local paths and file:// URLs keep their path. Returns null for an empty remote.
 */
export function normalizeRemote(url: string | null | undefined): string | null {
  let u = (url ?? "").trim();
  if (!u) return null;
  let host = "";
  let path = "";
  const scheme = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(u);
  if (scheme && scheme[1]!.toLowerCase() !== "file") {
    const rest = scheme[2]!.replace(/^[^@/]*@/, ""); // credentials
    const slash = rest.indexOf("/");
    host = (slash < 0 ? rest : rest.slice(0, slash)).replace(/:\d+$/, "");
    path = slash < 0 ? "" : rest.slice(slash + 1);
  } else if (scheme) {
    path = scheme[2]!;
  } else {
    // scp-like "user@host:path" (but not a Windows drive like C:\repo)
    const scp = /^(?:[^@/\\]+@)?([^:/\\]+):(?!\\)(.+)$/.exec(u);
    if (scp && !/^[a-zA-Z]$/.test(scp[1]!)) {
      host = scp[1]!;
      path = scp[2]!;
    } else path = u;
  }
  path = path.replace(/\\/g, "/").replace(/\/+$/, "").replace(/\.git$/i, "").replace(/^\/+/, host ? "" : "/");
  u = host ? `${host}/${path}` : path;
  return u.toLowerCase();
}

/** What groups an instance with others into one repository: its identity, else its normalized remote, else null. */
export function repositoryKey(repo: Pick<Repo, "identity" | "remoteUrl">): string | null {
  return repo.identity ?? normalizeRemote(repo.remoteUrl);
}

export interface RepositoryGroup {
  /** The repository's key (`repositoryKey`), or `instance:<id>` for an instance without one. */
  key: string;
  /** From the remote (`owner/repo` -> `repo`), else the instance's name. */
  name: string;
  /** The remote as one of its instances spells it (for display), or null. */
  remoteUrl: string | null;
  instances: Repo[];
}

/** A project's instances grouped into repositories, in the order their first instance was added. Folders are left out. */
export function groupRepositories(repos: readonly Repo[]): RepositoryGroup[] {
  const groups = new Map<string, RepositoryGroup>();
  for (const r of [...repos].filter((x) => x.kind !== "folder").sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const norm = repositoryKey(r);
    const key = norm ?? `instance:${r.id}`;
    let g = groups.get(key);
    if (!g) {
      const fromRemote = normalizeRemote(r.remoteUrl)?.split("/").filter(Boolean).pop();
      groups.set(key, (g = { key, name: fromRemote || r.name, remoteUrl: r.remoteUrl, instances: [] }));
    }
    g.instances.push(r);
  }
  return [...groups.values()];
}

export type InstanceComparison =
  | { kind: "single" }
  | { kind: "unknown"; text: string }
  | { kind: "in-sync"; text: string }
  | { kind: "differ"; text: string };

/**
 * How a repository's instances compare with each other, from their last status: all at the same revision,
 * at different revisions of the same branch (and which are behind their upstream), or on different branches.
 * Commits on other computers can't be compared directly, so this works from revisions and upstream counts.
 */
export function compareInstances(
  instances: readonly Repo[],
  statuses: readonly RepoStatus[],
  hosts: readonly Host[],
): InstanceComparison {
  if (instances.length < 2) return { kind: "single" };
  const label = (r: Repo) => {
    const h = hosts.find((x) => x.id === r.hostId);
    return !h ? r.name : h.kind === "local" ? "this computer" : h.name;
  };
  const known = instances.flatMap((r) => {
    const vcs = statuses.find((s) => s.repoId === r.id)?.vcs;
    return vcs ? [{ r, vcs }] : [];
  });
  const missing = instances.filter((r) => !known.some((k) => k.r === r)).map(label);
  const waiting = missing.length ? ` (no status yet from ${missing.join(", ")})` : "";
  if (known.length < 2) return { kind: "unknown", text: `Waiting for status from ${missing.join(", ")}` };
  const result = compareKnown(known, label);
  return { ...result, text: result.text + waiting };
}

function compareKnown(
  known: { r: Repo; vcs: NonNullable<RepoStatus["vcs"]> }[],
  label: (r: Repo) => string,
): Exclude<InstanceComparison, { kind: "single" } | { kind: "unknown" }> {
  const heads = new Set(known.map((k) => k.vcs.revision ?? ""));
  if (heads.size === 1 && !heads.has("")) {
    const dirty = known.filter((k) => k.vcs.dirty > 0).map((k) => label(k.r));
    return {
      kind: "in-sync",
      text: `All ${known.length} instances are at the same ${VCS_INFO[known[0]!.vcs.vcs].revision} (${shortRevision([...heads][0]!)})${dirty.length ? `; uncommitted changes on ${dirty.join(", ")}` : ""}`,
    };
  }
  const branches = new Set(known.map((k) => k.vcs.branch ?? "(detached)"));
  if (branches.size > 1) {
    return { kind: "differ", text: `On different branches: ${known.map((k) => `${k.vcs.branch ?? "detached"} (${label(k.r)})`).join(", ")}` };
  }
  const notes = known.flatMap((k) => {
    const parts = [k.vcs.behind ? `${k.vcs.behind} behind` : "", k.vcs.ahead ? `${k.vcs.ahead} ahead` : ""].filter(Boolean);
    return parts.length ? [`${label(k.r)} is ${parts.join(" and ")}${k.vcs.upstream ? ` ${k.vcs.upstream}` : ""}`] : [];
  });
  return {
    kind: "differ",
    text: `Different ${VCS_INFO[known[0]!.vcs.vcs].revision}s on ${[...branches][0]}${notes.length ? `: ${notes.join("; ")}` : " (fetch to see which is newer)"}`,
  };
}
