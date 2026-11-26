import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { Device } from "@projai/contracts";
import type { AttachmentStore } from "./attachments.ts";
import { DEVICE_COOKIE, deviceCookie, readCookie, type DeviceAuth } from "./deviceAuth.ts";

export const HUB_VERSION = "0.4.0";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

export interface ClientIdentity {
  remote: boolean;
  device: Device | null;
}

/**
 * Two kinds of listener share this code:
 * - local:  127.0.0.1 only; trusted (it is this computer). Browser pages must come from a local origin.
 * - remote: reachable from paired devices; every WebSocket (and attachment download) needs a valid device
 *           cookie, and only /api/pair works without one. Static app files are served to anyone (they hold no data).
 */
export interface FrontendOptions {
  kind: "local" | "remote";
  webDist: string | null;
  auth: DeviceAuth;
  /** Remote only: mark the device cookie Secure (when the user reaches us over HTTPS). */
  secureCookie?: () => boolean;
  /** Remote only: extra host names a page may be served from (Tailscale DNS name, IP). */
  allowedHosts?: () => (string | null)[];
  onConnection: (ws: WebSocket, who: ClientIdentity) => void;
  /** Images sent with messages, served at /api/attachments/<id> (remote: paired devices only). */
  attachments?: AttachmentStore;
  /** Rendered artifact previews, served at /api/previews/<dir>/<file> (remote: paired devices only). */
  previews?: { previewFile(rel: string): { path: string; mimeType: string } | null };
  /** Session logs, downloaded as Markdown at /api/logs/<id> (remote: paired devices only). */
  logs?: { read(id: string): { name: string; text: string } | null };
}

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]", "::1"];

function hostnameOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value.includes("://") ? value : `http://${value}`).hostname;
  } catch {
    return null;
  }
}

function json(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }).end(JSON.stringify(body));
}

function readBody(req: http.IncomingMessage, limit = 4096): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      data += c;
      if (data.length > limit) {
        reject(new Error("Request too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

export function createFrontend(opts: FrontendOptions): { server: http.Server; wss: WebSocketServer } {
  const remote = opts.kind === "remote";

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");

    if (url.pathname === "/api/health") {
      json(res, 200, { app: "projai", version: HUB_VERSION });
      return;
    }

    // Lets the UI decide between the app and the pairing page (the cookie is HttpOnly).
    if (url.pathname === "/api/whoami") {
      if (!remote) return json(res, 200, { remote: false, paired: true, deviceName: null });
      const device = opts.auth.verify(readCookie(req.headers.cookie, DEVICE_COOKIE));
      return json(res, 200, { remote: true, paired: device !== null, deviceName: device?.name ?? null });
    }

    if (url.pathname === "/api/pair") {
      if (req.method !== "POST") return json(res, 405, { error: "POST only" });
      void readBody(req)
        .then((raw) => {
          const body = JSON.parse(raw || "{}") as { code?: unknown; name?: unknown };
          const { device, token } = opts.auth.redeem(String(body.code ?? ""), String(body.name ?? ""));
          json(res, 200, { ok: true, deviceName: device.name }, { "set-cookie": deviceCookie(token, opts.secureCookie?.() ?? false) });
        })
        .catch((err: unknown) => json(res, 400, { error: err instanceof Error ? err.message : "Bad request" }));
      return;
    }

    if (url.pathname.startsWith("/api/attachments/") && req.method === "GET") {
      if (remote && !opts.auth.verify(readCookie(req.headers.cookie, DEVICE_COOKIE))) return json(res, 401, { error: "Not paired" });
      const file = opts.attachments?.file(decodeURIComponent(url.pathname.slice("/api/attachments/".length)));
      if (!file) return json(res, 404, { error: "Not found" });
      res.writeHead(200, {
        "content-type": file.mimeType,
        // Ids are never reused, so the image can be cached; private keeps shared caches out of it.
        "cache-control": "private, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      });
      fs.createReadStream(file.path).pipe(res);
      return;
    }

    if (url.pathname.startsWith("/api/logs/") && req.method === "GET") {
      if (remote && !opts.auth.verify(readCookie(req.headers.cookie, DEVICE_COOKIE))) return json(res, 401, { error: "Not paired" });
      const log = opts.logs?.read(decodeURIComponent(url.pathname.slice("/api/logs/".length)));
      if (!log) return json(res, 404, { error: "Not found" });
      res.writeHead(200, {
        "content-type": "text/markdown; charset=utf-8",
        "content-disposition": `attachment; filename="${log.name.replace(/[^\w.-]+/g, "_")}"`,
        "content-security-policy": "sandbox; default-src 'none'",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      });
      res.end(log.text);
      return;
    }
    if (url.pathname.startsWith("/api/previews/") && req.method === "GET") {
      if (remote && !opts.auth.verify(readCookie(req.headers.cookie, DEVICE_COOKIE))) return json(res, 401, { error: "Not paired" });
      const file = opts.previews?.previewFile(decodeURIComponent(url.pathname.slice("/api/previews/".length)));
      if (!file) return json(res, 404, { error: "Not found" });
      res.writeHead(200, {
        "content-type": file.mimeType,
        "cache-control": "private, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
        // Rendered by another program: an SVG opened directly must not run scripts on this origin.
        "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
      });
      fs.createReadStream(file.path).pipe(res);
      return;
    }

    if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "Not found" });

    if (!opts.webDist) {
      res.writeHead(404, { "content-type": "text/plain" }).end("projAI hub: UI not built. In dev, open the Vite server instead.");
      return;
    }
    const root = path.resolve(opts.webDist);
    let file = path.resolve(root, `.${decodeURIComponent(url.pathname)}`);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(root, "index.html"); // SPA fallback
    }
    res.writeHead(200, {
      "content-type": MIME[path.extname(file)] ?? "application/octet-stream",
      // Vite's hashed /assets/ can be cached forever; everything else (shell, manifest, icons) revalidates.
      "cache-control": url.pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    });
    fs.createReadStream(file).pipe(res);
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const reject = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    if (new URL(req.url ?? "/", "http://x").pathname !== "/ws") return reject("404 Not Found");

    const originHost = hostnameOf(req.headers.origin);
    let device: Device | null = null;
    if (remote) {
      // Same-origin pages only (plus the names Tailscale may present), and a valid device key.
      const allowed = new Set([hostnameOf(req.headers.host), ...(opts.allowedHosts?.() ?? [])].filter(Boolean));
      if (originHost && !allowed.has(originHost) && !LOOPBACK.includes(originHost)) return reject("403 Forbidden");
      device = opts.auth.verify(readCookie(req.headers.cookie, DEVICE_COOKIE));
      if (!device) return reject("401 Unauthorized");
    } else if (originHost && !LOOPBACK.includes(originHost) && !req.headers.origin?.startsWith("file:")) {
      return reject("403 Forbidden");
    }
    wss.handleUpgrade(req, socket, head, (ws) => opts.onConnection(ws, { remote, device }));
  });

  return { server, wss };
}

export function listen(server: http.Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    server.once("error", onError);
    server.listen(port, host, () => {
      server.off("error", onError);
      resolve((server.address() as { port: number }).port);
    });
  });
}

export function closeServer(server: http.Server, wss: WebSocketServer): Promise<void> {
  for (const ws of wss.clients) ws.terminate();
  return new Promise((r) => server.close(() => r()));
}
