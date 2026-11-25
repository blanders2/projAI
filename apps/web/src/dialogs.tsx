import type { Host } from "@projai/contracts";
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { FolderPicker } from "./FolderPicker.tsx";
import { call, useHub } from "./hub.ts";
import { hostLabel } from "./repo.tsx";
import { Field, FormDialog, Input } from "./ui.tsx";

/** Stable empty list: a new [] on every render would make the hub store re-render forever. */
const NO_HOSTS: Host[] = [];

export function NewProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [name, setName] = useState("");
  const navigate = useNavigate();
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) setName("");
        onOpenChange(o);
      }}
      title="New project"
      description="A project groups repository instances on any of your computers, and the agent sessions that work in them."
      submitLabel="Create project"
      onSubmit={async () => {
        const p = await call("projects.create", { name });
        await navigate({ to: "/projects/$projectId", params: { projectId: p.id } });
      }}
    >
      <Field label="Name">
        <Input autoFocus required value={name} onChange={(e) => setName(e.target.value)} placeholder="projAI" />
      </Field>
    </FormDialog>
  );
}

/** Adds a location to a project: a repository instance (a git checkout) or, with `kind="folder"`, any other folder. */
export function AddRepoDialog({
  projectId,
  open,
  onOpenChange,
  kind = "git",
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  kind?: "git" | "folder";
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
          ? "A folder on any of your computers that isn't a git repository (documents, data, configs). You can open it and run sessions in it."
          : "Pick a git checkout on any of your computers (clone it there first if needed). Another checkout of a repository already in this project, with the same git remote, joins it as one more instance."
      }
      submitLabel={folder ? "Add folder" : "Add instance"}
      onSubmit={async () => {
        if (!path) throw new Error(folder ? "Open the folder to add first." : "Select a git repository first (the green folders).");
        await call("repos.add", { projectId, hostId, path, name: name || null, kind });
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
