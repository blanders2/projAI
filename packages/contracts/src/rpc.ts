import type { z } from "zod";
import type { MethodTable, ParamsOf, ResultOf } from "./api.ts";

/**
 * A tiny JSON-RPC-style peer that works over any message transport
 * (WebSocket frames, newline-delimited stdio). No runtime dependencies,
 * so it runs in the browser, in Node, and inside hostd.
 *
 * Wire format:
 *   request       { id, method, params }
 *   response      { id, result } | { id, error: { message } }
 *   notification  { method, params }            (no id)
 */
export type WireMessage =
  | { id: number; method: string; params: unknown }
  | { id: number; result: unknown }
  | { id: number; error: { message: string } }
  | { method: string; params: unknown };

export type Handlers<T extends MethodTable> = {
  [M in keyof T]: (params: z.output<T[M]["params"]>) => Promise<ResultOf<T, M>> | ResultOf<T, M>;
};

export class RpcError extends Error {}

export interface RpcPeerOptions<Local extends MethodTable> {
  send: (msg: WireMessage) => void;
  /** Methods this side answers. Params are validated against `localTable`. */
  localTable?: Local;
  handlers?: Partial<Handlers<Local>>;
  onNotification?: (method: string, params: unknown) => void;
  timeoutMs?: number;
}

export class RpcPeer<Remote extends MethodTable, Local extends MethodTable = Record<never, never>> {
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> | undefined }
  >();

  constructor(private readonly opts: RpcPeerOptions<Local>) {}

  /** `timeoutMs: 0` waits forever (e.g. an agent turn). */
  call<M extends keyof Remote & string>(
    method: M,
    params: ParamsOf<Remote, M>,
    options: { timeoutMs?: number } = {},
  ): Promise<ResultOf<Remote, M>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timeoutMs = options.timeoutMs ?? this.opts.timeoutMs ?? 60_000;
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new RpcError(`${method} timed out after ${timeoutMs}ms`));
            }, timeoutMs)
          : undefined;
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        this.opts.send({ id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new RpcError(String(err)));
      }
    });
  }

  notify(method: string, params: unknown): void {
    this.opts.send({ method, params });
  }

  /** Feed one decoded message from the transport. */
  async receive(msg: WireMessage): Promise<void> {
    if ("id" in msg && ("result" in msg || "error" in msg)) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if ("error" in msg) entry.reject(new RpcError(msg.error.message));
      else entry.resolve(msg.result);
      return;
    }
    if ("id" in msg && "method" in msg) {
      const { id, method, params } = msg;
      try {
        const result = await this.dispatch(method, params);
        this.opts.send({ id, result });
      } catch (err) {
        this.opts.send({ id, error: { message: err instanceof Error ? err.message : String(err) } });
      }
      return;
    }
    if ("method" in msg) this.opts.onNotification?.(msg.method, msg.params);
  }

  /** Reject everything in flight, e.g. when the transport closes. */
  failAll(reason: string): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new RpcError(reason));
      this.pending.delete(id);
    }
  }

  private async dispatch(method: string, params: unknown): Promise<unknown> {
    const table = this.opts.localTable;
    const handler = (this.opts.handlers as Record<string, ((p: unknown) => unknown) | undefined> | undefined)?.[method];
    const spec = table?.[method];
    if (!handler || !spec) throw new RpcError(`Unknown method: ${method}`);
    const parsed = spec.params.safeParse(params ?? {});
    if (!parsed.success) throw new RpcError(`Invalid params for ${method}: ${parsed.error.message}`);
    return handler(parsed.data);
  }
}

/** Splits a byte/text stream into newline-delimited JSON messages. */
export function createLineDecoder(onMessage: (msg: WireMessage) => void, onBadLine?: (line: string) => void) {
  let buffer = "";
  return (chunk: string) => {
    // Only the new chunk can hold the next newline: big messages (images) arrive in many chunks.
    if (!chunk.includes("\n")) {
      buffer += chunk;
      return;
    }
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try {
        onMessage(JSON.parse(line) as WireMessage);
      } catch {
        onBadLine?.(line);
      }
    }
  };
}
