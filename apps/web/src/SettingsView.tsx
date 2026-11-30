import type { Host, IntegrationStatus } from "@projai/contracts";
import { AGENT_KINDS, AGENTS, DIFF_TOOLS, diffPresetOf, parseCommandOverride, terminalPresetOf, TERMINALS, terminalsFor, type AgentAvailability, type AgentKind, type HubSettings } from "@projai/contracts";
import { Link, useParams } from "@tanstack/react-router";
import { Bell, Bot, CircuitBoard, ClipboardList, Loader2, Server, ScrollText, SlidersHorizontal, Smartphone, Sparkles, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { call, useHub } from "./hub.ts";
import { NotificationsSettings } from "./NotificationsControl.tsx";
import { hostLabel } from "./repo.tsx";
import { RemoteSettings } from "./RemoteView.tsx";
import { AgentBadge } from "./session/meta.tsx";
import { attempt, cx, Input, MenuButton, toast } from "./ui.tsx";
import { TrackersSettings } from "./trackers.tsx";
import { ArtifactRulesSettings } from "./artifacts.tsx";
import { ComputersSettings } from "./views.tsx";
import { SkillsSettings } from "./SkillsSettings.tsx";
import { LogsSettings } from "./worktrees.tsx";
import { InstallAgentButton } from "./agentInstall.tsx";

/** Stable empty list: a new [] on every render would make the hub store re-render forever. */
const NO_HOSTS: Host[] = [];

type Section = { id: string; label: string; icon: LucideIcon; render: () => ReactNode; localOnly?: boolean };

const SECTIONS: Section[] = [
  { id: "general", label: "General", icon: SlidersHorizontal, render: () => <GeneralSettings /> },
  { id: "notifications", label: "Notifications", icon: Bell, render: () => <NotificationsSettings /> },
  { id: "computers", label: "Computers", icon: Server, render: () => <ComputersSettings /> },
  { id: "agents", label: "Agents", icon: Bot, render: () => <AgentsSettings /> },
  { id: "trackers", label: "Trackers", icon: ClipboardList, render: () => <TrackersSettings /> },
  { id: "files", label: "Files", icon: CircuitBoard, render: () => <ArtifactRulesSettings /> },
  { id: "skills", label: "Skills", icon: Sparkles, render: () => <SkillsSettings /> },
  { id: "logs", label: "Logs", icon: ScrollText, render: () => <LogsSettings /> },
  // Managing remote access from a paired phone isn't allowed (LOCAL_ONLY_METHODS).
  { id: "remote", label: "Remote access", icon: Smartphone, render: () => <RemoteSettings />, localOnly: true },
];

/** Settings: one page with a section list (a row of tabs on phones). */
export function SettingsView() {
  const { section } = useParams({ strict: false }) as { section?: string };
  const remote = useHub((s) => s.client?.remote ?? true);
  const sections = SECTIONS.filter((s) => !s.localOnly || !remote);
  const current = sections.find((s) => s.id === section) ?? sections[0]!;
  return (
    <div className="flex h-full flex-col">
      <header className="titlebar titlebar-trailing flex h-11 shrink-0 items-center gap-2 border-b border-line px-5">
        <MenuButton />
        <h1 className="text-[14px] font-semibold">Settings</h1>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-line p-2 md:w-[200px] md:flex-col md:border-r md:border-b-0">
          {sections.map((s) => (
            <Link
              key={s.id}
              to="/settings/$section"
              params={{ section: s.id }}
              className={cx(
                "flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-[12.5px] whitespace-nowrap",
                s.id === current.id ? "bg-raised text-fg" : "text-muted hover:bg-raised hover:text-fg",
              )}
            >
              <s.icon className="size-3.5" />
              {s.label}
            </Link>
          ))}
        </nav>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[760px] p-5">
            <h2 className="mb-4 text-[15px] font-semibold">{current.label}</h2>
            {current.render()}
          </div>
        </div>
      </div>
    </div>
  );
}

function Card({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-panel p-4">
      <h3 className="text-[13px] font-semibold">{title}</h3>
      {hint && <p className="mt-0.5 text-[12px] text-faint">{hint}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

const save = (patch: Partial<Omit<HubSettings, "notify">>) => void attempt(() => call("settings.update", patch));
const select = "h-8 rounded-md border border-line bg-bg px-2 text-[13px] text-fg outline-none focus:border-accent";

function WorktreeRootSetting({ value }: { value: string | null }) {
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  const commit = () => {
    const v = text.trim();
    if ((v || null) !== value) save({ worktreeRoot: v || null });
  };
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        placeholder="Next to each instance"
        className="max-w-[420px] font-mono"
      />
      <p className="text-[12px] text-faint">
        Empty: next to the instance, as <code className="font-mono">{"<instance>.worktrees/<branch>"}</code>. A folder (e.g. ~/worktrees): as{" "}
        <code className="font-mono">{"<folder>/<project>/<branch>/<instance>"}</code>, "~" being that computer's home.
      </p>
    </div>
  );
}

function DiffToolSetting({ value }: { value: string[] | null }) {
  const conn = useHub((s) => s.conn);
  const remote = useHub((s) => s.client?.remote ?? true);
  const [installed, setInstalled] = useState<string[] | null>(null);
  const preset = diffPresetOf(value);
  const [custom, setCustom] = useState(value && !preset ? value.join(" ") : "");
  useEffect(() => {
    if (conn !== "open") return;
    void call("compare.tools", {})
      .then((r) => setInstalled(r.installed))
      .catch(() => setInstalled([]));
  }, [conn]);
  const choice = value === null ? "auto" : preset ? preset.id : "custom";
  const first = DIFF_TOOLS.find((t) => installed?.includes(t.id));
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      <select
        value={choice}
        disabled={remote}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "auto") save({ diffTool: null });
          else if (v !== "custom") save({ diffTool: DIFF_TOOLS.find((t) => t.id === v)!.command });
          else setCustom(custom || "mytool {left} {right}");
        }}
        className={select}
      >
        <option value="auto">Automatic{installed ? (first ? ` (${first.label})` : " (none found)") : ""}</option>
        {DIFF_TOOLS.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
            {installed && !installed.includes(t.id) ? " (not found)" : ""}
            {t.folders ? "" : " (files only)"}
          </option>
        ))}
        <option value="custom">Your own command…</option>
      </select>
      {(choice === "custom" || (custom && choice !== "auto" && !preset)) && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="mytool {left} {right}"
            className="min-w-[260px] flex-1 font-mono"
          />
          <button
            type="button"
            className="rounded-md border border-line px-2.5 py-1 text-[12.5px] hover:border-faint"
            onClick={() => {
              const cmd = parseCommandOverride(custom);
              if (cmd && cmd.some((a) => a.includes("{left}")) && cmd.some((a) => a.includes("{right}"))) save({ diffTool: cmd });
              else toast("The command needs {left} and {right}", "error");
            }}
          >
            Save
          </button>
        </div>
      )}
      <p className="text-[12px] text-faint">
        Placeholders: <code className="font-mono">{"{left} {right} {leftLabel} {rightLabel}"}</code>. Files on other computers are copied here first;
        changes to those copies aren't sent back.
      </p>
    </div>
  );
}

const INTEGRATION_STATE: Record<IntegrationStatus["state"], string> = {
  installed: "Installed",
  outdated: "Out of date",
  missing: "Not installed",
  "no-claude": "Claude Code isn't installed there",
  error: "Couldn't check",
};

/** The plugin's switch, and how it stands on each computer (install, update or remove it there). */
function ClaudeIntegrationSetting({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const hosts = useHub((s) => s.snapshot?.hosts ?? NO_HOSTS);
  const remote = useHub((s) => s.client?.remote ?? true);
  const [status, setStatus] = useState<Record<string, IntegrationStatus> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = () =>
    call("integration.status", {})
      .then((r) => setStatus(Object.fromEntries(r.hosts.map((h) => [h.hostId, h.status]))))
      .catch(() => setStatus({}));
  useEffect(() => {
    void refresh();
  }, [hosts.length, on]);
  const act = async (hostId: string, what: "install" | "remove") => {
    setBusy(hostId);
    const r = await attempt(() => call(what === "install" ? "integration.install" : "integration.remove", { hostId }));
    if (r) setStatus((s) => ({ ...s, [hostId]: r }));
    setBusy(null);
  };
  return (
    <div className="flex flex-col gap-3 text-[13px]">
      <label className="flex cursor-pointer items-center gap-2.5">
        <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
        Keep it installed on every computer (turning this off removes it)
      </label>
      <div className="flex flex-col divide-y divide-line rounded-lg border border-line">
        {hosts.map((h) => {
          const s = status?.[h.id];
          return (
            <div key={h.id} className="flex items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 truncate">{hostLabel(h)}</span>
              <span className={cx("text-[12px]", s?.state === "installed" ? "text-ok" : s?.state === "error" || s?.state === "outdated" ? "text-warn" : "text-faint")} title={s?.error ?? s?.version ?? undefined}>
                {s ? INTEGRATION_STATE[s.state] : "…"}
              </span>
              {!remote && s && s.state !== "no-claude" && s.error !== "Not connected" && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void act(h.id, s.state === "installed" ? "remove" : "install")}
                  className="text-[12px] text-accent hover:underline disabled:opacity-50"
                >
                  {busy === h.id ? <Loader2 className="size-3.5 animate-spin" /> : s.state === "installed" ? "Remove" : s.state === "missing" ? "Install" : "Update"}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The terminal "Open in shell" uses on this computer: automatic (first found), a preset, or your own command. */
function TerminalSetting({ value }: { value: string[] | null }) {
  const conn = useHub((s) => s.conn);
  const remote = useHub((s) => s.client?.remote ?? true);
  const [tools, setTools] = useState<{ installed: string[]; platform: string } | null>(null);
  const preset = terminalPresetOf(value);
  const [custom, setCustom] = useState(value && !preset ? value.join(" ") : "");
  useEffect(() => {
    if (conn !== "open") return;
    void call("terminal.tools", {})
      .then(setTools)
      .catch(() => setTools(null));
  }, [conn]);
  const choice = value === null ? "auto" : preset ? preset.id : "custom";
  const offered = tools ? terminalsFor(tools.platform) : TERMINALS;
  const first = offered.find((t) => tools?.installed.includes(t.id));
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      <select
        value={choice}
        disabled={remote}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "auto") save({ terminal: null });
          else if (v !== "custom") save({ terminal: TERMINALS.find((t) => t.id === v)!.command });
          else setCustom(custom || "myterm --cwd {cwd} -e {command}");
        }}
        className={select}
      >
        <option value="auto">Automatic{tools ? (first ? ` (${first.label})` : " (none found)") : ""}</option>
        {offered.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
            {tools && !tools.installed.includes(t.id) ? " (not found)" : ""}
          </option>
        ))}
        <option value="custom">Your own command…</option>
      </select>
      {(choice === "custom" || (custom && choice !== "auto" && !preset)) && (
        <div className="flex flex-wrap items-center gap-2">
          <Input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="myterm --cwd {cwd} -e {command}" className="min-w-[260px] flex-1 font-mono" />
          <button
            type="button"
            className="rounded-md border border-line px-2.5 py-1 text-[12.5px] hover:border-faint"
            onClick={() => {
              const cmd = parseCommandOverride(custom);
              if (cmd && cmd.includes("{command}")) save({ terminal: cmd });
              else toast("The command needs {command} (as its own word)", "error");
            }}
          >
            Save
          </button>
        </div>
      )}
      <p className="text-[12px] text-faint">
        Placeholders: <code className="font-mono">{"{cwd} {title} {command}"}</code>. For this computer's folders there is no command: {"{command}"} and a{" "}
        <code className="font-mono">-e</code> or <code className="font-mono">--</code> before it are left out. Other computers open with{" "}
        <code className="font-mono">ssh</code>.
      </p>
    </div>
  );
}

function GeneralSettings() {
  const settings = useHub((s) => s.snapshot?.settings);
  const conn = useHub((s) => s.conn);
  const [info, setInfo] = useState<{ version: string; dataDir: string; background: boolean; platform: string } | null>(null);
  useEffect(() => {
    if (conn !== "open") return;
    void call("hub.info", {})
      .then(setInfo)
      .catch(() => {});
  }, [conn]);
  if (!settings) return null;
  return (
    <div className="flex flex-col gap-5">
      <Card title="New sessions" hint="The agent picked first in the New session dialog, when it's installed on that computer.">
        <select value={settings.defaultAgent ?? ""} onChange={(e) => save({ defaultAgent: (e.target.value || null) as AgentKind | null })} className={select}>
          <option value="">First one installed</option>
          {AGENT_KINDS.map((k) => (
            <option key={k} value={k}>
              {AGENTS[k].label}
            </option>
          ))}
        </select>
      </Card>

      <Card
        title="Diff tool"
        hint="Compare opens two files or folders in it, on this computer: a session's changes, two instances of a repository, or a file's local copy against the original."
      >
        <DiffToolSetting value={settings.diffTool} />
      </Card>

      <Card title="Terminal" hint={'"Open in shell" opens it on this computer: in the folder, or connected over ssh for other computers.'}>
        <TerminalSetting value={settings.terminal} />
      </Card>

      <Card
        title="Claude sessions"
        hint="Sessions run in Claude's own app, which reaches folders on other Linux and macOS computers over its own SSH connection. Windows computers open in the terminal (over ssh), and so do Grok, Gemini and OpenCode."
      >
        <select value={settings.claudeOpenIn} onChange={(e) => save({ claudeOpenIn: e.target.value as "app" | "terminal" })} className={select}>
          <option value="app">Open in Claude's desktop app</option>
          <option value="terminal">Open the claude CLI in my terminal</option>
        </select>
      </Card>

      <Card
        title="projAI's Claude plugin"
        hint="Installed for Claude Code on every connected computer: your shared skills, the projAI tools (issues, other locations), and hooks that tell projAI what each session is doing (status, notifications, time). It applies to every Claude session there, and stays quiet in folders that aren't in a project."
      >
        <ClaudeIntegrationSetting on={settings.claudeIntegration} onChange={(v) => save({ claudeIntegration: v })} />
      </Card>

      <Card title="Sessions from an issue" hint="How a session started from an issue begins; you can change it each time in the New session dialog.">
        <select value={settings.workItemStart} onChange={(e) => save({ workItemStart: e.target.value as "plan" | "work" | "none" })} className={select}>
          <option value="plan">Research, triage and plan first (no changes until you approve)</option>
          <option value="work">Start working right away</option>
          <option value="none">Don't send anything: wait for my first message</option>
        </select>
      </Card>

      <Card title="Worktrees" hint="Where projAI makes git worktrees (for a session or an issue), on the computer that holds the instance.">
        <WorktreeRootSetting value={settings.worktreeRoot} />
      </Card>

      <Card title="Repository status" hint="How often projAI checks each repository instance, on every computer.">
        <div className="flex flex-col gap-2.5 text-[13px]">
          <label className="flex flex-wrap items-center gap-2">
            <span className="w-44 text-muted">Check git status every</span>
            <select value={settings.statusIntervalSec} onChange={(e) => save({ statusIntervalSec: Number(e.target.value) })} className={select}>
              {[10, 15, 30, 60, 120, 300, 600].map((n) => (
                <option key={n} value={n}>
                  {n < 60 ? `${n} seconds` : `${n / 60} minute${n === 60 ? "" : "s"}`}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-wrap items-center gap-2">
            <span className="w-44 text-muted">Fetch from the remote every</span>
            <select value={settings.fetchIntervalMin} onChange={(e) => save({ fetchIntervalMin: Number(e.target.value) })} className={select}>
              {[0, 1, 5, 15, 30, 60].map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? "Never (only when I refresh)" : `${n} minute${n === 1 ? "" : "s"}`}
                </option>
              ))}
            </select>
          </label>
          <p className="text-[12px] text-faint">Fetching keeps "behind" counts current; it only downloads, never changes your files.</p>
        </div>
      </Card>

      <Card title="About">
        {!info ? (
          <Loader2 className="size-4 animate-spin text-faint" />
        ) : (
          <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12.5px]">
            <span className="text-faint">Version</span>
            <span>projAI {info.version}</span>
            <span className="text-faint">Runs as</span>
            <span>{info.background ? "Background service" : "Part of this window"}</span>
            <span className="text-faint">Data</span>
            <span className="font-mono break-all">{info.dataDir}</span>
          </div>
        )}
      </Card>
    </div>
  );
}

/** Which agent CLIs each computer has, and how to install the missing ones. */
function AgentsSettings() {
  const hosts = useHub((s) => s.snapshot?.hosts ?? NO_HOSTS);
  const [hostId, setHostId] = useState("local");
  const [agents, setAgents] = useState<AgentAvailability[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const conn = useHub((s) => s.conn);
  useEffect(() => {
    if (conn !== "open") return;
    let alive = true;
    setAgents(null);
    setError(null);
    call("agents.detect", { hostId })
      .then((r) => alive && setAgents(r.agents))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [hostId, conn]);
  return (
    <div className="flex flex-col gap-4">
      <label className="flex items-center gap-2 text-[13px]">
        <span className="text-muted">Computer</span>
        <select value={hostId} onChange={(e) => setHostId(e.target.value)} className={select}>
          {hosts.map((h) => (
            <option key={h.id} value={h.id}>
              {hostLabel(h)}
            </option>
          ))}
        </select>
      </label>
      {error && <p className="text-[12.5px] text-bad">{error}</p>}
      {!agents && !error && <Loader2 className="size-4 animate-spin text-faint" />}
      {agents && (
        <div className="overflow-hidden rounded-lg border border-line">
          {agents.map((a) => (
            <div key={a.kind} className="flex items-start gap-3 border-b border-line bg-panel px-3 py-2.5 last:border-b-0">
              <AgentBadge agent={a.kind} className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{AGENTS[a.kind].label}</span>
                  <span className={cx("text-[11.5px]", a.available ? "text-ok" : "text-faint")}>{a.available ? "Installed" : "Not installed"}</span>
                </div>
                <div className="mt-0.5 font-mono text-[11.5px] break-all text-faint">{a.command.join(" ")}</div>
                {!a.available && a.hint && <div className="mt-0.5 text-[12px] text-muted">{a.hint}</div>}
                {!a.available && (
                  <InstallAgentButton
                    className="mt-1.5"
                    hostId={hostId}
                    hostName={hostLabel(hosts.find((h) => h.id === hostId))}
                    kind={a.kind}
                    onInstalled={setAgents}
                  />
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="text-[12px] text-faint">
        To use a different command on a computer, set <code className="font-mono">PROJAI_AGENT_GEMINI</code> (or _CLAUDE, _OPENCODE, _GROK) in the
        environment projAI runs with there.
      </p>
    </div>
  );
}
