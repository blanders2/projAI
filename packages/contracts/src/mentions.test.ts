import { describe, expect, it } from "vitest";
import { activeMention, fuzzyFiles, mentionText, parseMentions } from "./mentions.ts";

describe("parseMentions", () => {
  it("finds @paths, quoted paths, and ignores e-mail addresses and trailing punctuation", () => {
    expect(parseMentions("look at @src/a.ts, and @\"docs/my notes.md\". mail me@x.com @src/a.ts")).toEqual(["src/a.ts", "docs/my notes.md"]);
    expect(parseMentions("@README.md")).toEqual(["README.md"]);
    expect(parseMentions("(@lib/x.ts)")).toEqual([]); // "(" before @ is not whitespace
    expect(parseMentions("see @lib/x.ts)")).toEqual(["lib/x.ts"]);
    expect(parseMentions("no mentions @ all")).toEqual([]);
  });

  it("round-trips mentionText", () => {
    expect(parseMentions(`${mentionText("a b/c.md")} ${mentionText("x.ts")}`)).toEqual(["a b/c.md", "x.ts"]);
  });
});

describe("activeMention", () => {
  it("reports the mention being typed at the cursor", () => {
    expect(activeMention("fix @src/ap", 11)).toEqual({ start: 4, query: "src/ap" });
    expect(activeMention("@", 1)).toEqual({ start: 0, query: "" });
    expect(activeMention('see @"my do', 11)).toEqual({ start: 4, query: "my do" });
    expect(activeMention("me@x.com", 8)).toBeNull();
    expect(activeMention("@src/a.ts done", 14)).toBeNull();
  });
});

describe("fuzzyFiles", () => {
  const files = ["src/app.ts", "src/components/AppShell.tsx", "apps/web/package.json", "README.md", "docs/architecture.md", "src/util/paths.ts"];
  it("ranks file-name matches first and requires the characters in order", () => {
    expect(fuzzyFiles("app", files, 3)[0]).toBe("src/app.ts");
    expect(fuzzyFiles("arch", files, 5)).toEqual(["docs/architecture.md"]);
    expect(fuzzyFiles("sapts", files, 5)).toContain("src/app.ts");
    expect(fuzzyFiles("zzz", files, 5)).toEqual([]);
  });
  it("lists shallow files first for an empty query", () => {
    expect(fuzzyFiles("", files, 2)).toEqual(["README.md", "src/app.ts"]);
  });
});
