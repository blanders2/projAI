import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runLocationTool } from "../src/locationFiles.ts";

/** projAI's location tools, as hostd runs them on the computer holding a location. */

const root = fs.mkdtempSync(path.join(os.tmpdir(), "projai-loc-"));
fs.mkdirSync(path.join(root, "src"));
fs.writeFileSync(path.join(root, "src", "api.ts"), "export const port = 80;\nexport const host = 'x';\n");
fs.writeFileSync(path.join(root, "README.md"), "# API\nport docs\n");
fs.writeFileSync(path.join(os.tmpdir(), "projai-loc-outside.txt"), "secret");
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const run = (tool: Parameters<typeof runLocationTool>[1], input: Record<string, unknown>) => runLocationTool(root, tool, input);

describe("location tools", () => {
  it("lists, reads with line numbers, and searches", async () => {
    expect((await run("list_files", {})).text.split("\n")).toEqual(["README.md", "src/api.ts"]);
    expect((await run("list_files", { pattern: "*.ts" })).text).toBe("src/api.ts");
    expect((await run("read_file", { path: "src/api.ts", offset: 2, limit: 1 })).text).toBe("     2\texport const host = 'x';\n… 1 more lines (offset 3)");
    expect((await run("read_file", { path: "src" })).text).toBe("api.ts");
    expect((await run("search_files", { pattern: "port =", glob: "*.ts" })).text).toBe("src/api.ts:1: export const port = 80;");
    expect((await run("search_files", { pattern: "PORT\\b", ignore_case: true })).text.split("\n")).toHaveLength(3);
  });

  it("edits only unique text, and writes new files", async () => {
    expect(await run("edit_file", { path: "src/api.ts", old_string: "export const", new_string: "const" })).toMatchObject({ isError: true, text: expect.stringMatching(/appears 2 times/) });
    expect(await run("edit_file", { path: "src/api.ts", old_string: "port = 80", new_string: "port = 8080" })).toEqual({ isError: false, text: "Edited src/api.ts (1 replacement)." });
    expect(fs.readFileSync(path.join(root, "src", "api.ts"), "utf8")).toContain("port = 8080");
    expect((await run("write_file", { path: "src/new/util.ts", content: "x" })).text).toBe("Created src/new/util.ts (1 bytes).");
    // The listing sees the new file at once.
    expect((await run("list_files", { pattern: "util.ts" })).text).toBe("src/new/util.ts");
  });

  it("runs commands in the location's folder", async () => {
    const r = await run("run_command", { command: "pwd && exit 3" });
    expect(r.text).toBe(`${fs.realpathSync(root)}\nExit code 3.`);
  });

  it("refuses paths outside the location", async () => {
    for (const p of ["../projai-loc-outside.txt", "/etc/hostname"]) {
      expect(await run("read_file", { path: p })).toMatchObject({ isError: true, text: expect.stringMatching(/outside this location/) });
    }
    expect(await run("write_file", { path: "../x.txt", content: "no" })).toMatchObject({ isError: true });
    expect(await runLocationTool(path.join(root, "gone"), "list_files", {})).toMatchObject({ isError: true, text: expect.stringMatching(/isn't there/) });
  });
});
