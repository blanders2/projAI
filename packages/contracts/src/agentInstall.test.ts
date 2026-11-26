import { describe, expect, it } from "vitest";
import { installCommand } from "./agents.ts";

const npm = { node: "/usr/bin/node", npmCli: "/usr/lib/node_modules/npm/bin/npm-cli.js", prefix: "/home/me/.projai/npm" };

describe("installCommand", () => {
  it("pipes vendor scripts to bash on Linux and macOS", () => {
    const c = installCommand("claude", "linux", npm);
    expect(c.argv[0]).toBe("/bin/sh");
    expect(c.argv[2]).toContain("curl -fsSL https://claude.ai/install.sh");
    expect(c.argv[2]).toContain("wget -qO- https://claude.ai/install.sh");
    expect(c.display).toBe("curl -fsSL https://claude.ai/install.sh | bash");
    expect(installCommand("grok", "darwin", npm).display).toBe("curl -fsSL https://x.ai/cli/install.sh | bash");
  });

  it("runs the PowerShell installers on Windows", () => {
    expect(installCommand("claude", "win32", npm)).toEqual({
      argv: ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "irm https://claude.ai/install.ps1 | iex"],
      display: "irm https://claude.ai/install.ps1 | iex",
    });
  });

  it("installs npm agents into projAI's own prefix with this Node's npm", () => {
    expect(installCommand("gemini", "linux", npm).argv).toEqual([npm.node, npm.npmCli, "install", "--global", "--prefix", npm.prefix, "@google/gemini-cli"]);
    expect(installCommand("opencode", "win32", { ...npm, npmCli: null }).argv).toEqual(["npm.cmd", "install", "--global", "--prefix", npm.prefix, "opencode-ai"]);
  });
});
