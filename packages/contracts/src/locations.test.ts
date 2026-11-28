// Joining a location's folder and a relative path with that computer's separator (used by Compare).
import { describe, expect, it } from "vitest";
import { joinLocationPath } from "./locations.ts";

describe("joinLocationPath", () => {
  it("uses the computer's separator", () => {
    expect(joinLocationPath("/srv/api", "src/x.ts")).toBe("/srv/api/src/x.ts");
    expect(joinLocationPath("C:\\src\\api", "src/x.ts")).toBe("C:\\src\\api\\src\\x.ts");
    expect(joinLocationPath("/srv/api/", ".")).toBe("/srv/api/");
  });
});
