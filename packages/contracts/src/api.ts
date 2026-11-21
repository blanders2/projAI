import { z } from "zod";
import { DirListing, GitStatus, Host, Platform, Project, Repo, Snapshot } from "./model.ts";

/**
 * Method tables. Each entry is { params, result } as zod schemas. The server
 * validates params; clients get static types from the same table.
 */
export type MethodTable = Record<string, { params: z.ZodType; result: z.ZodType }>;

const Ok = z.object({ ok: z.literal(true) });

/** Hub <-> UI (web or desktop), over WebSocket. */
export const HubMethods = {
  "state.snapshot": { params: z.object({}), result: Snapshot },

  "hosts.add": {
    params: z.object({
      name: z.string().min(1),
      kind: z.enum(["local", "ssh"]),
      sshTarget: z.string().min(1).nullable(),
    }),
    result: Host,
  },
  "hosts.remove": { params: z.object({ hostId: z.string() }), result: Ok },
  "hosts.connect": { params: z.object({ hostId: z.string() }), result: Ok },
  /** Browse folders on a host. `path: null` starts at the host's home directory. */
  "hosts.listDir": { params: z.object({ hostId: z.string(), path: z.string().nullable() }), result: DirListing },

  "projects.create": { params: z.object({ name: z.string().min(1) }), result: Project },
  "projects.rename": { params: z.object({ projectId: z.string(), name: z.string().min(1) }), result: Project },
  "projects.remove": { params: z.object({ projectId: z.string() }), result: Ok },

  "repos.add": {
    params: z.object({
      projectId: z.string(),
      hostId: z.string(),
      path: z.string().min(1),
      name: z.string().min(1).nullable(),
    }),
    result: Repo,
  },
  "repos.remove": { params: z.object({ repoId: z.string() }), result: Ok },
  "repos.refresh": { params: z.object({ repoId: z.string(), fetch: z.boolean() }), result: Ok },

  "actions.openInEditor": { params: z.object({ repoId: z.string() }), result: z.object({ command: z.string() }) },
  "actions.openInShell": { params: z.object({ repoId: z.string() }), result: z.object({ command: z.string() }) },
} satisfies MethodTable;
export type HubMethods = typeof HubMethods;

/** Hub -> UI push notifications. */
export const HubEvents = {
  snapshot: Snapshot,
} as const;
export type HubEvents = typeof HubEvents;

/** Hub <-> hostd, over the daemon's stdio (locally or through ssh). */
export const HostdMethods = {
  ping: {
    params: z.object({}),
    result: z.object({
      version: z.string(),
      platform: Platform,
      hostname: z.string(),
      nodeVersion: z.string(),
      home: z.string(),
    }),
  },
  "git.status": {
    params: z.object({ path: z.string(), fetch: z.boolean() }),
    result: GitStatus,
  },
  "fs.list": { params: z.object({ path: z.string().nullable() }), result: DirListing },
} satisfies MethodTable;
export type HostdMethods = typeof HostdMethods;

export type ParamsOf<T extends MethodTable, M extends keyof T> = z.input<T[M]["params"]>;
export type ResultOf<T extends MethodTable, M extends keyof T> = z.output<T[M]["result"]>;
