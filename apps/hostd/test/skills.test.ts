import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readSkills, scanSkills } from "../src/skills.ts";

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

  it("reads them under their names", async () => {
    const { files } = await readSkills(lib);
    expect(files.map((f) => f.rel)).toEqual(["release-notes/SKILL.md", "pdf/SKILL.md", "pdf/scripts/fill.py"]);
  });
});
