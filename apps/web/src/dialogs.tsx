import type { Host, Repo, TrackerAccount, TrackerSource } from "@projai/contracts";
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { FolderPicker } from "./FolderPicker.tsx";
import { call, useHub } from "./hub.ts";
import { hostLabel } from "./repo.tsx";
import { SourcePicker } from "./trackers.tsx";
import { cx, Field, FormDialog, Input } from "./ui.tsx";

/** Stable empty list: a new [] on every render would make the hub store re-render forever. */
const NO_HOSTS: Host[] = [];
const NO_ACCOUNTS: TrackerAccount[] = [];

/**
 * A custom project (you name it), or a tracker project: created from a GitHub repository / Projects board or a
 * Plan.io project, named after it and following its renames.
 */
export function NewProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"custom" | "tracker">("custom");
  const accounts = useHub((s) => s.snapshot?.trackerAccounts ?? NO_ACCOUNTS);
  const [accountId, setAccountId] = useState("");
  const [source, setSource] = useState<TrackerSource | null>(null);
  const navigate = useNavigate();
  useEffect(() => {
    if (open) setAccountId((a) => a || accounts[0]?.id || "");
  }, [open, accounts.length]);
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setName("");
          setSource(null);
        }
        onOpenChange(o);
      }}
      wide={mode === "tracker"}
      title="New project"
      description="A project groups repository instances and folders on any of your computers, and the agent sessions that work in them."
      submitLabel="Create project"
      onSubmit={async () => {
        if (mode === "tracker" && !source) throw new Error("Pick a repository, board or project.");
        const p = mode === "custom" ? await call("projects.create", { name }) : await call("projects.createFromTracker", { accountId, source: source! });
        await navigate({ to: "/projects/$projectId", params: { projectId: p.id } });
      }}
    >
      <div className="flex gap-2">
        {(["custom", "tracker"] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            className={cx("rounded-md border px-3 py-1.5 text-[12.5px]", mode === m ? "border-accent bg-accent/10" : "border-line hover:border-faint")}
          >
            {m === "custom" ? "Custom" : "From GitHub / Plan.io"}
          </button>
        ))}
      </div>
      {mode === "custom" ? (
        <Field label="Name">
          <Input autoFocus required value={name} onChange={(e) => setName(e.target.value)} placeholder="projAI" />
        </Field>
      ) : (
        <>
          <SourcePicker accountId={accountId} onAccount={setAccountId} value={source} onChange={setSource} />
          <p className="text-[11.5px] text-faint">
            The project is named after it{source ? ` ("${source.name}")` : ""} and follows renames on the tracker. Only the ones you pick appear in projAI.
          </p>
        </>
      )}
    </FormDialog>
  );
}

/** Adds a location to a project: a repository instance (a checkout; the hub detects its version control) or, with `kind="folder"`, any other folder. */
export function AddRepoDialog({
  projectId,
  open,
  onOpenChange,
  kind = "instance",
  onAdded,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  kind?: "instance" | "folder";
  /** Called with the new location (e.g. to tick it in a session's Locations dialog). */
  onAdded?: (repo: Repo) => void;
}) {
  const folder = kind === "folder";
  const hosts = useHub((s) => s.snapshot?.hosts ?? NO_HOSTS);
  const [hostId, setHostId] = useState("local");
  const [path, setPath] = useState<string | null>(null);
  const [name, setName] = useState("");
  const defaultName = path?.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setPath(null);
          setName("");
        }
        onOpenChange(o);
      }}
      wide
      title={folder ? "Add folder" : "Add repository instance"}
      description={
        folder
          ? "A folder on any of your computers that isn't a git or SVN checkout (documents, data, configs). You can open it and run sessions in it."
          : "Pick a git or SVN checkout on any of your computers (clone or check it out there first). Another checkout of a repository already in this project (git: the same remote; SVN: the same repository) joins it as one more instance."
      }
      submitLabel={folder ? "Add folder" : "Add instance"}
      onSubmit={async () => {
        if (!path) throw new Error(folder ? "Open the folder to add first." : "Select a checkout first (the green folders).");
        const repo = await call("repos.add", { projectId, hostId, path, name: name || null, kind });
        onAdded?.(repo);
      }}
    >
      <Field label="Computer" hint={hosts.length < 2 ? "Add other computers under Computers in the sidebar." : undefined}>
        <select
          value={hostId}
          onChange={(e) => setHostId(e.target.value)}
          className="h-8 w-full rounded-md border border-line bg-bg px-2 text-[13px] text-fg outline-none focus:border-accent"
        >
          {hosts.map((h) => (
            <option key={h.id} value={h.id}>
              {hostLabel(h)}
              {h.sshTarget ? ` (${h.sshTarget})` : ""}
            </option>
          ))}
        </select>
      </Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-[12px] font-medium text-muted">Folder</span>
        <FolderPicker hostId={hostId} value={path} onChange={setPath} mode={kind} />
      </div>
      <Field label="Display name" hint="Optional.">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={defaultName || "Defaults to the folder name"} />
      </Field>
    </FormDialog>
  );
}

export function AddHostDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setName("");
          setTarget("");
        }
        onOpenChange(o);
      }}
      title="Add a computer over SSH"
      description={
        <>
          projAI runs your system <code className="font-mono">ssh</code>, so aliases, keys and ProxyJump from{" "}
          <code className="font-mono">~/.ssh/config</code> all work. Key or agent auth is required (no password prompts), and Node.js
          must be on the remote PATH.
        </>
      }
      submitLabel="Add computer"
      onSubmit={async () => {
        await call("hosts.add", { name: name || target, kind: "ssh", sshTarget: target });
      }}
    >
      <Field label="SSH target" hint="An alias from ~/.ssh/config, or user@hostname">
        <Input autoFocus required value={target} onChange={(e) => setTarget(e.target.value)} placeholder="me@build-box" className="font-mono" />
      </Field>
      <Field label="Display name" hint="Optional.">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Build box" />
      </Field>
    </FormDialog>
  );
}
