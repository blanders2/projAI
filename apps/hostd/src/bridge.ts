import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

/**
 * The bridge: a local socket (a named pipe on Windows) on which the running hostd answers the processes of projAI's
 * Claude plugin on this computer, the hook script (a session's context when it starts) and the MCP server (the
 * projAI tools). hostd passes their questions on to the hub. Newline-delimited JSON: {id, method, params} answered
 * by {id, result} or {id, error}.
 */

export const projaiHome = () => process.env.PROJAI_HOSTD_HOME ?? path.join(os.homedir(), ".projai");

export function bridgePath(): string {
  if (process.env.PROJAI_BRIDGE) return process.env.PROJAI_BRIDGE;
  if (process.platform === "win32") return `\\\\.\\pipe\\projai-hostd-${os.userInfo().username.replace(/[^\w.-]/g, "_")}`;
  return path.join(projaiHome(), "hostd.sock");
}

export type BridgeHandler = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** Listens on the bridge (taking it over from an earlier hostd). Returns a function that stops listening. */
export function serveBridge(handle: BridgeHandler, log: (m: string) => void): () => void {
  const where = bridgePath();
  const server = net.createServer((sock) => {
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("error", () => {});
    sock.on("data", (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let msg: { id?: unknown; method?: unknown; params?: unknown };
        try {
          msg = JSON.parse(line) as typeof msg;
        } catch {
          continue;
        }
        const reply = (body: Record<string, unknown>) => {
          if (!sock.destroyed) sock.write(`${JSON.stringify({ id: msg.id ?? null, ...body })}\n`);
        };
        if (typeof msg.method !== "string") {
          reply({ error: "No method" });
          continue;
        }
        handle(msg.method, (msg.params ?? {}) as Record<string, unknown>).then(
          (result) => reply({ result }),
          (err: unknown) => reply({ error: err instanceof Error ? err.message : String(err) }),
        );
      }
    });
  });
  const listen = (retry: boolean) => {
    server.once("error", (err: NodeJS.ErrnoException) => {
      if (retry && err.code === "EADDRINUSE" && process.platform !== "win32") {
        // A socket file left by a hostd that is gone (or one we take over).
        try {
          fs.unlinkSync(where);
        } catch {
          /* already gone */
        }
        listen(false);
      } else log(`bridge: could not listen on ${where}: ${err.message}`);
    });
    if (process.platform !== "win32") fs.mkdirSync(path.dirname(where), { recursive: true });
    server.listen(where);
  };
  listen(true);
  return () => server.close();
}

/** One request on the bridge (from the plugin's MCP server). Fails if hostd isn't running. */
export function callBridge(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(bridgePath());
    let buf = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("projAI didn't answer in time"))), timeoutMs);
    sock.setEncoding("utf8");
    sock.on("error", () => finish(() => reject(new Error("projAI isn't running on this computer (open projAI, then try again)"))));
    sock.on("connect", () => sock.write(`${JSON.stringify({ id: 1, method, params })}\n`));
    sock.on("data", (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      try {
        const r = JSON.parse(buf.slice(0, nl)) as { result?: unknown; error?: string };
        finish(() => (r.error ? reject(new Error(r.error)) : resolve(r.result)));
      } catch (err) {
        finish(() => reject(err as Error));
      }
    });
  });
}
