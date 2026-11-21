import { Bell, BellOff, BellRing } from "lucide-react";
import { useEffect, useState } from "react";
import { call } from "./hub.ts";
import {
  disablePush,
  enablePush,
  notifyMode,
  refreshPushState,
  setLocalEnabled,
  useLocalEnabled,
  usePushEndpoint,
} from "./notifications.ts";
import { attempt, cx, toast } from "./ui.tsx";

const row = "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-muted hover:bg-raised hover:text-fg";

/** Sidebar footer row: turn approval notifications on or off for this device. */
export function NotificationsControl() {
  const mode = notifyMode();
  const endpoint = usePushEndpoint();
  const local = useLocalEnabled();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void refreshPushState().catch(() => {});
  }, []);

  if (mode === "unsupported") return null;

  if (mode === "ios-install") {
    return (
      <p className="flex items-start gap-2 px-2 py-1 text-[11.5px] text-faint">
        <BellOff className="mt-0.5 size-3.5 shrink-0" />
        For notifications, tap Share → Add to Home Screen, then open projAI from there.
      </p>
    );
  }

  if (mode === "insecure") {
    return (
      <p className="flex items-start gap-2 px-2 py-1 text-[11.5px] text-faint" title="Browsers only allow push notifications over HTTPS">
        <BellOff className="mt-0.5 size-3.5 shrink-0" />
        Notifications need the Tailscale HTTPS mode.
      </p>
    );
  }

  const on = mode === "push" ? endpoint !== null : local;
  const toggle = async () => {
    setBusy(true);
    if (mode === "push") {
      await attempt(on ? disablePush : enablePush, () => (on ? "Notifications off" : "Notifications on: sent a test"));
    } else {
      await attempt(() => setLocalEnabled(!on), () => (on ? "Notifications off" : "Notifications on"));
    }
    setBusy(false);
  };

  return (
    <div className="flex items-center">
      <button type="button" disabled={busy} onClick={() => void toggle()} className={cx(row, "flex-1 disabled:opacity-60")}>
        {on ? <BellRing className="size-3.5 text-accent" /> : <Bell className="size-3.5" />}
        <span className="flex-1">{on ? "Notifications on" : "Turn on notifications"}</span>
      </button>
      {mode === "push" && endpoint && (
        <button
          type="button"
          className="h-8 rounded-md px-2 text-[11.5px] text-faint hover:bg-raised hover:text-fg"
          onClick={() => void attempt(() => call("push.test", { endpoint }), () => "Test sent").catch(() => toast("Test failed", "error"))}
        >
          Test
        </button>
      )}
    </div>
  );
}
