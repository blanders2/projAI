import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { installSkills, readSkills, scanSkills } from "../src/skills.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-skills-"));
const oldHome = process.env.HOME;
process.env.HOME = path.join(tmp, "home");
afterAll(() => {
  process.env.HOME = oldHome;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function skill(dir: string, name: string, description: string, extra: Record<string, string> = {}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nDo it well.\n`);
  for (const [f, c] of Object.entries(extra)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), c);
  }
}

describe("skill directories", () => {
  const lib = path.join(tmp, "lib");
  skill(path.join(lib, "pdf"), "pdf", "Fill PDF forms", { "scripts/fill.py": "print(1)" });
  skill(path.join(lib, "notes"), "release-notes", "Write release notes");
  fs.mkdirSync(path.join(lib, "not-a-skill"));
  skill(path.join(tmp, "single"), "single", "A folder that is one skill");

  it("finds skill folders, or a folder that is itself a skill", async () => {
    expect((await scanSkills(lib)).skills).toEqual([
      { name: "release-notes", description: "Write release notes", rel: "notes" },
      { name: "pdf", description: "Fill PDF forms", rel: "pdf" },
    ]);
    expect((await scanSkills(path.join(tmp, "single"))).skills).toEqual([{ name: "single", description: "A folder that is one skill", rel: "" }]);
    await expect(scanSkills(path.join(tmp, "missing"))).rejects.toThrow(/isn't a folder/);
  });

  it("reads them under their names and installs them as a Claude Code plugin in ~/.projai/skills", async () => {
    const { skills, files } = await readSkills(lib);
    expect(files.map((f) => f.rel)).toEqual(["release-notes/SKILL.md", "pdf/SKILL.md", "pdf/scripts/fill.py"]);
    const r = await installSkills({ hash: "0123456789abcdef", skills, files });
    expect(r.pluginDir).toBe(path.join(tmp, "home", ".projai", "skills", "0123456789abcdef"));
    expect(JSON.parse(fs.readFileSync(path.join(r.pluginDir, ".claude-plugin", "plugin.json"), "utf8")).name).toBe("projai-skills");
    expect(fs.readFileSync(path.join(r.pluginDir, "skills", "pdf", "scripts", "fill.py"), "utf8")).toBe("print(1)");
    expect(r.skills[1]).toEqual({ name: "pdf", description: "Fill PDF forms", path: path.join(r.pluginDir, "skills", "pdf", "SKILL.md") });
    await expect(installSkills({ hash: "../x", skills, files })).rejects.toThrow(/Bad skill bundle/);
  });
});
