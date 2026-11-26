#!/usr/bin/env node
// Stands in for an agent's installer: puts an executable `gemini` in ~/.local/bin, as vendor installers put their
// binaries in user folders that a non-interactive ssh PATH doesn't include.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const bin = path.join(os.homedir(), ".local", "bin");
fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(bin, "gemini"), "#!/bin/sh\necho fake gemini\n", { mode: 0o755 });
console.log(`Installed gemini to ${bin}`);
