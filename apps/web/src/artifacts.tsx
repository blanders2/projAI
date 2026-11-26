import type { Artifact, ArtifactCommand, ArtifactIcon, ArtifactRule, Snapshot } from "@projai/contracts";
import { GitCompare, Activity, CircuitBoard, Cpu, Eye, FileText, Loader2, Plus, RefreshCw, Trash2, Undo2, Upload, X, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { call, useHub } from "./hub.ts";
import { hostLabel } from "./repo.tsx";
import { attempt, Button, cx, Field, FormDialog, IconButton, Input, toast } from "./ui.tsx";

const ICON: Record<ArtifactIcon, LucideIcon> = { schematic: CircuitBoard, pcb: Cpu, simulation: Activity, document: FileText, file: FileText };
const NO_RULES: ArtifactRule[] = [];

/**
 * The project's artifacts (schematics, boards, ...) across all its locations and computers, with preview, open on
 * this computer (via a working copy for other computers), and sending changes back.
 */
export function FilesSection({ projectId, snapshot }: { projectId: string; snapshot: Snapshot }) {
  const local = useHub((s) => s.client?.remote === false);
  const [preview, setPreview] = useState<{ repoId: string; artifact: Artifact } | null>(null);
  const [scanning, setScanning] = useState(false);
  const repos = snapshot.repos.filter((r) => r.projectId === projectId && !r.archived);
  const rows = repos.flatMap((repo) => (snapshot.artifacts.find((a) => a.repoId === repo.id)?.artifacts ?? []).map((artifact) => ({ repo, artifact })));
  const errors = repos.flatMap((repo) => {
    const e = snapshot.artifacts.find((a) => a.repoId === repo.id)?.error;
    return e ? [{ repo, error: e }] : [];
  });
  // Nothing found and nothing went wrong: no section at all (scans run on their own when locations or rules change).
  if (!rows.length && !errors.length) return null;
  return (
    <section className="mt-6">
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-[11.5px] font-semibold tracking-wide text-faint uppercase">Files · {rows.length}</h2>
        <span className="text-[11.5px] text-faint">schematics, boards and other files projAI recognizes (rules in Settings → Files)</span>
        <IconButton
          label="Scan again"
          className="ml-auto"
          disabled={scanning}
          onClick={async () => {
            setScanning(true);
            await Promise.all(repos.map((r) => attempt(() => call("artifacts.rescan", { repoId: r.id }))));
            setScanning(false);
          }}
        >
          {scanning ? <Loader2 className="animate-spin" /> : <RefreshCw />}
        </IconButton>
      </div>
      {errors.map(({ repo, error }) => (
        <p key={repo.id} className="mb-1 text-[12px] text-warn">
          {repo.name}: {error}
        </p>
      ))}
      {rows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line px-4 py-5 text-center text-[12.5px] text-muted">
          No recognized files in this project's repositories and folders yet.
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line">
          {rows.map(({ repo, artifact }) => {
            const rule = snapshot.artifactRules.find((r) => r.id === artifact.ruleId);
            const host = snapshot.hosts.find((h) => h.id === repo.hostId);
            const copy = snapshot.artifactCopies.find((c) => c.repoId === repo.id && c.artifactId === artifact.id);
            const Icon = ICON[rule?.icon ?? "file"];
            return (
              <div key={`${repo.id}:${artifact.id}`} className="flex items-center gap-3 border-b border-line bg-panel px-3 py-2 last:border-b-0">
                <Icon className="size-4 shrink-0 text-faint" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium">{artifact.name}</span>
                    <span className="text-[11.5px] text-muted">{rule?.name ?? artifact.ruleId}</span>
                    {artifact.members.length > 0 && <span className="text-[11.5px] text-faint">+{artifact.members.length} files</span>}
                    {copy && local && (
                      <span className="rounded bg-warn/15 px-1.5 text-[10.5px] text-warn" title={copy.localDir}>
                        local copy
                      </span>
                    )}
                  </div>
                  <div className="truncate text-[11.5px] text-faint">
                    {repo.name} · {hostLabel(host)} · <span className="font-mono">{artifact.path}</span>
                  </div>
                </div>
                {rule?.preview && (
                  <IconButton label="Preview" onClick={() => setPreview({ repoId: repo.id, artifact })}>
                    <Eye />
                  </IconButton>
                )}
                {local && (
                  <Button
                    variant="ghost"
                    title={host?.kind === "local" ? "Open with its app" : "Copies it to this computer and opens the copy"}
                    onClick={() =>
                      void attempt(
                        () => call("artifacts.open", { repoId: repo.id, artifactId: artifact.id }),
                        (r) => (r.copied ? `Opened a local copy: ${r.path}` : `Opened ${r.path}`),
                      )
                    }
                  >
                    Open
                  </Button>
                )}
                {local && copy && (
                  <>
                    <IconButton
                      label="Compare your copy with the original (in your diff tool)"
                      onClick={() => void attempt(() => call("compare.artifactCopy", { repoId: repo.id, artifactId: artifact.id }), (r) => `Opened: ${r.command}`)}
                    >
                      <GitCompare />
                    </IconButton>
                    <IconButton label="Send your changes back to the original" onClick={() => void sendBack(repo.id, artifact.id, hostLabel(host))}>
                      <Upload />
                    </IconButton>
                    <IconButton
                      label="Discard the local copy"
                      onClick={async () => {
                        if (confirm(`Delete the local copy of ${artifact.name}? Changes not sent back are lost.`))
                          await attempt(() => call("artifacts.dropCopy", { repoId: repo.id, artifactId: artifact.id }));
                      }}
                    >
                      <Undo2 />
                    </IconButton>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {preview && <PreviewDialog repoId={preview.repoId} artifact={preview.artifact} onClose={() => setPreview(null)} />}
    </section>
  );
}

async function sendBack(repoId: string, artifactId: string, where: string) {
  const r = await attempt(() => call("artifacts.sendBack", { repoId, artifactId, force: false }));
  if (!r) return;
  if (r.conflicts.length) {
    const ok = confirm(
      `These files changed on ${where} since you copied them:\n\n${r.conflicts.join("\n")}\n\nOverwrite them with your copy anyway?`,
    );
    if (!ok) return;
    const f = await attempt(() => call("artifacts.sendBack", { repoId, artifactId, force: true }));
    if (f) toast(`Sent ${f.written.length} file${f.written.length === 1 ? "" : "s"} back to ${where}`);
    return;
  }
  toast(r.written.length ? `Sent ${r.written.length} file${r.written.length === 1 ? "" : "s"} back to ${where}` : "Nothing changed in the copy");
}

/** Images rendered on the computer that holds the file (e.g. one per schematic sheet). */
function PreviewDialog({ repoId, artifact, onClose }: { repoId: string; artifact: Artifact; onClose: () => void }) {
  const [images, setImages] = useState<{ name: string; url: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState(0);
  useEffect(() => {
    call("artifacts.preview", { repoId, artifactId: artifact.id })
      .then((r) => setImages(r.images))
      .catch((e: Error) => setError(e.message));
  }, [repoId, artifact.id]);
  const img = images?.[current];
  return (
    <div role="dialog" aria-label={`Preview of ${artifact.name}`} className="no-drag fixed inset-0 z-50 flex flex-col bg-black/85 p-3 sm:p-6" onClick={onClose}>
      <div className="mb-2 flex items-center gap-2 text-[12.5px] text-fg" onClick={(e) => e.stopPropagation()}>
        <span className="font-medium">{artifact.name}</span>
        {images && images.length > 1 && (
          <div className="flex flex-wrap gap-1">
            {images.map((im, i) => (
              <button
                key={im.name}
                type="button"
                onClick={() => setCurrent(i)}
                className={cx("rounded px-2 py-0.5 text-[11.5px]", i === current ? "bg-fg text-bg" : "bg-raised text-muted hover:text-fg")}
              >
                {im.name.replace(/\.(svg|png|jpe?g)$/i, "")}
              </button>
            ))}
          </div>
        )}
        <button type="button" onClick={onClose} className="ml-auto rounded p-1 text-muted hover:text-fg" aria-label="Close">
          <X className="size-4" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-lg bg-white" onClick={(e) => e.stopPropagation()}>
        {error ? (
          <p className="p-6 text-[13px] text-red-700">{error}</p>
        ) : !img ? (
          <p className="flex items-center gap-2 p-6 text-[13px] text-neutral-600">
            <Loader2 className="size-4 animate-spin" /> Rendering on the computer that holds it…
          </p>
        ) : (
          <img src={img.url} alt={img.name} className="max-h-full max-w-full object-contain" />
        )}
      </div>
    </div>
  );
}

// ---- Settings → Files ----------------------------------------------------------------------

const words = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
/** "kicad-cli sch export svg --output {out} {file}": arguments split on spaces; "quoted text" keeps spaces. */
const argv = (s: string) => [...s.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!);
const showArgv = (a: string[]) => a.map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(" ");

/** Which files projAI recognizes: built-in rules (on or off) and your own. */
export function ArtifactRulesSettings() {
  const rules = useHub((s) => s.snapshot?.artifactRules ?? NO_RULES);
  const remote = useHub((s) => s.client?.remote ?? true);
  const [editing, setEditing] = useState<ArtifactRule | "new" | null>(null);
  const custom = rules.filter((r) => !r.builtin);
  const save = (nextCustom: ArtifactRule[], disabled: string[]) => attempt(() => call("artifacts.setRules", { custom: nextCustom, disabled }));
  const disabled = rules.filter((r) => r.builtin && !r.enabled).map((r) => r.id);
  const describeCmd = (c: ArtifactCommand | null) => (c ? showArgv(c.command) : null);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[12.5px] text-muted">
        projAI looks for these in every repository instance and folder, on the computer that holds them, and lists them under Files on the project
        page. Previews and exports run the tool on that computer (e.g. KiCad's kicad-cli), so it has to be installed there.
      </p>
      <div className="overflow-hidden rounded-lg border border-line">
        {rules.map((r) => {
          const Icon = ICON[r.icon];
          return (
            <div key={r.id} className="flex items-start gap-3 border-b border-line bg-panel px-3 py-2 last:border-b-0">
              <Icon className="mt-0.5 size-4 shrink-0 text-faint" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className={cx("font-medium", !r.enabled && "text-faint")}>{r.name}</span>
                  {!r.builtin && <span className="rounded bg-raised px-1.5 text-[10.5px] text-muted">yours</span>}
                </div>
                <div className="font-mono text-[11px] break-all text-faint">
                  {r.patterns.join(", ")}
                  {r.magic ? ` · contains "${r.magic}"` : ""}
                </div>
                {(r.preview || r.agentText) && (
                  <div className="text-[11px] text-faint">
                    {r.preview ? `Preview: ${describeCmd(r.preview)}` : ""}
                    {r.preview && r.agentText ? " · " : ""}
                    {r.agentText ? "For agents: exported text" : ""}
                  </div>
                )}
              </div>
              {!remote &&
                (r.builtin ? (
                  <label className="flex items-center gap-1.5 text-[12px] text-muted">
                    <input type="checkbox" checked={r.enabled} onChange={(e) => void save(custom, e.target.checked ? disabled.filter((d) => d !== r.id) : [...disabled, r.id])} />
                    On
                  </label>
                ) : (
                  <>
                    <Button variant="ghost" onClick={() => setEditing(r)}>
                      Edit
                    </Button>
                    <IconButton label="Delete rule" onClick={() => void save(custom.filter((c) => c.id !== r.id), disabled)}>
                      <Trash2 />
                    </IconButton>
                  </>
                ))}
            </div>
          );
        })}
      </div>
      {remote ? (
        <p className="text-[12.5px] text-muted">Rules can be changed on the computer running projAI.</p>
      ) : (
        <div>
          <Button onClick={() => setEditing("new")}>
            <Plus className="size-3.5" /> Add a rule
          </Button>
        </div>
      )}
      {editing && (
        <RuleDialog
          rule={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSave={async (r) => {
            const next = editing === "new" ? [...custom, r] : custom.map((c) => (c.id === (editing as ArtifactRule).id ? r : c));
            if (!(await save(next, disabled))) throw new Error("Not saved");
          }}
        />
      )}
    </div>
  );
}

function RuleDialog({ rule, onClose, onSave }: { rule: ArtifactRule | null; onClose: () => void; onSave: (r: ArtifactRule) => Promise<void> }) {
  const [name, setName] = useState(rule?.name ?? "");
  const [icon, setIcon] = useState<ArtifactIcon>(rule?.icon ?? "document");
  const [patterns, setPatterns] = useState(rule?.patterns.join(", ") ?? "");
  const [members, setMembers] = useState(rule?.members.join(", ") ?? "");
  const [magic, setMagic] = useState(rule?.magic ?? "");
  const [preview, setPreview] = useState(rule?.preview ? showArgv(rule.preview.command) : "");
  const [openWith, setOpenWith] = useState(rule?.openWith ? showArgv(rule.openWith) : "");
  return (
    <FormDialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={rule ? `Edit ${rule.name}` : "Add a rule"}
      description="Which files to recognize, and optionally how to preview and open them."
      submitLabel="Save"
      onSubmit={async () => {
        if (!name.trim()) throw new Error("Give it a name.");
        if (!words(patterns).length) throw new Error("Give at least one pattern, e.g. **/*.pdf");
        await onSave({
          id: rule?.id ?? `custom-${name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36)}`,
          name: name.trim(),
          icon,
          patterns: words(patterns),
          members: words(members),
          magic: magic.trim() || null,
          preview: preview.trim() ? { command: argv(preview), target: null } : null,
          agentText: rule?.agentText ?? null,
          openWith: openWith.trim() ? argv(openWith) : null,
          builtin: false,
          enabled: true,
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <Field label="Name">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Datasheets" />
        </Field>
        <Field label="Kind">
          <select value={icon} onChange={(e) => setIcon(e.target.value as ArtifactIcon)} className="h-8 rounded-md border border-line bg-bg px-2 text-[13px] text-fg">
            {(["schematic", "pcb", "simulation", "document", "file"] as const).map((k) => (
              <option key={k} value={k}>
                {k === "pcb" ? "PCB" : k[0]!.toUpperCase() + k.slice(1)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Files" hint="Patterns, comma-separated: **/*.pdf, docs/**/*.step. Matched against paths in the location, ignoring case.">
        <Input value={patterns} onChange={(e) => setPatterns(e.target.value)} className="font-mono" placeholder="**/*.pdf" />
      </Field>
      <Field label="Belonging files" hint="Optional: files in the same folder that are part of it, e.g. *.sch, *.brd.">
        <Input value={members} onChange={(e) => setMembers(e.target.value)} className="font-mono" />
      </Field>
      <Field label="Must contain" hint="Optional: text near the start of the file, to tell it apart from others with the same extension.">
        <Input value={magic} onChange={(e) => setMagic(e.target.value)} className="font-mono" />
      </Field>
      <Field label="Preview command" hint="Optional, run on the computer that holds the file; it must write SVG or PNG images into {out}. Placeholders: {file} {dir} {stem} {out}.">
        <Input value={preview} onChange={(e) => setPreview(e.target.value)} className="font-mono" placeholder="mytool export --svg {out} {file}" />
      </Field>
      <Field label="Open with" hint="Optional command on this computer; {file} is the file. Empty: your system's default app.">
        <Input value={openWith} onChange={(e) => setOpenWith(e.target.value)} className="font-mono" placeholder="kicad {file}" />
      </Field>
    </FormDialog>
  );
}
