import { describe, expect, it } from "vitest";
import { cloneFolderName, defaultWorkspacePath, slugify, validBranchName, workItemBranch, workspaceDirName } from "./workspaces.ts";

describe("workspace names", () => {
  it("slugs titles and keeps whole words", () => {
    expect(slugify("Login times out (Safari 17)!")).toBe("login-times-out-safari-17");
    expect(slugify("Über café déjà vu")).toBe("uber-cafe-deja-vu");
    expect(slugify("a very long title that goes on and on beyond the limit", 20)).toBe("a-very-long-title");
  });

  it("names folders and branches from the item", () => {
    expect(workspaceDirName({ ref: "acme/shop#123", title: "Login times out" })).toBe("123-login-times-out");
    expect(workspaceDirName({ ref: "local", title: "Tidy the docs" })).toBe("tidy-the-docs");
    expect(workItemBranch({ ref: "#9", title: "Crash on start", kind: "Bug" })).toBe("fix/9-crash-on-start");
    expect(workItemBranch({ ref: "#10", title: "Dark mode", kind: "Feature" })).toBe("feature/10-dark-mode");
    expect(defaultWorkspacePath("~/projai-work/", "Shop App", { ref: "#9", title: "Crash" })).toBe("~/projai-work/shop-app/9-crash");
    expect(defaultWorkspacePath("C:\\work", "Shop", { ref: "#9", title: "Crash" })).toBe("C:\\work\\shop\\9-crash");
  });

  it("checks branch names like git", () => {
    for (const ok of ["fix/9-crash", "feature/a.b", "main"]) expect(validBranchName(ok)).toBe(true);
    for (const bad of ["", "a..b", "a b", "-x", "x/", "x.lock", "a/.b", "a~b", "a:b", "@"]) expect(validBranchName(bad)).toBe(false);
  });

  it("names clone folders after the remote", () => {
    expect(cloneFolderName("git@github.com:acme/shop-api.git")).toBe("shop-api");
    expect(cloneFolderName("https://github.com/acme/web/")).toBe("web");
    expect(cloneFolderName("/srv/git/tools.git")).toBe("tools");
  });
});
