import { spawn, execFile, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HostdMethods, HubFromHostdMethods, RpcPeer, createLineDecoder, type Handlers, type Host } from "@projai/contracts";

export type HostdPeer = RpcPeer<typeof HostdMethods, typeof HubFromHostdMethods>;

/** Resolves a path relative to this module; null when bundled to CJS (no import.meta.url). */
export function besideThisFile(rel: string): string | null {
  try {
    return fileURLToPath(new URL(rel, import.meta.url));
  } catch {
    return null;
  }
}

/** Finds the bundled hostd: next to the built hub, or in the hostd package during dev. */
export function resolveHostdBundle(): string {
  const candidates = [
    process.env.PROJAI_HOSTD_BUNDLE,
    besideThisFile("./hostd.cjs"),
    besideThisFile("../../hostd/dist/hostd.cjs"),
  ].filter((p): p is string => !!p);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error(`hostd bundle not found (run "pnpm --filter @projai/hostd build"). Looked in: ${candidates.join(", ")}`);
  return found;
}

// BatchMode: never prompt for a password; ssh keys or an agent are required.
const SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"];

function run(cmd: string, args: string[], timeoutMs = 60_000, cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, cwd }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stdout ? err.message : "")) });
    });
  });
}

/**
 * Copies hostd to the remote home directory if that exact build is not there
 * yet. Uses relative paths (resolved against the remote home by sshd) so the
 * same commands work on Linux and Windows OpenSSH servers.
 */
async function ensureRemoteHostd(target: string, bundle: string, log: (m: string) => void): Promise<string> {
  const hash = createHash("sha256").update(fs.readFileSync(bundle)).digest("hex").slice(0, 12);
  const remoteFile = `.projai/hostd-${hash}.cjs`;

  const probe = await run("ssh", [...SSH_OPTS, "-T", target, "node", remoteFile, "--version"], 30_000);
  if (probe.code === 0 && probe.stdout.trim()) return remoteFile;

  const nodeCheck = await run("ssh", [...SSH_OPTS, "-T", target, "node", "--version"], 30_000);
  if (nodeCheck.code !== 0) {
    const why = nodeCheck.stderr.trim() || "no output";
    if (/spawn ssh ENOENT/.test(why)) {
      throw new Error("The ssh command is not installed on this computer (or not on PATH). Install the OpenSSH client to reach your other computers.");
    }
    throw new Error(
      /not (found|recognized)/i.test(why)
        ? `Node.js is not on the PATH for non-interactive ssh sessions on ${target}`
        : `ssh ${target} failed: ${why}`,
    );
  }

  log(`uploading hostd to ${target}:${remoteFile}`);
  await run("ssh", [...SSH_OPTS, "-T", target, "mkdir", ".projai"], 30_000); // fails harmlessly if it exists
  // The bundle by its bare name, from its folder: a Windows path's "C:" could be read as a host by scp.
  const copy = await run("scp", ["-q", ...SSH_OPTS, path.basename(bundle), `${target}:${remoteFile}`], 120_000, path.dirname(bundle));
  if (copy.code !== 0) throw new Error(`Could not copy hostd to ${target}: ${copy.stderr.trim()}`);
  return remoteFile;
}

export interface HostConnection {
  peer: HostdPeer;
  close(): void;
  closed: Promise<string>;
}

/** Starts hostd for a host and returns an RPC peer wired to its stdio. */
export async function connectHost(
  host: Host,
  log: (m: string) => void,
  onNotification: (method: string, params: unknown) => void = () => {},
  /** Requests hostd makes of the hub (the agents' work-item tools). */
  handlers: Partial<Handlers<typeof HubFromHostdMethods>> = {},
): Promise<HostConnection> {
  const bundle = resolveHostdBundle();
  let child: ChildProcess;
  if (host.kind === "local") {
    child = spawn(process.execPath, [bundle], {
      stdio: ["pipe", "pipe", "pipe"],
      // When the hub runs inside Electron, execPath is the Electron binary.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      windowsHide: true,
    });
  } else {
    const target = host.sshTarget;
    if (!target) throw new Error("Host has no ssh target");
    const remoteFile = await ensureRemoteHostd(target, bundle, log);
    child = spawn("ssh", [...SSH_OPTS, "-T", target, "node", remoteFile], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  }

  let stderrTail = "";
  const peer: HostdPeer = new RpcPeer({
    send: (msg) => {
      if (!child.stdin?.writable) throw new Error("hostd is not running");
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    },
    onNotification,
    localTable: HubFromHostdMethods,
    handlers,
    timeoutMs: 150_000,
  });

  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", createLineDecoder((m) => void peer.receive(m), (line) => log(`hostd stdout: ${line.slice(0, 200)}`)));
  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-2000);
    for (const line of chunk.split(/\r?\n/)) if (line.trim()) log(line.trim());
  });

  const closed = new Promise<string>((resolve) => {
    const done = (why: string) => {
      peer.failAll(why);
      resolve(why);
    };
    child.on("error", (err) => done(`hostd failed to start: ${err.message}`));
    child.on("exit", (code, signal) => {
      const tail = stderrTail.trim().split(/\r?\n/).filter((l) => !l.startsWith("[hostd]")).slice(-2).join(" ");
      done(`hostd exited (${signal ?? `code ${code}`})${tail ? `: ${tail}` : ""}`);
    });
  });

  return { peer, closed, close: () => child.kill() };
}
