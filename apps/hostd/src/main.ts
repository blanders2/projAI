import os from "node:os";
import { HostdMethods, RpcPeer, createLineDecoder, type Platform } from "@projai/contracts";
import { gitStatus } from "./git.ts";

export const HOSTD_VERSION = "0.1.0";

if (process.argv.includes("--version")) {
  process.stdout.write(`${HOSTD_VERSION}\n`);
  process.exit(0);
}

const log = (...args: unknown[]) => process.stderr.write(`[hostd] ${args.map(String).join(" ")}\n`);

const peer = new RpcPeer<Record<never, never>, typeof HostdMethods>({
  send: (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`),
  localTable: HostdMethods,
  handlers: {
    ping: () => ({
      version: HOSTD_VERSION,
      platform: os.platform() as Platform,
      hostname: os.hostname(),
      nodeVersion: process.version,
      home: os.homedir(),
    }),
    "git.status": ({ path, fetch }) => gitStatus(path, fetch),
  },
});

process.stdin.setEncoding("utf8");
process.stdin.on(
  "data",
  createLineDecoder(
    (msg) => void peer.receive(msg),
    (line) => log("ignoring non-JSON input:", line.slice(0, 200)),
  ),
);
// The hub owns our lifetime: when the pipe (or ssh session) closes, exit.
process.stdin.on("end", () => process.exit(0));
log(`ready v${HOSTD_VERSION} on ${os.platform()} node ${process.version}`);
