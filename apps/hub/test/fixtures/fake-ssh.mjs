#!/usr/bin/env node
// Stands in for `ssh -T git@github.com`: answers like GitHub for the mode in the state file ("ok", "denied",
// "hostkey"), and refuses to run without BatchMode (projAI must never wait for a prompt).
import fs from "node:fs";
const args = process.argv.slice(2);
if (!args.includes("BatchMode=yes")) {
  console.error("fake ssh: BatchMode=yes missing");
  process.exit(254);
}
const mode = process.env.FAKE_SSH_STATE && fs.existsSync(process.env.FAKE_SSH_STATE) ? fs.readFileSync(process.env.FAKE_SSH_STATE, "utf8").trim() : "ok";
const host = (args.at(-1) ?? "").split("@")[1];
if (mode === "ok") {
  console.error(`Hi octo! You've successfully authenticated, but GitHub does not provide shell access.`);
  process.exit(1);
} else if (mode === "hostkey") {
  console.error("No ED25519 host key is known for github.com and you have requested strict checking.\nHost key verification failed.");
  process.exit(255);
} else {
  console.error(`git@${host}: Permission denied (publickey).`);
  process.exit(255);
}
