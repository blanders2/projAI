#!/usr/bin/env node
// Stand-in for the `tailscale` CLI in tests (PROJAI_TAILSCALE points here).
//   status --json   prints a Running node "box.tail123.ts.net" with IP 127.0.0.1
//   serve ...       appends the args to $FAKE_TS_LOG; fails if $FAKE_TS_SERVE_FAIL is set
import fs from "node:fs";

const args = process.argv.slice(2);
if (args[0] === "status") {
  process.stdout.write(
    JSON.stringify({
      BackendState: process.env.FAKE_TS_STATE ?? "Running",
      Self: { DNSName: "box.tail123.ts.net.", TailscaleIPs: ["127.0.0.1", "fd7a:115c:a1e0::1"] },
      MagicDNSSuffix: "tail123.ts.net",
      CertDomains: ["box.tail123.ts.net"],
    }),
  );
  process.exit(0);
}
if (args[0] === "serve") {
  if (process.env.FAKE_TS_LOG) fs.appendFileSync(process.env.FAKE_TS_LOG, `${args.join(" ")}\n`);
  if (process.env.FAKE_TS_SERVE_FAIL) {
    process.stderr.write("Access denied: serve config denied\n");
    process.exit(1);
  }
  process.exit(0);
}
process.stderr.write(`fake tailscale: unsupported ${args.join(" ")}\n`);
process.exit(2);
