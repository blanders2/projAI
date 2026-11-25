import { describe, expect, it } from "vitest";
import { BUILTIN_ARTIFACT_RULES, candidatePaths, detectArtifacts, effectiveRules, fillCommand, globToRegExp } from "./artifacts.ts";

describe("globToRegExp", () => {
  it("matches like the usual globs, ignoring case", () => {
    expect(globToRegExp("**/*.kicad_pro").test("power.kicad_pro")).toBe(true);
    expect(globToRegExp("**/*.kicad_pro").test("hw/power/Power.KiCad_Pro")).toBe(true);
    expect(globToRegExp("*.sch").test("hw/a.sch")).toBe(false);
    expect(globToRegExp("docs/**").test("docs/a/b.pdf")).toBe(true);
    expect(globToRegExp("**/*.{pdf,PDF}").test("x/d.pdf")).toBe(true);
    expect(globToRegExp("a?.txt").test("ab.txt")).toBe(true);
    expect(globToRegExp("a.txt").test("aXtxt")).toBe(false);
  });
});

describe("detectArtifacts", () => {
  const f = (path: string, size = 10, mtimeMs = 1) => ({ path, size, mtimeMs });
  const files = [
    f("hw/power/power.kicad_pro", 1, 5),
    f("hw/power/power.kicad_sch", 100, 9),
    f("hw/power/regulator.kicad_sch", 50),
    f("hw/power/power.kicad_pcb", 200),
    f("hw/scratch/test.kicad_sch", 30),
    f("legacy/board.sch"),
    f("legacy/other.sch"),
    f("sim/buck.asc"),
    f("README.md"),
  ];
  it("groups a KiCad project with its sheets and board; lone sheets stand alone; magic checks content", () => {
    const magic = (rule: string, p: string) => !(rule === "eagle-schematic" && p === "legacy/other.sch");
    const a = detectArtifacts(files, BUILTIN_ARTIFACT_RULES, magic);
    expect(a.map((x) => [x.ruleId, x.path, x.members.length])).toEqual([
      ["kicad-project", "hw/power/power.kicad_pro", 3],
      ["kicad-schematic", "hw/scratch/test.kicad_sch", 0],
      ["eagle-schematic", "legacy/board.sch", 0],
      ["ltspice", "sim/buck.asc", 0],
    ]);
    expect(a[0]).toMatchObject({ id: "kicad-project:hw/power/power.kicad_pro", name: "power", size: 351, mtimeMs: 9 });
  });
  it("skips disabled rules and lists only candidate files", () => {
    const rules = effectiveRules([], ["kicad-project"]);
    expect(detectArtifacts(files, rules).filter((x) => x.ruleId.startsWith("kicad")).map((x) => x.path)).toEqual([
      "hw/power/power.kicad_sch",
      "hw/power/regulator.kicad_sch",
      "hw/scratch/test.kicad_sch",
      "hw/power/power.kicad_pcb",
    ]);
    expect(candidatePaths(files.map((x) => x.path), BUILTIN_ARTIFACT_RULES)).not.toContain("README.md");
  });
});

describe("fillCommand", () => {
  it("fills placeholders, including a target built from the file", () => {
    const kicad = BUILTIN_ARTIFACT_RULES[0]!;
    expect(fillCommand(kicad.preview!, "/w/hw/power.kicad_pro", "/tmp/o")).toEqual({
      argv: ["kicad-cli", "sch", "export", "svg", "--output", "/tmp/o", "/w/hw/power.kicad_sch"],
      target: "/w/hw/power.kicad_sch",
    });
    expect(fillCommand({ command: ["tool", "{file}", "{out}\\x"], target: null }, "C:\\w\\a.sch", "C:\\t").argv).toEqual(["tool", "C:\\w\\a.sch", "C:\\t\\x"]);
  });
});
