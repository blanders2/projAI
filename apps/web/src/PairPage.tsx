import { useState } from "react";
import { Button, Field, Input } from "./ui.tsx";

function guessDeviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  return "Browser";
}

/**
 * Shown on a device that isn't paired yet. The code comes from the QR code
 * (in the URL fragment, so it never reaches server logs) or is typed in.
 */
export function PairPage() {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get("code") ?? "";
  const [code, setCode] = useState(fromLink);
  const [name, setName] = useState(guessDeviceName());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pair = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, name }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `Pairing failed (${res.status})`);
      location.replace("/"); // the device cookie is set; load the app
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center p-5">
      <form
        className="flex w-full max-w-[360px] flex-col gap-4 rounded-xl border border-line bg-panel p-5"
        onSubmit={(e) => {
          e.preventDefault();
          void pair();
        }}
      >
        <div>
          <h1 className="text-[17px] font-semibold">Pair with projAI</h1>
          <p className="mt-1 text-[12.5px] text-muted">
            On your computer, open projAI → Remote access → Pair a phone, then scan the QR code or enter the code shown there.
          </p>
        </div>
        <Field label="Pairing code">
          <Input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="ABCD EFGH"
            autoCapitalize="characters"
            autoComplete="one-time-code"
            className="h-10 font-mono text-[16px] tracking-[0.2em] uppercase"
            required
          />
        </Field>
        <Field label="Name for this device">
          <Input value={name} onChange={(e) => setName(e.target.value)} className="h-10 text-[16px]" required />
        </Field>
        {error && <p className="rounded-md border border-bad/30 bg-bad/10 px-2.5 py-2 text-[12.5px] text-bad">{error}</p>}
        <Button type="submit" variant="primary" disabled={busy} className="h-10 justify-center text-[14px]">
          {busy ? "Pairing…" : "Pair this device"}
        </Button>
      </form>
    </div>
  );
}
