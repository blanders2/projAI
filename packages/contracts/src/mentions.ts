/**
 * @-mentions: `@src/app.ts` (or `@"docs/with space.md"`) in a message sends that file along, like Claude Code's
 * terminal. Pure helpers shared by the UI (autocomplete), the hub and hostd.
 */

/** Trailing punctuation that ends a sentence rather than belonging to the path. */
const TRAILING = /[.,;:!?)\]}'"]+$/;

/**
 * Paths mentioned in `text`, in order, without duplicates. A mention starts with "@" at the start of the text or
 * after whitespace (so e-mail addresses don't count) and runs to the next whitespace, or is quoted.
 */
export function parseMentions(text: string): string[] {
  const out: string[] = [];
  const re = /(^|\s)@(?:"([^"\n]+)"|([^\s@"]+))/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const p = (m[2] ?? m[3]!.replace(TRAILING, "")).trim();
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

/** How a picked path is written into the message. */
export function mentionText(path: string): string {
  return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

/**
 * The @-mention being typed at `cursor`, if any: where it starts (at the "@") and the query after it.
 * Used to open and fill the autocomplete list.
 */
export function activeMention(text: string, cursor: number): { start: number; query: string } | null {
  const before = text.slice(0, cursor);
  const m = /(^|\s)@(?:"([^"\n]*)|([^\s@"]*))$/.exec(before);
  if (!m) return null;
  const query = m[2] ?? m[3]!;
  return { start: before.length - query.length - (m[2] !== undefined ? 1 : 0) - 1, query };
}

/**
 * Fuzzy file match, best first: every query character must appear in order. Matches in the file name, at the
 * start of a path segment or word, and in runs score higher; shorter paths break ties. Empty query: first files.
 */
export function fuzzyFiles(query: string, files: readonly string[], limit: number): string[] {
  const q = query.toLowerCase().replace(/\\/g, "/");
  if (!q) return [...files].sort((a, b) => depth(a) - depth(b) || a.length - b.length || a.localeCompare(b)).slice(0, limit);
  const scored: { f: string; s: number }[] = [];
  for (const f of files) {
    const s = score(q, f);
    if (s !== null) scored.push({ f, s });
  }
  scored.sort((a, b) => b.s - a.s || a.f.length - b.f.length || a.f.localeCompare(b.f));
  return scored.slice(0, limit).map((x) => x.f);
}

const depth = (f: string) => f.split("/").length;

function score(q: string, file: string): number | null {
  const f = file.toLowerCase();
  const base = f.lastIndexOf("/") + 1;
  // Whole query inside the file name (or path) is the strongest signal.
  const inName = f.indexOf(q, base);
  if (inName >= 0) return 1000 - (inName - base) * 2 - (f.length - base - q.length) * 0.5;
  const inPath = f.indexOf(q);
  if (inPath >= 0) return 600 - inPath * 0.5;
  let s = 0;
  let fi = 0;
  let prev = -2;
  for (const ch of q) {
    const at = f.indexOf(ch, fi);
    if (at < 0) return null;
    const boundary = at === 0 || "/._- ".includes(f[at - 1]!);
    s += (at === prev + 1 ? 8 : 0) + (boundary ? 6 : 0) + (at >= base ? 3 : 0) + 1;
    prev = at;
    fi = at + 1;
  }
  return s - f.length * 0.05;
}
