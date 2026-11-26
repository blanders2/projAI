import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { globToRegExp, type LocationToolName } from "@projai/contracts";
import { forgetFiles, listFiles } from "./attachments.ts";

/**
 * projAI's location tools, run on the computer that holds the location, for an agent on another computer (roadmap
 * 14). Paths are relative to the location and may not leave it. The agent's own computer asks the user before
 * writes, edits and commands; this side only does the work.
 */

const MAX_READ_BYTES = 1024 * 1024;
const MAX_LINES = 2000;
const MAX_LIST = 500;
const MAX_MATCHES = 200;
const MAX_OUTPUT = 30_000;

type Input = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** `rel` inside `root`, or an error: nothing outside the location is touched. */
export function inside(root: string, rel: string | null): string {
  const base = path.resolve(root);
  const target = path.resolve(base, rel ?? ".");
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error(`${rel} is outside this location`);
  return target;
}

const relOf = (root: string, abs: string) => path.relative(path.resolve(root), abs).split(path.sep).join("/") || ".";

export async function runLocationTool(root: string, tool: LocationToolName, input: Input): Promise<{ text: string; isError: boolean }> {
  try {
    const st = await fs.stat(root).catch(() => null);
    if (!st?.isDirectory()) throw new Error(`The location's folder ${root} isn't there`);
    return { text: await run(root, tool, input), isError: false };
  } catch (err) {
    return { text: err instanceof Error ? err.message : String(err), isError: true };
  }
}

async function run(root: string, tool: LocationToolName, input: Input): Promise<string> {
  switch (tool) {
    case "list_files":
      return listTool(root, str(input.pattern), str(input.path));
    case "read_file":
      return readTool(root, str(input.path), num(input.offset), num(input.limit));
    case "search_files":
      return searchTool(root, str(input.pattern), str(input.glob), input.ignore_case === true);
    case "write_file":
      return writeTool(root, str(input.path), str(input.content));
    case "edit_file":
      return editTool(root, str(input.path), str(input.old_string), str(input.new_string), input.replace_all === true);
    case "run_command":
      return commandTool(root, str(input.command), num(input.timeout_ms));
  }
}

/** A glob without a "/" matches at any depth, like Claude Code's Glob. */
const fileRe = (glob: string) => globToRegExp(glob.includes("/") ? glob : `**/${glob}`);

async function listTool(root: string, pattern: string | null, sub: string | null): Promise<string> {
  const prefix = sub && sub !== "." ? `${relOf(root, inside(root, sub))}/` : "";
  const re = pattern ? fileRe(pattern) : null;
  const all = (await listFiles(root)).filter((f) => !f.endsWith("/") && f.startsWith(prefix) && (!re || re.test(f)));
  if (!all.length) return "No files match.";
  const shown = all.slice(0, MAX_LIST).sort();
  return `${shown.join("\n")}${all.length > MAX_LIST ? `\n… ${all.length - MAX_LIST} more; narrow the pattern` : ""}`;
}

async function readTool(root: string, rel: string | null, offset: number | null, limit: number | null): Promise<string> {
  if (!rel) throw new Error("path is required");
  const abs = inside(root, rel);
  const st = await fs.stat(abs).catch(() => null);
  if (!st) throw new Error(`${rel} doesn't exist`);
  if (st.isDirectory()) {
    const entries = await fs.readdir(abs, { withFileTypes: true });
    return entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort().join("\n") || "(empty folder)";
  }
  if (st.size > MAX_READ_BYTES && offset === null) throw new Error(`${rel} is ${Math.round(st.size / 1024)} KB; read part of it with offset and limit`);
  const buf = await fs.readFile(abs);
  if (buf.subarray(0, 8192).includes(0)) throw new Error(`${rel} is a binary file`);
  const lines = buf.toString("utf8").split(/\r?\n/);
  const start = Math.max(1, Math.floor(offset ?? 1));
  const count = Math.min(MAX_LINES, Math.max(1, Math.floor(limit ?? MAX_LINES)));
  const slice = lines.slice(start - 1, start - 1 + count);
  const body = slice.map((l, i) => `${String(start + i).padStart(6)}\t${l}`).join("\n");
  const more = start - 1 + count < lines.length ? `\n… ${lines.length - (start - 1 + count)} more lines (offset ${start + count})` : "";
  return body + more;
}

async function searchTool(root: string, pattern: string | null, glob: string | null, ignoreCase: boolean): Promise<string> {
  if (!pattern) throw new Error("pattern is required");
  let re: RegExp;
  try {
    re = new RegExp(pattern, ignoreCase ? "i" : "");
  } catch (err) {
    throw new Error(`Not a valid regular expression: ${err instanceof Error ? err.message : String(err)}`);
  }
  const filter = glob ? fileRe(glob) : null;
  const files = (await listFiles(root)).filter((f) => !f.endsWith("/") && (!filter || filter.test(f)));
  const out: string[] = [];
  for (const f of files) {
    const abs = path.join(root, f);
    const st = await fs.stat(abs).catch(() => null);
    if (!st?.isFile() || st.size > MAX_READ_BYTES) continue;
    const buf = await fs.readFile(abs).catch(() => null);
    if (!buf || buf.subarray(0, 8192).includes(0)) continue;
    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i]!)) continue;
      out.push(`${f}:${i + 1}: ${lines[i]!.length > 300 ? `${lines[i]!.slice(0, 300)}…` : lines[i]}`);
      if (out.length >= MAX_MATCHES) return `${out.join("\n")}\n… stopped at ${MAX_MATCHES} matches; narrow the search`;
    }
  }
  return out.length ? out.join("\n") : "No matches.";
}

async function writeTool(root: string, rel: string | null, content: string | null): Promise<string> {
  if (!rel || content === null) throw new Error("path and content are required");
  const abs = inside(root, rel);
  if (abs === path.resolve(root)) throw new Error("path must name a file");
  const existed = await fs.stat(abs).then(
    () => true,
    () => false,
  );
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
  forgetFiles(root);
  return `${existed ? "Overwrote" : "Created"} ${relOf(root, abs)} (${Buffer.byteLength(content)} bytes).`;
}

async function editTool(root: string, rel: string | null, oldString: string | null, newString: string | null, all: boolean): Promise<string> {
  if (!rel || oldString === null || newString === null) throw new Error("path, old_string and new_string are required");
  if (!oldString) throw new Error("old_string is empty; use write_file to create a file");
  if (oldString === newString) throw new Error("old_string and new_string are the same");
  const abs = inside(root, rel);
  const text = await fs.readFile(abs, "utf8").catch(() => {
    throw new Error(`${rel} doesn't exist`);
  });
  const count = text.split(oldString).length - 1;
  if (count === 0) throw new Error(`old_string isn't in ${rel}; read the file again and copy the text exactly`);
  if (count > 1 && !all) throw new Error(`old_string appears ${count} times in ${rel}; add surrounding lines to make it unique, or set replace_all`);
  await fs.writeFile(abs, all ? text.split(oldString).join(newString) : text.replace(oldString, () => newString));
  return `Edited ${relOf(root, abs)} (${all ? count : 1} replacement${(all ? count : 1) === 1 ? "" : "s"}).`;
}

async function commandTool(root: string, command: string | null, timeoutMs: number | null): Promise<string> {
  if (!command?.trim()) throw new Error("command is required");
  const timeout = Math.min(600_000, Math.max(1000, timeoutMs ?? 120_000));
  const win = process.platform === "win32";
  const [shell, args] = win ? [process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", command]] : ["/bin/sh", ["-c", command]];
  const result = await new Promise<{ code: number | string | null; out: string; timedOut: boolean }>((resolve) => {
    execFile(
      shell,
      args,
      { cwd: root, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, windowsVerbatimArguments: win },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
        resolve({ code: e ? (e.code ?? null) : 0, out: `${stdout}${stderr ? (stdout ? "\n" : "") + stderr : ""}`, timedOut: Boolean(e?.killed) });
      },
    );
  });
  forgetFiles(root);
  const out = result.out.length > MAX_OUTPUT ? `… (first ${result.out.length - MAX_OUTPUT} characters cut)\n${result.out.slice(-MAX_OUTPUT)}` : result.out;
  const status = result.timedOut ? `Stopped after ${Math.round(timeout / 1000)} s.` : `Exit code ${result.code ?? "?"}.`;
  return `${out.trimEnd()}${out.trim() ? "\n" : ""}${status}`;
}
