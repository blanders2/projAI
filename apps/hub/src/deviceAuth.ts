import { createHash, randomBytes, randomInt } from "node:crypto";
import type { Device } from "@projai/contracts";
import type { Store } from "./store.ts";

export const DEVICE_COOKIE = "projai_device";
const PAIRING_TTL_MS = 10 * 60_000;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
const CODE_LENGTH = 8;
const MAX_FAILURES = 20; // per window, across all codes
const FAILURE_WINDOW_MS = 10 * 60_000;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Pairing and device keys for remote access.
 *
 * The desktop shows a one-time code (as a QR code). A device redeems it once
 * and receives a long random key, which it keeps in an HttpOnly cookie. Only a
 * hash of the key is stored, so the database alone cannot be used to log in.
 */
export class DeviceAuth {
  private codes = new Map<string, number>(); // code -> expires at (ms)
  private failures: number[] = [];

  constructor(
    private store: Store,
    private onRevoked: (deviceId: string) => void,
  ) {}

  createPairing(): { code: string; expiresAt: string } {
    const now = Date.now();
    for (const [c, exp] of this.codes) if (exp < now) this.codes.delete(c);
    let code = "";
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    const expires = now + PAIRING_TTL_MS;
    this.codes.set(code, expires);
    return { code, expiresAt: new Date(expires).toISOString() };
  }

  /** Exchanges a pairing code for a device key. Each code works once. */
  redeem(rawCode: string, deviceName: string): { device: Device; token: string } {
    const now = Date.now();
    this.failures = this.failures.filter((t) => now - t < FAILURE_WINDOW_MS);
    if (this.failures.length >= MAX_FAILURES) throw new Error("Too many wrong codes. Wait a few minutes and create a new code.");
    const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    const exp = this.codes.get(code);
    if (!exp || exp < now) {
      this.failures.push(now);
      throw new Error("That pairing code is wrong or has expired. Create a new one on your computer.");
    }
    this.codes.delete(code);
    const token = randomBytes(32).toString("base64url");
    const name = deviceName.trim().slice(0, 60) || "Phone";
    const device = this.store.addDevice(name, sha256(token));
    return { device, token };
  }

  /** The device a key belongs to, or null. */
  verify(token: string | undefined | null): Device | null {
    if (!token) return null;
    const device = this.store.deviceByTokenHash(sha256(token));
    if (!device) return null;
    this.store.touchDevice(device.id);
    return device;
  }

  revoke(deviceId: string) {
    this.store.removeDevice(deviceId);
    this.onRevoked(deviceId);
  }
}

/** Reads one cookie from a Cookie header. */
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

export function deviceCookie(token: string, secure: boolean): string {
  return [
    `${DEVICE_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${60 * 60 * 24 * 365}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}
