import type { Readable, Writable } from "node:stream";

/**
 * Minimal JSON-RPC 2.0 over newline-delimited JSON, as ACP uses on stdio.
 * Kept here (instead of the ACP SDK runtime) so hostd stays one small file.
 */

export class JsonRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

type Handler = (method: string, params: unknown) => Promise<unknown> | unknown;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  method: string;
}

export class JsonRpcConnection {
  private nextId = 1;
  private pending = new Map<number | string, Pending>();
  private buffer = "";
  private closed = false;
  onRequest: Handler = (method) => {
    throw new JsonRpcError(-32601, `Method not found: ${method}`);
  };
  onNotification: (method: string, params: unknown) => void = () => {};

  constructor(
    private readonly output: Writable,
    input: Readable,
  ) {
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => this.feed(chunk));
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Agent connection is closed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (!this.closed) this.write({ jsonrpc: "2.0", method, params });
  }

  /** Fails every in-flight request, e.g. when the agent process exits. */
  close(reason: string) {
    this.closed = true;
    for (const [id, p] of this.pending) {
      p.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  private write(msg: unknown) {
    this.output.write(`${JSON.stringify(msg)}\n`);
  }

  private feed(chunk: string) {
    this.buffer += chunk;
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue; // agents sometimes print banners on stdout; ignore non-JSON
      }
      void this.dispatch(msg);
    }
  }

  private async dispatch(msg: Record<string, unknown>) {
    const id = msg.id as number | string | undefined;
    const hasId = id !== undefined && id !== null;
    if (hasId && ("result" in msg || "error" in msg) && !("method" in msg)) {
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (msg.error) {
        const e = msg.error as { code?: number; message?: string; data?: unknown };
        p.reject(new JsonRpcError(e.code ?? -32603, e.message ?? `${p.method} failed`, e.data));
      } else p.resolve(msg.result);
      return;
    }
    if (typeof msg.method !== "string") return;
    if (!hasId) {
      this.onNotification(msg.method, msg.params);
      return;
    }
    try {
      const result = await this.onRequest(msg.method, msg.params);
      this.write({ jsonrpc: "2.0", id, result: result ?? null });
    } catch (err) {
      const code = err instanceof JsonRpcError ? err.code : -32603;
      this.write({ jsonrpc: "2.0", id, error: { code, message: err instanceof Error ? err.message : String(err) } });
    }
  }
}
