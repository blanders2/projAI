import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { FolderPicker } from "./FolderPicker.tsx";
import { call, useHub } from "./hub.ts";
import { hostLabel } from "./repo.tsx";
import { Field, FormDialog, Input } from "./ui.tsx";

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
      description="A project groups repositories, on any of your machines, and the agent sessions that work in them."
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

export function AddRepoDialog({
  projectId,
  open,
  onOpenChange,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const hosts = useHub((s) => s.snapshot?.hosts ?? []);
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
      title="Add repository"
      description="Pick an existing git checkout on any of your machines. Clone it there first if it is not there yet."
      submitLabel="Add repository"
      onSubmit={async () => {
        if (!path) throw new Error("Select a git repository first (the green folders).");
        await call("repos.add", { projectId, hostId, path, name: name || null });
      }}
    >
      <Field label="Machine" hint={hosts.length < 2 ? "Add remote machines under Hosts in the sidebar." : undefined}>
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
        <span className="text-[12px] font-medium text-muted">Repository</span>
        <FolderPicker hostId={hostId} value={path} onChange={setPath} />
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
      title="Add SSH host"
      description={
        <>
          projAI runs your system <code className="font-mono">ssh</code>, so aliases, keys and ProxyJump from{" "}
          <code className="font-mono">~/.ssh/config</code> all work. Key or agent auth is required (no password prompts), and Node.js
          must be on the remote PATH.
        </>
      }
      submitLabel="Add host"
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
