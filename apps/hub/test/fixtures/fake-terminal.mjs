#!/usr/bin/env node
// A stand-in for a terminal window in tests (PROJAI_TERMINAL): runs the command it is given, in its folder.
import { spawn } from "node:child_process";

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) process.exit(0);
const child = spawn(cmd, args, { stdio: "inherit", cwd: process.cwd(), env: process.env });
child.on("exit", (code) => process.exit(code ?? 0));
child.on("error", (err) => {
  console.error(err.message);
  process.exit(1);
});
