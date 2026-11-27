import { describe, expect, it } from "vitest";
import { compareLabel, DIFF_TOOLS, diffCommand, diffPresetOf, safeName } from "./compare.ts";
import { terminalArgv, terminalPresetOf, TERMINALS, terminalsFor } from "./terminal.ts";

describe("diff tools", () => {
  it("fills placeholders, keeping each argument whole", () => {
    const bc = DIFF_TOOLS.find((t) => t.id === "bcompare")!;
    expect(diffCommand(bc.command, { left: "/a b/x.c", right: "/c/x.c", leftLabel: "fw (at abc1234)", rightLabel: "fw on lab" })).toEqual([
      "bcompare",
      "/a b/x.c",
      "/c/x.c",
      "-lefttitle=fw (at abc1234)",
      "-righttitle=fw on lab",
    ]);
  });

  it("knows its presets and labels sides", () => {
    expect(diffPresetOf(DIFF_TOOLS.find((t) => t.id === "vscode")!.command)).toMatchObject({ folders: false });
    expect(diffPresetOf(["mytool", "{left}", "{right}"])).toBeNull();
    // Saved before the switch to "-": still Beyond Compare, run with today's switches.
    expect(diffPresetOf(["bcompare", "{left}", "{right}", "/lefttitle={leftLabel}", "/righttitle={rightLabel}"])?.id).toBe("bcompare");
    expect(compareLabel("api", "lab-server", "src/a.ts", "now")).toBe("api/src/a.ts (now) on lab-server");
    expect(compareLabel("api", null, null)).toBe("api");
    expect(safeName("fw on lab/server")).toBe("fw_on_lab_server");
  });
});

describe("terminals", () => {
  const goblin = TERMINALS.find((t) => t.id === "terminalgoblin")!;
  it("runs a command, spreading it into arguments", () => {
    expect(terminalArgv(goblin.command, { cwd: "/home/me", title: "api on lab", run: ["ssh", "-t", "lab", "cd /srv/api && exec $SHELL -l"] })).toEqual([
      "terminalgoblin", "--cwd", "/home/me", "--title", "api on lab", "-e", "ssh", "-t", "lab", "cd /srv/api && exec $SHELL -l",
    ]);
  });
  it("opens a folder without the command or the flag before it", () => {
    expect(terminalArgv(goblin.command, { cwd: "/a b", title: "api", run: null })).toEqual(["terminalgoblin", "--cwd", "/a b", "--title", "api"]);
    const gnome = TERMINALS.find((t) => t.id === "gnome-terminal")!;
    expect(terminalArgv(gnome.command, { cwd: "/x", title: "x", run: null })).toEqual(["gnome-terminal", "--working-directory=/x", "--title=x"]);
  });
  it("knows its presets per platform", () => {
    expect(terminalPresetOf(goblin.command)?.id).toBe("terminalgoblin");
    expect(terminalPresetOf(["myterm", "{command}"])).toBeNull();
    expect(terminalsFor("linux")[0]!.id).toBe("terminalgoblin");
    expect(terminalsFor("win32").map((t) => t.id)).toContain("wt");
  });
});
