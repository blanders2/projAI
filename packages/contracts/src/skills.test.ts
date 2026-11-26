import { describe, expect, it } from "vitest";
import { parseSkillFrontmatter, skillSlug, skillsContext } from "./skills.ts";

describe("skills", () => {
  it("reads name and description from SKILL.md front matter", () => {
    expect(parseSkillFrontmatter('---\nname: release-notes\ndescription: "Write release notes: from the git log"\n---\n# Body')).toEqual({
      name: "release-notes",
      description: "Write release notes: from the git log",
    });
    expect(parseSkillFrontmatter("---\nname: x\ndescription: >\n  Folded over\n  two lines\n---\n")).toEqual({ name: "x", description: "Folded over two lines" });
    expect(parseSkillFrontmatter("# No front matter")).toEqual({ name: null, description: null });
  });

  it("makes folder-safe names and the note for agents without native skills", () => {
    expect(skillSlug("PDF Tools!")).toBe("pdf-tools");
    expect(skillsContext([])).toBe("");
    expect(skillsContext([{ name: "pdf", description: "Fill PDF forms", path: "/h/.projai/skills/ab/skills/pdf/SKILL.md" }])).toContain(
      "- pdf: Fill PDF forms (/h/.projai/skills/ab/skills/pdf/SKILL.md)",
    );
  });
});
