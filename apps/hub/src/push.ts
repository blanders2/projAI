import type https from "node:https";
import webpush from "web-push";
import type { PushPayload, PushSubscriptionInfo } from "@projai/contracts";
import type { Store } from "./store.ts";

const VAPID_SETTING = "vapid_keys";

/**
 * Web Push sender. Payloads are encrypted for each browser (RFC 8291), so the
 * push service (Google, Apple, Mozilla) only relays ciphertext. The VAPID key
 * pair identifies this hub to those services and is created once.
 */
export class PushNotifier {
  private keys: { publicKey: string; privateKey: string };

  constructor(
    private store: Store,
    private log: (m: string) => void,
    /** Tests only: e.g. an agent that trusts a self-signed local push server. */
    private agent?: https.Agent,
  ) {
    const saved = store.getSetting(VAPID_SETTING);
    if (saved) this.keys = JSON.parse(saved) as { publicKey: string; privateKey: string };
    else {
      this.keys = webpush.generateVAPIDKeys();
      store.setSetting(VAPID_SETTING, JSON.stringify(this.keys));
    }
  }

  get publicKey() {
    return this.keys.publicKey;
  }

  subscribe(sub: PushSubscriptionInfo, deviceId: string | null) {
    this.store.savePushSubscription(sub, deviceId);
  }

  unsubscribe(endpoint: string) {
    this.store.removePushSubscription(endpoint);
  }

  /** Sends to every registered browser. Never throws; dead subscriptions are dropped. */
  async notifyAll(payload: PushPayload): Promise<void> {
    await Promise.all(this.store.listPushSubscriptions().map((s) => this.send(s, payload)));
  }

  async sendTo(endpoint: string, payload: PushPayload): Promise<void> {
    const sub = this.store.getPushSubscription(endpoint);
    if (!sub) throw new Error("This browser is not registered for notifications");
    const ok = await this.send(sub, payload);
    if (!ok) throw new Error("The push service rejected the notification; try turning notifications off and on again");
  }

  private async send(sub: PushSubscriptionInfo, payload: PushPayload): Promise<boolean> {
    try {
      await webpush.sendNotification(sub, JSON.stringify(payload), {
        vapidDetails: {
          // Push services want a contact; nothing is sent there. Override for your own address.
          subject: process.env.PROJAI_VAPID_SUBJECT ?? "mailto:projai@example.com",
          publicKey: this.keys.publicKey,
          privateKey: this.keys.privateKey,
        },
        TTL: 60 * 60, // an approval request older than an hour is not worth waking a phone for
        urgency: "high",
        // A newer notification for the same session replaces an undelivered older one.
        // Topic: at most 32 URL-safe chars; the tag's last 32 alphanumerics are the session id's hex digits.
        topic: payload.tag.replace(/[^A-Za-z0-9]/g, "").slice(-32) || undefined,
        ...(this.agent ? { agent: this.agent } : {}),
      });
      return true;
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        this.store.removePushSubscription(sub.endpoint); // browser unsubscribed or expired
      } else {
        this.log(`push to ${new URL(sub.endpoint).host} failed: ${status ?? ""} ${(err as Error).message}`);
      }
      return false;
    }
  }
}
