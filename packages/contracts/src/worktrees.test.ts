import { describe, expect, it } from "vitest";
import { slugify, validBranchName, workItemBranch, workItemSlug, worktreePath } from "./worktrees.ts";

describe("worktree names", () => {
  it("slugs titles and keeps whole words", () => {
    expect(slugify("Login times out (Safari 17)!")).toBe("login-times-out-safari-17");
    expect(slugify("Über café déjà vu")).toBe("uber-cafe-deja-vu");
    expect(slugify("a very long title that goes on and on beyond the limit", 20)).toBe("a-very-long-title");
  });

  it("names branches from the item", () => {
    expect(workItemSlug({ ref: "acme/shop#123", title: "Login times out" })).toBe("123-login-times-out");
    expect(workItemSlug({ ref: "local", title: "Tidy the docs" })).toBe("tidy-the-docs");
    expect(workItemBranch({ ref: "#9", title: "Crash on start", kind: "Bug" })).toBe("fix/9-crash-on-start");
    expect(workItemBranch({ ref: "#10", title: "Dark mode", kind: "Feature" })).toBe("feature/10-dark-mode");
  });

  it("puts worktrees next to their instance, or under a chosen folder", () => {
    expect(worktreePath("/home/me/src/shop", "shop", "fix/9-crash", null, "Shop")).toBe("/home/me/src/shop.worktrees/fix-9-crash");
    expect(worktreePath("C:\\src\\shop\\", "shop", "fix/9-crash", null, "Shop")).toBe("C:\\src\\shop.worktrees\\fix-9-crash");
    expect(worktreePath("/srv/api", "api", "fix/9-crash", "~/wt", "Shop App")).toBe("~/wt/shop-app/fix-9-crash/api");
  });

  it("checks branch names like git", () => {
    for (const ok of ["fix/9-crash", "feature/a.b", "main"]) expect(validBranchName(ok)).toBe(true);
    for (const bad of ["", "a..b", "a b", "-x", "x/", "x.lock", "a/.b", "a~b", "a:b", "@"]) expect(validBranchName(bad)).toBe(false);
  });
});
