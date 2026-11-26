import { describe, expect, it } from "vitest";
import { joinLocationPath, locationContext, locationLabels, splitLocationMention } from "./locations.ts";

describe("locationLabels", () => {
  it("uses names, adding the computer only where two share one", () => {
    const labels = locationLabels([
      { repoId: "a", name: "app", computer: "laptop" },
      { repoId: "b", name: "app", computer: "lab server" },
      { repoId: "c", name: "my docs", computer: "laptop" },
    ]);
    expect([...labels.values()]).toEqual(["app-laptop", "app-lab-server", "my-docs"]);
  });

  it("numbers what is still the same", () => {
    const labels = locationLabels([
      { repoId: "a", name: "app", computer: "x" },
      { repoId: "b", name: "app", computer: "x" },
    ]);
    expect([...labels.values()]).toEqual(["app-x", "app-x-2"]);
  });
});

describe("locationContext", () => {
  it("says nothing without other locations, and explains the tools for other computers", () => {
    const main = { label: "web", computer: "laptop", path: "/src/web" };
    expect(locationContext(main, [])).toBe("");
    const text = locationContext(main, [
      { repoId: "b", label: "docs", computer: "laptop", path: "/src/docs", kind: "folder", remote: false },
      { repoId: "c", label: "api", computer: "lab", path: "/srv/api", kind: "git", remote: true },
    ]);
    expect(text).toContain("- docs: /src/docs, an additional working directory on the same computer");
    expect(text).toContain("- api: /srv/api on lab, another computer.");
    expect(text).toContain("projai_locations tools");
    expect(text).toContain("@docs:README.md");
  });
});

describe("splitLocationMention", () => {
  it("splits label:path for known labels only", () => {
    expect(splitLocationMention("api:src/x.ts", ["api"])).toEqual({ label: "api", path: "src/x.ts" });
    expect(splitLocationMention("API:/x", ["api"])).toEqual({ label: "api", path: "x" });
    expect(splitLocationMention("api:", ["api"])).toEqual({ label: "api", path: "." });
    expect(splitLocationMention("src/x.ts", ["api"])).toBeNull();
    expect(splitLocationMention("C:\\x", ["C"])).toBeNull();
    expect(splitLocationMention("other:x", ["api"])).toBeNull();
  });
});

describe("joinLocationPath", () => {
  it("uses the computer's separator", () => {
    expect(joinLocationPath("/srv/api", "src/x.ts")).toBe("/srv/api/src/x.ts");
    expect(joinLocationPath("C:\\src\\api", "src/x.ts")).toBe("C:\\src\\api\\src\\x.ts");
    expect(joinLocationPath("/srv/api/", ".")).toBe("/srv/api/");
  });
});
