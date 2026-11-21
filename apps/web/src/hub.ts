import { create } from "zustand";
import {
  RpcPeer,
  Snapshot,
  type HubMethods,
  type ParamsOf,
  type ResultOf,
  type WireMessage,
} from "@projai/contracts";

type ConnState = "connecting" | "open" | "closed";

interface HubState {
  conn: ConnState;
  snapshot: Snapshot | null;
}

export const useHub = create<HubState>(() => ({ conn: "connecting", snapshot: null }));

let socket: WebSocket | null = null;
let attempt = 0;

const peer = new RpcPeer<typeof HubMethods>({
  send: (msg) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error("Not connected to the projAI hub");
    socket.send(JSON.stringify(msg));
  },
  onNotification: (method, params) => {
    if (method === "snapshot") {
      const parsed = Snapshot.safeParse(params);
      if (parsed.success) useHub.setState({ snapshot: parsed.data });
      else console.error("Bad snapshot from hub", parsed.error);
    }
  },
  timeoutMs: 180_000,
});

function hubUrl(): string {
  const override = new URLSearchParams(location.search).get("hub");
  if (override) return override;
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
}

export function connectHub() {
  useHub.setState({ conn: "connecting" });
  const ws = new WebSocket(hubUrl());
  socket = ws;
  ws.onopen = () => {
    attempt = 0;
    useHub.setState({ conn: "open" });
  };
  ws.onmessage = (ev) => {
    try {
      void peer.receive(JSON.parse(String(ev.data)) as WireMessage);
    } catch {
      /* ignore */
    }
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    peer.failAll("Lost connection to the projAI hub");
    useHub.setState({ conn: "closed" });
    const delay = Math.min(10_000, 500 * 2 ** attempt++);
    setTimeout(connectHub, delay);
  };
}

export function call<M extends keyof HubMethods & string>(method: M, params: ParamsOf<HubMethods, M>): Promise<ResultOf<HubMethods, M>> {
  return peer.call(method, params);
}
