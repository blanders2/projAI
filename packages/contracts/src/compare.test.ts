import { describe, expect, it } from "vitest";
import { compareLabel, DIFF_TOOLS, diffCommand, diffPresetOf, safeName } from "./compare.ts";

describe("diff tools", () => {
  it("fills placeholders, keeping each argument whole", () => {
    const bc = DIFF_TOOLS.find((t) => t.id === "bcompare")!;
    expect(diffCommand(bc.command, { left: "/a b/x.c", right: "/c/x.c", leftLabel: "fw (at abc1234)", rightLabel: "fw on lab" })).toEqual([
      "bcompare",
      "/a b/x.c",
      "/c/x.c",
      "/lefttitle=fw (at abc1234)",
      "/righttitle=fw on lab",
    ]);
  });

  it("knows its presets and labels sides", () => {
    expect(diffPresetOf(DIFF_TOOLS.find((t) => t.id === "vscode")!.command)).toMatchObject({ folders: false });
    expect(diffPresetOf(["mytool", "{left}", "{right}"])).toBeNull();
    expect(compareLabel("api", "lab-server", "src/a.ts", "now")).toBe("api/src/a.ts (now) on lab-server");
    expect(compareLabel("api", null, null)).toBe("api");
    expect(safeName("fw on lab/server")).toBe("fw_on_lab_server");
  });
});
