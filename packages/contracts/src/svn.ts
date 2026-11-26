/**
 * Subversion (roadmap 18): reading the `--xml` output of the `svn` command, which hostd runs on each computer
 * (`apps/hostd/src/vcs/svn.ts`). Pure, so it is tested without svn installed. The XML is svn's own, small and regular,
 * so a few regular expressions read it without an XML library in hostd.
 */

const unescape = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n))).replace(/&amp;/g, "&");
const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? unescape(m[1]!) : null;
};
const text = (xml: string, el: string) => {
  const m = new RegExp(`<${el}>([\\s\\S]*?)</${el}>`).exec(xml);
  return m ? unescape(m[1]!.trim()) : null;
};

export interface SvnInfo {
  /** The checkout's URL. */
  url: string;
  /** The repository's root URL. */
  root: string;
  /** The checkout's path in the repository ("trunk", "branches/foo"; "" at the root). */
  path: string;
  uuid: string | null;
  /** The working copy's revision (of the folder asked about). */
  revision: string | null;
  /** The last revision that changed it. */
  lastChanged: string | null;
}

/** `svn info --xml` (of one target). */
export function parseSvnInfo(xml: string): SvnInfo {
  const entry = /<entry\b([^>]*)>/.exec(xml);
  const url = text(xml, "url");
  const root = text(xml, "root");
  if (!entry || !url || !root) throw new Error("Not an svn info answer");
  const rel = text(xml, "relative-url") ?? `^${decodeURI(url.slice(root.length))}`;
  const commit = /<commit\b([^>]*)>/.exec(xml);
  return {
    url,
    root,
    path: rel.replace(/^\^\/?/, ""),
    uuid: text(xml, "uuid"),
    revision: attr(entry[1]!, "revision"),
    lastChanged: commit ? attr(commit[1]!, "revision") : null,
  };
}

export interface SvnStatusEntry {
  /** As svn printed it, with "/" separators. */
  path: string;
  /** The working copy's state: "modified", "added", "unversioned", "normal", … */
  item: string;
  props: string;
  /** The server's state (with `svn status -u`): "modified", "added", … or "none". */
  repos: string | null;
}

/** `svn status --xml` (optionally `-u`, `-v`). */
export function parseSvnStatus(xml: string): SvnStatusEntry[] {
  const out: SvnStatusEntry[] = [];
  for (const m of xml.matchAll(/<entry\b([^>]*)>([\s\S]*?)<\/entry>/g)) {
    const wc = /<wc-status\b([^>]*)>/.exec(m[2]!);
    const repos = /<repos-status\b([^>]*?)\/?>/.exec(m[2]!);
    out.push({
      path: (attr(m[1]!, "path") ?? "").replace(/\\/g, "/"),
      item: (wc && attr(wc[1]!, "item")) ?? "none",
      props: (wc && attr(wc[1]!, "props")) ?? "none",
      repos: repos ? attr(repos[1]!, "item") : null,
    });
  }
  return out;
}

const DIRTY = new Set(["added", "conflicted", "deleted", "incomplete", "missing", "modified", "obstructed", "replaced", "unversioned"]);

/** Whether an entry is a local change (what `dirty` counts): changed, added, removed or unversioned. */
export function svnIsDirty(e: Pick<SvnStatusEntry, "item" | "props">): boolean {
  return DIRTY.has(e.item) || e.props === "modified" || e.props === "conflicted";
}

/** The one-letter status Compare shows (git's letters): M, A, D, ? or U. */
export function svnStatusLetter(item: string): string {
  switch (item) {
    case "added":
      return "A";
    case "deleted":
    case "missing":
      return "D";
    case "unversioned":
      return "?";
    case "conflicted":
      return "U";
    default:
      return "M";
  }
}

/** `svn diff --summarize --xml`: changed paths with their kind. */
export function parseSvnSummarize(xml: string): { path: string; item: string; props: string; kind: string }[] {
  const out: { path: string; item: string; props: string; kind: string }[] = [];
  for (const m of xml.matchAll(/<path\b([^>]*)>([\s\S]*?)<\/path>/g)) {
    out.push({
      path: unescape(m[2]!.trim()).replace(/\\/g, "/"),
      item: attr(m[1]!, "item") ?? "modified",
      props: attr(m[1]!, "props") ?? "none",
      kind: attr(m[1]!, "kind") ?? "file",
    });
  }
  return out;
}

/** How many `<logentry>` an `svn log --xml` answer has. */
export const countSvnLog = (xml: string) => (xml.match(/<logentry\b/g) ?? []).length;

/**
 * Where a new SVN branch goes: the name as a path if you typed one ("branches/foo"), otherwise
 * `branches/<name>` with any "/" in the name made "-" ("fix/123-crash" -> "branches/fix-123-crash").
 */
export function svnBranchPath(branch: string): string {
  const b = branch.trim().replace(/^\^?\/+|\/+$/g, "");
  return /^(branches|tags|trunk)(\/|$)/.test(b) ? b : `branches/${b.replace(/\//g, "-")}`;
}
