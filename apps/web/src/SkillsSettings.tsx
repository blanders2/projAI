import type { Host, SkillDir, SkillInfo } from "@projai/contracts";
import { FolderOpen, Loader2, Plus, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { FolderPicker } from "./FolderPicker.tsx";
import { call, useHub } from "./hub.ts";
import { hostLabel } from "./repo.tsx";
import { attempt, Button, IconButton, Input } from "./ui.tsx";

/** Stable empty lists for the store selectors. */
const NO_HOSTS: Host[] = [];
const NO_DIRS: SkillDir[] = [];
const select = "h-8 rounded-md border border-line bg-bg px-2 text-[13px] text-fg outline-none focus:border-accent";

type Listed = { hostId: string; path: string; skills: SkillInfo[]; error: string | null };

/**
 * Settings → Skills: folders of agent skills (each skill a folder with a SKILL.md), on any computer, that every
 * session gets, in every project and with every agent.
 */
export function SkillsSettings() {
  const dirs = useHub((s) => s.snapshot?.settings.skillDirs ?? NO_DIRS);
  const hosts = useHub((s) => s.snapshot?.hosts ?? NO_HOSTS);
  const conn = useHub((s) => s.conn);
  const [listed, setListed] = useState<Listed[] | null>(null);
  const [hostId, setHostId] = useState("local");
  const [path, setPath] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const key = JSON.stringify(dirs);
  useEffect(() => {
    if (conn !== "open") return;
    let alive = true;
    setListed(null);
    void call("skills.list", {})
      .then((r) => alive && setListed(r.dirs))
      .catch(() => alive && setListed([]));
    return () => {
      alive = false;
    };
  }, [conn, key]);

  const save = (next: SkillDir[]) => attempt(() => call("settings.update", { skillDirs: next }));
  const add = async () => {
    const p = path.trim();
    if (!p) return;
    if (dirs.some((d) => d.hostId === hostId && d.path === p)) return;
    if (await save([...dirs, { hostId, path: p }])) {
      setPath("");
      setBrowsing(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <section className="rounded-xl border border-line bg-panel p-4">
        <h3 className="text-[13px] font-semibold">Skill directories</h3>
        <p className="mt-0.5 mb-3 text-[12px] text-faint">
          Folders of agent skills (each skill a folder with a SKILL.md), on any computer. Every session gets them, in every project and with
          every agent: projAI copies them to the computer the agent runs on when it starts. Claude Code loads them as skills; Gemini, OpenCode
          and Grok are told what each skill is for and where its SKILL.md is. Your own ~/.claude/skills keep working as before.
        </p>
        {dirs.length === 0 ? (
          <p className="text-[12.5px] text-muted">None yet.</p>
        ) : (
          <div className="overflow-hidden rounded-lg border border-line">
            {dirs.map((d, i) => {
              const info = listed?.find((x) => x.hostId === d.hostId && x.path === d.path);
              return (
                <div key={`${d.hostId}:${d.path}`} className="border-b border-line bg-panel px-3 py-2 last:border-b-0">
                  <div className="flex min-w-0 items-center gap-2">
                    <FolderOpen className="size-3.5 shrink-0 text-faint" />
                    <span className="min-w-0 truncate font-mono text-[12px]">{d.path}</span>
                    <span className="shrink-0 text-[11.5px] text-faint">{hostLabel(hosts.find((h) => h.id === d.hostId))}</span>
                    <IconButton label="Remove" className="ml-auto" onClick={() => void save(dirs.filter((_, j) => j !== i))}>
                      <Trash2 />
                    </IconButton>
                  </div>
                  {!listed ? (
                    <Loader2 className="mt-1 size-3.5 animate-spin text-faint" />
                  ) : info?.error ? (
                    <p className="mt-0.5 text-[11.5px] break-words text-warn">{info.error}</p>
                  ) : info && info.skills.length === 0 ? (
                    <p className="mt-0.5 text-[11.5px] text-warn">No skills here: a skill is a folder with a SKILL.md.</p>
                  ) : (
                    <ul className="mt-1 flex flex-col gap-0.5">
                      {info?.skills.map((s) => (
                        <li key={s.rel || s.name} className="flex min-w-0 items-baseline gap-1.5 text-[12px]">
                          <Sparkles className="size-3 shrink-0 translate-y-0.5 text-accent" />
                          <span className="shrink-0 font-medium">{s.name}</span>
                          <span className="min-w-0 truncate text-faint" title={s.description}>
                            {s.description || "(no description in its SKILL.md)"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
        <h3 className="text-[13px] font-semibold">Add a directory</h3>
        <div className="flex flex-wrap items-center gap-2">
          <select value={hostId} onChange={(e) => setHostId(e.target.value)} className={select}>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {hostLabel(h)}
              </option>
            ))}
          </select>
          <Input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void add()}
            placeholder="~/skills"
            className="min-w-[220px] flex-1 font-mono"
          />
          <Button variant="ghost" onClick={() => setBrowsing(!browsing)}>
            Browse…
          </Button>
          <Button variant="primary" disabled={!path.trim()} onClick={() => void add()}>
            <Plus className="size-3.5" /> Add
          </Button>
        </div>
        {browsing && <FolderPicker hostId={hostId} value={path || null} onChange={(p) => setPath(p ?? "")} mode="folder" />}
      </section>
    </div>
  );
}
