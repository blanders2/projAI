import fs from "node:fs";
import path from "node:path";
import { HookEvent, launchArgs, type AgentKind } from "@projai/contracts";
import { projaiHome } from "./bridge.ts";
import { resolveAgentCommand } from "./which.ts";

/**
 * Sessions in the agents' own apps, seen from their computer: the command that opens an agent's CLI, and the hook
 * events projAI's Claude plugin notes in ~/.projai/events (one file per day), passed on to the hub until it has them.
 */

export const eventsDir = () => path.join(projaiHome(), "events");

export function prepareLaunch(o: {
  agent: AgentKind;
  cwd: string;
  sessionId: string | null;
  resume: boolean;
  addDirs: string[];
  rules: string | null;
  prompt?: string | null;
}) {
  const found = resolveAgentCommand(o.agent);
  if (!found.available) throw new Error(`${o.agent} isn't installed on this computer. ${found.hint ?? ""}`.trim());
  return { argv: launchArgs(o.agent, found.command, o) };
}

const KEEP_DAYS = 7;
const BATCH = 200;

/**
 * Reads new hook events and hands them to `deliver` (the hub), oldest first. What was delivered is remembered in
 * .offsets.json, so events written while projAI was closed arrive when it next connects, and none twice.
 */
export class EventPump {
  private busy = false;
  private again = false;
  private watcher: fs.FSWatcher | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private deliver: (events: HookEvent[]) => Promise<void>,
    private log: (m: string) => void,
    private dir = eventsDir(),
  ) {}

  start(intervalMs = 2000) {
    fs.mkdirSync(this.dir, { recursive: true });
    try {
      this.watcher = fs.watch(this.dir, () => this.kick());
      this.watcher.on("error", () => {});
    } catch {
      /* polling only */
    }
    this.timer = setInterval(() => this.kick(), intervalMs);
    this.kick();
  }

  stop() {
    this.watcher?.close();
    if (this.timer) clearInterval(this.timer);
  }

  kick() {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    void this.pump()
      .catch((err: unknown) => this.log(`events: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.busy = false;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  private offsetsFile() {
    return path.join(this.dir, ".offsets.json");
  }

  private readOffsets(): Record<string, number> {
    try {
      return JSON.parse(fs.readFileSync(this.offsetsFile(), "utf8")) as Record<string, number>;
    } catch {
      return {};
    }
  }

  /** Delivers everything new; returns when all of it was taken (or a delivery failed, to retry later). */
  async pump(): Promise<void> {
    const offsets = this.readOffsets();
    const files = fs
      .readdirSync(this.dir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
      .sort();
    for (const file of files) {
      const abs = path.join(this.dir, file);
      for (;;) {
        const from = offsets[file] ?? 0;
        const size = fs.statSync(abs).size;
        if (size <= from) break;
        const fd = fs.openSync(abs, "r");
        const buf = Buffer.alloc(Math.min(size - from, 4 * 1024 * 1024));
        fs.readSync(fd, buf, 0, buf.length, from);
        fs.closeSync(fd);
        // Only whole lines: the hook may be writing the last one right now.
        const end = buf.lastIndexOf(0x0a);
        if (end < 0) break;
        const events: HookEvent[] = [];
        let used = 0;
        for (const line of buf.subarray(0, end + 1).toString("utf8").split("\n")) {
          used += Buffer.byteLength(line) + 1;
          if (line.trim()) {
            try {
              const e = HookEvent.safeParse(JSON.parse(line));
              if (e.success) events.push(e.data);
            } catch {
              /* a broken line is skipped */
            }
          }
          if (events.length >= BATCH) break;
        }
        used = Math.min(used, end + 1);
        if (events.length) await this.deliver(events);
        offsets[file] = from + used;
        fs.writeFileSync(this.offsetsFile(), JSON.stringify(offsets));
      }
    }
    this.prune(files, offsets);
  }

  /** Old day files that were delivered completely. */
  private prune(files: string[], offsets: Record<string, number>) {
    const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
    let changed = false;
    for (const file of files) {
      if (file.slice(0, 10) >= cutoff) continue;
      const abs = path.join(this.dir, file);
      if ((offsets[file] ?? 0) < fs.statSync(abs).size) continue;
      fs.rmSync(abs, { force: true });
      delete offsets[file];
      changed = true;
    }
    if (changed) fs.writeFileSync(this.offsetsFile(), JSON.stringify(offsets));
  }
}
