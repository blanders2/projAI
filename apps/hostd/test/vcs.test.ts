import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { detectVcs, markedVcs, vcsFiles, vcsFor, VCSES } from "../src/vcs/index.ts";

/**
 * The version-control layer (roadmap 16), through its interface only: what every system must do. Stage 18's SVN gets
 * the same checks against a local `svnadmin create` repository.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-vcs-"));
const repo = path.join(tmp, "repo");
const run = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" }).toString().trim();
fs.mkdirSync(path.join(repo, "src"), { recursive: true });
fs.writeFileSync(path.join(repo, "src/a.txt"), "one\n");
fs.writeFileSync(path.join(repo, ".gitignore"), "*.log\n");
run(repo, "init", "-q", "-b", "main");
run(repo, "remote", "add", "origin", "git@github.com:Me/Repo.git");
run(repo, "add", ".");
run(repo, "commit", "-qm", "first");
const first = run(repo, "rev-parse", "HEAD");
fs.mkdirSync(path.join(tmp, "plain"));

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("vcs layer: git", () => {
  const git = vcsFor("git");

  it("is registered, detected (also below the root) and marked only at the root", async () => {
    expect(VCSES.map((v) => v.kind)).toEqual(["git"]);
    expect(await detectVcs(repo)).toBe("git");
    expect(await detectVcs(path.join(repo, "src"))).toBe("git");
    expect(await detectVcs(path.join(tmp, "plain"))).toBeNull();
    expect(await markedVcs(repo)).toBe("git");
    expect(await markedVcs(path.join(repo, "src"))).toBeNull();
  });

  it("reports status with the revision, remote and identity", async () => {
    fs.writeFileSync(path.join(repo, "src/a.txt"), "two\n");
    fs.writeFileSync(path.join(repo, "new.txt"), "n\n");
    fs.writeFileSync(path.join(repo, "debug.log"), "ignored\n");
    expect(await git.status(repo, false)).toMatchObject({
      vcs: "git",
      branch: "main",
      revision: first,
      dirty: 2,
      remoteUrl: "git@github.com:Me/Repo.git",
      identity: "github.com/me/repo",
    });
  });

  it("lists files, changes since a revision, and files at a revision", async () => {
    expect((await vcsFiles(repo)).sort()).toEqual([".gitignore", "new.txt", "src/a.txt"]);
    await expect(vcsFiles(path.join(tmp, "plain"))).rejects.toThrow();
    const changes = await git.changes(repo, first);
    expect(changes).toEqual({ base: first, files: [{ path: "new.txt", status: "?" }, { path: "src/a.txt", status: "M" }] });
    const shown = await git.show(repo, first, ["src/a.txt", "new.txt"]);
    expect(shown.files.map((f) => [f.rel, f.data && Buffer.from(f.data, "base64").toString()])).toEqual([
      ["src/a.txt", "one\n"],
      ["new.txt", null],
    ]);
    await expect(git.show(repo, "--output=x", ["a"])).rejects.toThrow(/Not a revision/);
  });

  it("makes, checks and removes a separate checkout, keeping the branch", async () => {
    const dir = path.join(tmp, "repo.worktrees", "feature-x");
    expect(await git.checkoutAdd(repo, dir, "feature/x")).toEqual({ dir, newBranch: true });
    expect(await git.status(dir, false)).toMatchObject({ branch: "feature/x", revision: first });
    fs.writeFileSync(path.join(dir, "wip.txt"), "w\n");
    expect(await git.checkoutState(dir)).toEqual({ dirty: 1, unpushed: 1 }); // "first" is on no remote
    await expect(git.checkoutRemove(repo, dir, false)).rejects.toThrow();
    await git.checkoutRemove(repo, dir, true);
    expect(fs.existsSync(dir)).toBe(false);
    expect(run(repo, "branch", "--list", "feature/x")).toContain("feature/x");
    // Again on the existing branch: not a new one.
    expect(await git.checkoutAdd(repo, dir, "feature/x")).toEqual({ dir, newBranch: false });
    await git.checkoutRemove(repo, dir, false);
  });
});
