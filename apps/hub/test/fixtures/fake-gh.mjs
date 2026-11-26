#!/usr/bin/env node
// Stands in for the GitHub CLI: `gh auth token --hostname H` prints a token when the state file says it is logged
// in to H, and fails like gh does otherwise.
import fs from "node:fs";
const args = process.argv.slice(2);
const host = args[args.indexOf("--hostname") + 1];
const state = process.env.FAKE_GH_STATE && fs.existsSync(process.env.FAKE_GH_STATE) ? JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, "utf8")) : {};
if (args[0] !== "auth" || args[1] !== "token") {
  console.error(`unexpected: gh ${args.join(" ")}`);
  process.exit(2);
}
const token = state[host];
if (!token) {
  console.error(`no oauth token found for ${host}`);
  process.exit(1);
}
process.stdout.write(`${token}\n`);
