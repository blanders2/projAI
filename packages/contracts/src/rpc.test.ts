import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createLineDecoder, RpcPeer, type WireMessage } from "./rpc.ts";

const Table = {
  add: { params: z.object({ a: z.number(), b: z.number() }), result: z.number() },
  fail: { params: z.object({}), result: z.never() },
};

function pair() {
  let b!: RpcPeer<Record<never, never>, typeof Table>;
  const notes: unknown[] = [];
  const a = new RpcPeer<typeof Table>({
    send: (m) => queueMicrotask(() => void b.receive(structuredClone(m))),
    onNotification: (method, params) => notes.push([method, params]),
  });
  b = new RpcPeer<Record<never, never>, typeof Table>({
    send: (m) => queueMicrotask(() => void a.receive(structuredClone(m))),
    localTable: Table,
    handlers: {
      add: ({ a, b }) => a + b,
      fail: () => {
        throw new Error("nope");
      },
    },
  });
  return { a, b, notes };
}

describe("RpcPeer", () => {
  it("round-trips calls, errors, validation and notifications", async () => {
    const { a, b, notes } = pair();
    await expect(a.call("add", { a: 2, b: 3 })).resolves.toBe(5);
    await expect(a.call("fail", {})).rejects.toThrow("nope");
    await expect(a.call("add", { a: 1 } as never)).rejects.toThrow(/Invalid params/);
    b.notify("hello", { x: 1 });
    await new Promise((r) => setTimeout(r, 0));
    expect(notes).toEqual([["hello", { x: 1 }]]);
  });

  it("failAll rejects in-flight calls", async () => {
    const a = new RpcPeer<typeof Table>({ send: () => {} });
    const p = a.call("add", { a: 1, b: 1 });
    a.failAll("closed");
    await expect(p).rejects.toThrow("closed");
  });
});

describe("createLineDecoder", () => {
  it("handles split chunks and bad lines", () => {
    const got: WireMessage[] = [];
    const bad: string[] = [];
    const feed = createLineDecoder((m) => got.push(m), (l) => bad.push(l));
    feed('{"method":"a","par');
    feed('ams":1}\nnot json\n\n{"method":"b","params":2}\n');
    expect(got).toEqual([
      { method: "a", params: 1 },
      { method: "b", params: 2 },
    ]);
    expect(bad).toEqual(["not json"]);
  });
});
