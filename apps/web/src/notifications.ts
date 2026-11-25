import { AGENTS, type Snapshot } from "@projai/contracts";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { call, useHub } from "./hub.ts";
import { shell } from "./shell.ts";

/**
 * Two ways to tell you an agent needs approval:
 *
 * - Web Push (phones, and browsers reaching projAI over HTTPS): the hub sends
 *   through the browser's push service, so it arrives with the app closed.
 *   Needs a secure context; on iPhone only for the Home Screen app.
 * - Local notifications (the desktop app, or a tab left open): the page itself
 *   shows a notification when it sees a session start waiting, if you're not
 *   already looking at it.
 */

export type NotifyMode = "push" | "local" | "ios-install" | "insecure" | "unsupported";

const LOCAL_KEY = "projai.notify.local";

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

export function notifyMode(): NotifyMode {
  const hasNotification = typeof Notification !== "undefined";
  // Electron has no push service; it gets local notifications.
  if (shell.desktop) return hasNotification ? "local" : "unsupported";
  const pushCapable = "serviceWorker" in navigator && "PushManager" in window && hasNotification;
  if (pushCapable && window.isSecureContext) return "push";
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
  if (ios && !standalone) return "ios-install";
  if (!window.isSecureContext) return "insecure";
  return hasNotification ? "local" : "unsupported";
}

/** Registers the service worker where push or notification taps can use it. */
export async function registerServiceWorker(onNavigate: (url: string) => void) {
  if (shell.desktop || !("serviceWorker" in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.addEventListener("message", (e: MessageEvent) => {
    const msg = e.data as { type?: string; url?: string } | null;
    if (msg?.type === "projai:navigate" && typeof msg.url === "string") onNavigate(msg.url);
  });
  try {
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch (err) {
    console.warn("Service worker registration failed", err);
  }
}

// ---- push subscription state (per browser) ---------------------------------

let pushEndpoint: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export async function refreshPushState() {
  if (notifyMode() !== "push") return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  pushEndpoint = sub?.endpoint ?? null;
  emit();
}

export function usePushEndpoint(): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => pushEndpoint,
  );
}

function base64UrlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Must be called from a tap/click (iOS and others require a user gesture). */
export async function enablePush(): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notifications are blocked for this site. Allow them in the browser's settings.");
  const reg = await navigator.serviceWorker.ready;
  const { publicKey } = await call("push.config", {});
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) }));
  const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) throw new Error("The browser returned an incomplete subscription");
  await call("push.subscribe", { subscription: { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } } });
  pushEndpoint = json.endpoint;
  emit();
  await call("push.test", { endpoint: json.endpoint });
}

export async function disablePush(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await call("push.unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe();
  }
  pushEndpoint = null;
  emit();
}

// ---- local notifications ----------------------------------------------------

export function localEnabled(): boolean {
  const v = storageGet(LOCAL_KEY);
  if (v !== null) return v === "on";
  // On by default in the desktop app, where permission needs no prompt.
  return shell.desktop && typeof Notification !== "undefined" && Notification.permission === "granted";
}

export async function setLocalEnabled(on: boolean): Promise<void> {
  if (on && Notification.permission !== "granted") {
    const p = await Notification.requestPermission();
    if (p !== "granted") throw new Error("Notifications are blocked. Allow them in your system or browser settings.");
  }
  storageSet(LOCAL_KEY, on ? "on" : "off");
  emit();
}

export function useLocalEnabled(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    localEnabled,
  );
}

async function showLocal(title: string, body: string, tag: string, url: string, onNavigate: (url: string) => void) {
  const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
  if (reg) {
    await reg.showNotification(title, { body, tag, icon: "/icon-192.png", data: { url } });
    return;
  }
  const n = new Notification(title, { body, tag, icon: "/icon-192.png" });
  n.onclick = () => {
    window.focus();
    onNavigate(url);
    n.close();
  };
}

/** Closes any notification for a session (e.g. once you open it). */
export async function clearSessionNotifications(sessionId: string) {
  if (!("serviceWorker" in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration();
  for (const n of (await reg?.getNotifications({ tag: `session-${sessionId}` })) ?? []) n.close();
}

/**
 * Watches sessions and shows a local notification when one starts waiting for
 * approval, unless you're looking at it, or this browser already gets push.
 */
export function useApprovalAlerts(currentPath: string, onNavigate: (url: string) => void) {
  const sessions = useHub((s) => s.snapshot?.sessions);
  const snapshot = useHub((s) => s.snapshot);
  const prev = useRef<Map<string, string> | null>(null);
  const local = useLocalEnabled();
  const push = usePushEndpoint();

  useEffect(() => {
    if (!sessions) return;
    const before = prev.current;
    prev.current = new Map(sessions.map((s) => [s.id, s.status]));
    if (!before || !local || push || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const wanted = snapshot?.settings.notify;
    for (const s of sessions) {
      const was = before.get(s.id);
      if (was === undefined || was === s.status) continue;
      // Without push, this computer notices changes from the snapshot: the same events the hub pushes.
      const agent = AGENTS[s.agent].label;
      const title =
        s.status === "awaiting-approval" && wanted?.approvals
          ? `${agent} needs you`
          : s.status === "idle" && was === "running" && wanted?.turnEnd
            ? `${agent} finished`
            : (s.status === "error" || (s.status === "stopped" && (was === "running" || was === "awaiting-approval"))) && wanted?.failures
              ? `${agent} stopped`
              : null;
      if (!title) continue;
      const url = `/sessions/${s.id}`;
      const looking = document.visibilityState === "visible" && document.hasFocus() && currentPath === url;
      if (looking) continue;
      void showLocal(title, describe(snapshot, s.id), `session-${s.id}`, url, onNavigate);
    }
  }, [sessions]);
}

function describe(snapshot: Snapshot | null, sessionId: string): string {
  const s = snapshot?.sessions.find((x) => x.id === sessionId);
  const repo = snapshot?.repos.find((r) => r.id === s?.repoId);
  return [s?.title, repo?.name].filter(Boolean).join(" · ");
}
