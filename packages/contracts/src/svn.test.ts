import { describe, expect, it } from "vitest";
import { countSvnLog, parseSvnInfo, parseSvnStatus, parseSvnSummarize, svnBranchPath, svnIsDirty, svnStatusLetter } from "./svn.ts";

// Output as svn 1.14 prints it.
const INFO = `<?xml version="1.0" encoding="UTF-8"?>
<info>
<entry
   kind="dir"
   path="."
   revision="7">
<url>https://svn.example.com/repo/branches/fix-1</url>
<relative-url>^/branches/fix-1</relative-url>
<repository>
<root>https://svn.example.com/repo</root>
<uuid>5d7b3d55-f56e-471e-9696-f1211f82be3f</uuid>
</repository>
<commit
   revision="5">
<author>me</author>
</commit>
</entry>
</info>`;

const STATUS = `<?xml version="1.0" encoding="UTF-8"?>
<status>
<target
   path=".">
<entry
   path="new.txt">
<wc-status
   props="none"
   item="unversioned">
</wc-status>
</entry>
<entry
   path="src\\a&amp;b.txt">
<wc-status
   props="none"
   item="modified"
   revision="2">
<commit
   revision="2">
<author>root</author>
</commit>
</wc-status>
<repos-status
   props="none"
   item="modified"/>
</entry>
<entry
   path="docs">
<wc-status
   props="modified"
   item="normal"
   revision="2">
</wc-status>
</entry>
<entry
   path="vendor">
<wc-status
   props="none"
   item="external">
</wc-status>
</entry>
<against
   revision="9"/>
</target>
</status>`;

describe("svn output", () => {
  it("reads svn info", () => {
    expect(parseSvnInfo(INFO)).toEqual({
      url: "https://svn.example.com/repo/branches/fix-1",
      root: "https://svn.example.com/repo",
      path: "branches/fix-1",
      uuid: "5d7b3d55-f56e-471e-9696-f1211f82be3f",
      revision: "7",
      lastChanged: "5",
    });
    expect(() => parseSvnInfo("<info></info>")).toThrow();
  });

  it("reads svn status, with escaped names and Windows separators, and counts local changes", () => {
    const entries = parseSvnStatus(STATUS);
    expect(entries).toEqual([
      { path: "new.txt", item: "unversioned", props: "none", repos: null },
      { path: "src/a&b.txt", item: "modified", props: "none", repos: "modified" },
      { path: "docs", item: "normal", props: "modified", repos: null },
      { path: "vendor", item: "external", props: "none", repos: null },
    ]);
    expect(entries.filter(svnIsDirty).map((e) => e.path)).toEqual(["new.txt", "src/a&b.txt", "docs"]);
  });

  it("reads diff --summarize, logs, and status letters", () => {
    const xml = `<diff><paths>
<path
   props="none"
   kind="file"
   item="added">src/a.txt</path>
<path
   kind="dir"
   item="none"
   props="modified">.</path>
<path
   props="none"
   kind="file"
   item="deleted">we&amp;ird @name.txt</path>
</paths></diff>`;
    expect(parseSvnSummarize(xml)).toEqual([
      { path: "src/a.txt", item: "added", props: "none", kind: "file" },
      { path: ".", item: "none", props: "modified", kind: "dir" },
      { path: "we&ird @name.txt", item: "deleted", props: "none", kind: "file" },
    ]);
    expect(countSvnLog(`<log><logentry\n revision="3"></logentry><logentry\n revision="4"></logentry></log>`)).toBe(2);
    expect(["added", "deleted", "missing", "unversioned", "conflicted", "replaced", "modified"].map(svnStatusLetter).join("")).toBe("ADD?UMM");
  });

  it("puts new branches under branches/ unless a path is given", () => {
    expect(svnBranchPath("fix/123-crash")).toBe("branches/fix-123-crash");
    expect(svnBranchPath("branches/release-2")).toBe("branches/release-2");
    expect(svnBranchPath("^/trunk")).toBe("trunk");
  });
});
