// Verifies that launch() hands programs (and, on Windows, batch files run by cmd.exe) their arguments unchanged.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findOnPath, launch } from "../src/actions.ts";

// What an ssh command for another computer looks like, plus what cmd.exe and Windows would act on.
const ARGS = ["-t", "lab", `cd '/srv/my api' && exec '/usr/bin/claude' '--' 'fix "a"; 100% & more'`, 'he said "x & y', "%PATH%", "C:\\dir\\", "", "a^b|c<d>!"];

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-launch-"));
  fs.writeFileSync(path.join(tmp, "record.mjs"), `import fs from "node:fs";\nfs.writeFileSync(process.env.LAUNCH_OUT, JSON.stringify(process.argv.slice(2)));\n`);
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function received(cmd: string, pre: string[], out: string) {
  process.env.LAUNCH_OUT = out;
  await launch(cmd, [...pre, ...ARGS], { cwd: tmp });
  const end = Date.now() + 15_000;
  while (!fs.existsSync(out) || !fs.readFileSync(out, "utf8")) {
    if (Date.now() > end) throw new Error("the launched program didn't run");
    await new Promise((r) => setTimeout(r, 50));
  }
  return JSON.parse(fs.readFileSync(out, "utf8")) as string[];
}

describe("launch", () => {
  it("passes a program its arguments as they are", async () => {
    expect(await received(process.execPath, [path.join(tmp, "record.mjs")], path.join(tmp, "direct.json"))).toEqual(ARGS);
  });

  it.runIf(process.platform === "win32")("runs a batch file on PATH through cmd.exe with its arguments whole", async () => {
    const bin = path.join(tmp, "my bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "record.cmd"), `@"${process.execPath}" "${path.join(tmp, "record.mjs")}" %*\r\n`);
    const saved = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${saved}`;
    try {
      expect(findOnPath("record")).toBe(path.join(bin, "record.cmd"));
      expect(await received("record", [], path.join(tmp, "batch.json"))).toEqual(ARGS);
    } finally {
      process.env.PATH = saved;
    }
  });
});
