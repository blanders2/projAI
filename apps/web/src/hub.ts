import { create } from "zustand";
import { RpcPeer, Snapshot, settingsWithDefaults, type HubMethods, type ParamsOf, type ResultOf, type WireMessage } from "@projai/contracts";

type ConnState = "connecting" | "open" | "closed";

interface HubState {
  conn: ConnState;
  snapshot: Snapshot | null;
  /** Remote (paired phone) clients hide features that act on the desktop. */
  client: { remote: boolean; deviceName: string | null } | null;
}

export const useHub = create<HubState>(() => ({ conn: "connecting", snapshot: null, client: null }));

let socket: WebSocket | null = null;
let attempt = 0;

const peer = new RpcPeer<typeof HubMethods>({
  send: (msg) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error("Not connected to the projAI hub");
    socket.send(JSON.stringify(msg));
  },
  onNotification: (method, params) => {
    if (method === "snapshot") {
      // A hub of another version may lack (or add) a settings field; fill it in rather than show nothing.
      const raw = params !== null && typeof params === "object" ? (params as Record<string, unknown>) : {};
      const parsed = Snapshot.safeParse({ ...raw, settings: settingsWithDefaults(raw.settings) });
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
    call("client.info", {})
      .then((client) => useHub.setState({ client }))
      .catch(() => {});
  };
  ws.onmessage = (ev) => {
    try {
      void peer.receive(JSON.parse(String(ev.data)) as WireMessage);
    } catch {
      /* ignore */
    }
  };
  ws.onclose = (ev) => {
    if (socket !== ws) return;
    if (ev.code === 4401) {
      // This device was unpaired on the computer.
      location.replace("/pair");
      return;
    }
    peer.failAll("Lost connection to the projAI hub");
    useHub.setState({ conn: "closed" });
    const delay = Math.min(10_000, 500 * 2 ** attempt++);
    setTimeout(connectHub, delay);
  };
}

export function call<M extends keyof HubMethods & string>(method: M, params: ParamsOf<HubMethods, M>): Promise<ResultOf<HubMethods, M>> {
  return peer.call(method, params);
}

/** For pages opened from another device: is this browser paired? (The device cookie is HttpOnly.) */
export async function checkPaired(): Promise<boolean> {
  try {
    const who = (await (await fetch("/api/whoami", { cache: "no-store" })).json()) as { paired?: boolean };
    return who.paired !== false;
  } catch {
    return true; // let the socket report the problem
  }
}
