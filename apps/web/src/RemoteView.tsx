import type { RemoteMode, RemoteStatus } from "@projai/contracts";
import { Check, Copy, Loader2, Smartphone, Trash2 } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { call } from "./hub.ts";
import { timeAgo } from "./repo.tsx";
import { attempt, Button, cx, IconButton, MenuButton, toast } from "./ui.tsx";

const MODES: { mode: RemoteMode; title: string; detail: string }[] = [
  { mode: "off", title: "Off", detail: "Only this computer can use projAI." },
  {
    mode: "tailscale-serve",
    title: "Tailscale, HTTPS (recommended)",
    detail: "Published on your tailnet at https://<this-machine>.<tailnet>.ts.net by `tailscale serve`. Needs MagicDNS and HTTPS enabled for the tailnet.",
  },
  {
    mode: "tailnet-ip",
    title: "Tailscale, direct",
    detail: "Listens on this computer's Tailscale address over plain HTTP (still encrypted by Tailscale). Works without HTTPS set up, but can't be installed as a home-screen app.",
  },
];

/** Settings for reaching projAI from a phone. Local-only: paired devices can't open it. */
export function RemoteView() {
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [pairing, setPairing] = useState<{ code: string; url: string | null; expiresAt: string; qr: string | null } | null>(null);
  const deviceCount = useRef<number | null>(null);

  const refresh = async () => {
    const s = await call("remote.status", {});
    setStatus(s);
    // Close the pairing panel once a new device shows up.
    if (deviceCount.current !== null && s.devices.length > deviceCount.current) {
      toast(`Paired ${s.devices.at(-1)?.name ?? "a device"}`);
      setPairing(null);
    }
    deviceCount.current = s.devices.length;
  };

  useEffect(() => {
    void refresh().catch(() => {});
    const t = setInterval(() => void refresh().catch(() => {}), 4000);
    return () => clearInterval(t);
  }, []);

  const choose = async (mode: RemoteMode) => {
    setBusy(true);
    const s = await attempt(() => call("remote.configure", { mode }));
    if (s) setStatus(s);
    setBusy(false);
  };

  const startPairing = async () => {
    const p = await attempt(() => call("remote.createPairing", {}));
    if (!p) return;
    const qr = p.url ? await QRCode.toDataURL(p.url, { margin: 1, width: 220, color: { dark: "#111111", light: "#ffffff" } }) : null;
    setPairing({ ...p, qr });
  };

  const ts = status?.tailscale;

  return (
    <div className="flex h-full flex-col">
      <header className="titlebar titlebar-trailing flex h-11 shrink-0 items-center gap-2 border-b border-line px-5">
        <MenuButton />
        <h1 className="text-[14px] font-semibold">Remote access</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[720px] flex-col gap-6 p-5">
          {!status ? (
            <p className="flex items-center gap-2 text-muted">
              <Loader2 className="size-4 animate-spin" /> Checking…
            </p>
          ) : (
            <>
              <Card title="Keep running in the background">
                {status.background ? (
                  <p className="flex items-center gap-2 text-ok">
                    <Check className="size-4" /> projAI is running as a background service: agents and your phone keep working when this window is closed.
                  </p>
                ) : (
                  <div className="flex flex-col gap-2 text-muted">
                    <p>projAI is running inside this window, so remote access and agents stop when you close it. To keep it running, install the background service (Linux):</p>
                    <CopyLine text="pnpm service:install" />
                    <p className="text-[12px] text-faint">Run it from your projai folder, then reopen this app; it will attach to the service.</p>
                  </div>
                )}
              </Card>

              <Card title="Tailscale">
                <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12.5px]">
                  <span className="text-faint">Status</span>
                  <span className={cx(ts?.running ? "text-ok" : "text-warn")}>
                    {!ts?.installed ? "Not installed" : ts.running ? "Connected" : "Not connected"}
                  </span>
                  {ts?.dnsName && (
                    <>
                      <span className="text-faint">Name</span>
                      <span className="font-mono">{ts.dnsName}</span>
                    </>
                  )}
                  {ts?.ipv4 && (
                    <>
                      <span className="text-faint">Address</span>
                      <span className="font-mono">{ts.ipv4}</span>
                    </>
                  )}
                  {ts?.running && (
                    <>
                      <span className="text-faint">HTTPS</span>
                      <span className={ts.httpsAvailable ? "text-ok" : "text-warn"}>{ts.httpsAvailable ? "Enabled" : "Not enabled for this tailnet"}</span>
                    </>
                  )}
                </div>
                {ts?.error && <p className="mt-2 text-[12px] text-warn">{ts.error}</p>}
                {!ts?.installed && (
                  <p className="mt-2 text-[12px] text-muted">
                    Install Tailscale on this computer and on your phone, and sign in to the same account on both.
                  </p>
                )}
              </Card>

              <Card title="Access from other devices">
                <div className="flex flex-col gap-2">
                  {MODES.map((m) => (
                    <button
                      key={m.mode}
                      type="button"
                      disabled={busy}
                      onClick={() => void choose(m.mode)}
                      className={cx(
                        "flex items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors disabled:opacity-60",
                        status.mode === m.mode ? "border-accent bg-accent/10" : "border-line hover:border-faint",
                      )}
                    >
                      <span
                        className={cx(
                          "mt-1 size-3 shrink-0 rounded-full border-2",
                          status.mode === m.mode ? "border-accent bg-accent" : "border-faint",
                        )}
                      />
                      <span>
                        <span className="block font-medium">{m.title}</span>
                        <span className="block text-[12px] text-faint">{m.detail}</span>
                      </span>
                    </button>
                  ))}
                </div>
                {busy && (
                  <p className="mt-3 flex items-center gap-2 text-[12.5px] text-muted">
                    <Loader2 className="size-3.5 animate-spin" /> Applying…
                  </p>
                )}
                {!busy && status.mode !== "off" && (
                  <div className="mt-3 flex flex-col gap-2">
                    {status.url && (
                      <p className="text-[12.5px]">
                        <span className="text-faint">Address: </span>
                        <span className="font-mono">{status.url}</span>
                        {status.listening ? "" : <span className="text-warn"> (not listening)</span>}
                      </p>
                    )}
                    {status.error && <p className="rounded-md border border-warn/30 bg-warn/10 px-2.5 py-2 text-[12px] text-warn">{status.error}</p>}
                    {status.manualCommand && (
                      <div className="flex flex-col gap-1">
                        <p className="text-[12px] text-muted">Or run this yourself on this computer:</p>
                        <CopyLine text={status.manualCommand} />
                      </div>
                    )}
                  </div>
                )}
              </Card>

              <Card
                title={`Paired devices · ${status.devices.length}`}
                action={
                  status.mode !== "off" && status.listening ? (
                    <Button onClick={() => void startPairing()}>
                      <Smartphone className="size-3.5" /> Pair a phone
                    </Button>
                  ) : null
                }
              >
                {pairing && (
                  <div className="mb-3 flex flex-col items-center gap-3 rounded-lg border border-line bg-bg p-4 sm:flex-row sm:items-start">
                    {pairing.qr && <img src={pairing.qr} alt="Pairing QR code" className="size-[180px] rounded-md bg-white" />}
                    <div className="flex flex-col gap-2 text-[12.5px]">
                      <p>Scan with your phone's camera (Tailscale must be connected on the phone), or open the address and enter the code:</p>
                      <p className="font-mono text-[22px] tracking-[0.2em]">{pairing.code.replace(/(.{4})/, "$1 ")}</p>
                      {pairing.url && <CopyLine text={pairing.url} />}
                      <p className="text-[11.5px] text-faint">Works once. Expires {new Date(pairing.expiresAt).toLocaleTimeString()}.</p>
                    </div>
                  </div>
                )}
                {status.devices.length === 0 ? (
                  <p className="text-[12.5px] text-muted">
                    {status.mode === "off" ? "Turn on access above to pair a phone." : "No devices yet."}
                  </p>
                ) : (
                  <div className="overflow-hidden rounded-lg border border-line">
                    {status.devices.map((d) => (
                      <div key={d.id} className="flex items-center gap-3 border-b border-line px-3 py-2 last:border-b-0">
                        <Smartphone className="size-4 shrink-0 text-faint" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">{d.name}</div>
                          <div className="text-[11.5px] text-faint">
                            Paired {timeAgo(d.createdAt)} · last seen {timeAgo(d.lastSeenAt)}
                          </div>
                        </div>
                        <IconButton
                          label="Unpair"
                          onClick={async () => {
                            if (!confirm(`Unpair ${d.name}? It will be disconnected immediately.`)) return;
                            await attempt(() => call("remote.revokeDevice", { deviceId: d.id }));
                            void refresh();
                          }}
                        >
                          <Trash2 />
                        </IconButton>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Card({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-panel p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-1 rounded-md border border-line bg-bg pl-2.5">
      <code className="min-w-0 flex-1 truncate py-1.5 font-mono text-[12px]">{text}</code>
      <IconButton
        label="Copy"
        onClick={async () => {
          await navigator.clipboard.writeText(text).catch(() => {});
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check /> : <Copy />}
      </IconButton>
    </div>
  );
}
