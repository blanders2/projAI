import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { resolveAgentCommand } from "../src/agents.ts";
import { augmentPath, installAgent, userPathDirs } from "../src/install.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-install-"));
const saved = { HOME: process.env.HOME, PATH: process.env.PATH };
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.HOME, { recursive: true });
afterAll(() => {
  process.env.HOME = saved.HOME;
  process.env.PATH = saved.PATH;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("installing agents", () => {
  it("runs the vendor's installer for the platform and reports what ran", async () => {
    const ran: string[][] = [];
    const r = await installAgent("claude", async (argv) => (ran.push(argv), { code: 0, output: "\x1b[32mInstalled\x1b[0m" }), "linux");
    expect(r).toEqual({ ok: true, command: "curl -fsSL https://claude.ai/install.sh | bash", output: "Installed" });
    expect(ran[0]![0]).toBe("/bin/sh");
    const failed = await installAgent("gemini", async () => ({ code: 1, output: "" }), "linux");
    expect(failed).toMatchObject({ ok: false, output: "Gemini CLI's installer failed (exit 1)" });
    expect(failed.command).toBe(`npm install --global --prefix ${path.join(process.env.HOME!, ".projai", "npm")} @google/gemini-cli`);
  });

  it("finds agents in installer folders that the ssh PATH doesn't have", () => {
    const bin = path.join(process.env.HOME!, ".local", "bin");
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\necho 2.1.0\n", { mode: 0o755 });
    process.env.PATH = "/usr/bin:/bin";
    expect(resolveAgentCommand("claude").available).toBe(false);
    expect(userPathDirs()).toContain(bin);
    expect(augmentPath()).toContain(bin);
    expect(process.env.PATH!.startsWith("/usr/bin:/bin:")).toBe(true); // added after what was there
    expect(resolveAgentCommand("claude").available).toBe(true);
    expect(augmentPath()).toEqual([]); // nothing twice
  });
});
