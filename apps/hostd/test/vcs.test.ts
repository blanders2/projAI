import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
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
    expect(VCSES.map((v) => v.kind)).toEqual(["git", "svn"]);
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

const hasSvn = (() => {
  try {
    execFileSync("svnadmin", ["--version", "--quiet"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

// A real repository on disk (svnadmin create), reached over file://, standing in for a server.
describe.skipIf(!hasSvn)("vcs layer: svn", () => {
  const svnTmp = fs.mkdtempSync(path.join(os.tmpdir(), "projai-svn-"));
  const url = pathToFileURL(path.join(svnTmp, "repo")).href;
  const wc = path.join(svnTmp, "wc");
  const other = path.join(svnTmp, "other");
  const svn = (cwd: string, ...args: string[]) => execFileSync("svn", ["--non-interactive", ...args], { cwd, stdio: "pipe" }).toString().trim();
  const svnVcs = vcsFor("svn");
  let first = "";
  afterAll(() => fs.rmSync(svnTmp, { recursive: true, force: true }));

  it("is detected, marked at the root, and reports status with the path, revision and repository identity", async () => {
    execFileSync("svnadmin", ["create", path.join(svnTmp, "repo")]);
    svn(svnTmp, "mkdir", "-q", "--parents", "-m", "layout", `${url}/trunk`, `${url}/branches`);
    svn(svnTmp, "checkout", "-q", `${url}/trunk`, wc);
    fs.mkdirSync(path.join(wc, "src"));
    fs.writeFileSync(path.join(wc, "src/a.txt"), "one\n");
    svn(wc, "add", "-q", "src");
    svn(wc, "commit", "-q", "-m", "first");
    first = "2";
    expect(await detectVcs(wc)).toBe("svn");
    expect(await detectVcs(path.join(wc, "src"))).toBe("svn");
    expect(await markedVcs(wc)).toBe("svn");
    expect(await markedVcs(path.join(wc, "src"))).toBeNull();
    fs.writeFileSync(path.join(wc, "src/a.txt"), "two\n");
    fs.writeFileSync(path.join(wc, "new.txt"), "n\n");
    const st = await svnVcs.status(wc, true);
    const uuid = execFileSync("svnlook", ["uuid", path.join(svnTmp, "repo")]).toString().trim();
    expect(st).toMatchObject({ vcs: "svn", branch: "trunk", upstream: "^/trunk", revision: first, ahead: 0, behind: 0, dirty: 2, fetchError: null, remoteUrl: url, identity: `svn:${uuid}` });
    expect(st.fetchedAt).not.toBeNull();
  });

  it("counts revisions on the server it doesn't have yet, and forgets them after an update", async () => {
    svn(svnTmp, "checkout", "-q", `${url}/trunk`, other);
    fs.writeFileSync(path.join(other, "theirs.txt"), "t\n");
    svn(other, "add", "-q", "theirs.txt");
    svn(other, "commit", "-q", "-m", "theirs");
    expect((await svnVcs.status(wc, false)).behind).toBe(0); // not asked the server yet
    expect((await svnVcs.status(wc, true)).behind).toBe(1);
    svn(wc, "update", "-q");
    expect(await svnVcs.status(wc, false)).toMatchObject({ behind: 0, revision: "3" });
  });

  it("lists files (new folders too), changes since a revision, and files at a revision", async () => {
    fs.mkdirSync(path.join(wc, "newdir"));
    fs.writeFileSync(path.join(wc, "newdir/x.txt"), "x\n");
    expect((await vcsFiles(wc)).sort()).toEqual(["new.txt", "newdir/x.txt", "src/a.txt", "theirs.txt"]);
    const changes = await svnVcs.changes(wc, first);
    expect(changes).toEqual({
      base: first,
      files: [
        { path: "new.txt", status: "?" },
        { path: "newdir/x.txt", status: "?" },
        { path: "src/a.txt", status: "M" },
        { path: "theirs.txt", status: "A" },
      ],
    });
    // Without a base: since the working copy's revision, so only what changed here.
    expect((await svnVcs.changes(wc, null)).files.map((f) => f.path)).toEqual(["new.txt", "newdir/x.txt", "src/a.txt"]);
    const shown = await svnVcs.show(wc, first, ["src/a.txt", "theirs.txt"]);
    expect(shown.files.map((f) => [f.rel, f.data && Buffer.from(f.data, "base64").toString()])).toEqual([
      ["src/a.txt", "one\n"],
      ["theirs.txt", null],
    ]);
    await expect(svnVcs.show(wc, "--force", ["a"])).rejects.toThrow(/Not a revision/);
  });

  it("makes a branch on the server only when asked, checks it out, and removes the checkout", async () => {
    const dir = path.join(svnTmp, "wc.worktrees", "feature-x");
    await expect(svnVcs.checkoutAdd(wc, dir, "feature/x")).rejects.toThrow(`NEEDS_SERVER_BRANCH ${url}/branches/feature-x:`);
    expect(svn(svnTmp, "list", `${url}/branches`)).toBe("");
    expect(await svnVcs.checkoutAdd(wc, dir, "feature/x", { serverBranch: true })).toEqual({ dir, newBranch: true });
    expect(svn(svnTmp, "list", `${url}/branches`)).toBe("feature-x/");
    expect(await svnVcs.status(dir, false)).toMatchObject({ branch: "branches/feature-x", dirty: 0 });
    fs.writeFileSync(path.join(dir, "wip.txt"), "w\n");
    expect(await svnVcs.checkoutState(dir)).toEqual({ dirty: 1, unpushed: 0 });
    await expect(svnVcs.checkoutRemove(wc, dir, false)).rejects.toThrow(/uncommitted/);
    await expect(svnVcs.checkoutRemove(wc, path.join(dir, ".."), true)).rejects.toThrow(/isn't an SVN checkout's top folder/);
    await svnVcs.checkoutRemove(wc, dir, true);
    expect(fs.existsSync(dir)).toBe(false);
    // The branch stays on the server: checking it out again makes nothing new.
    expect(await svnVcs.checkoutAdd(wc, dir, "feature/x")).toEqual({ dir, newBranch: false });
    expect(await svnVcs.checkoutAdd(wc, path.join(svnTmp, "t"), "trunk")).toEqual({ dir: path.join(svnTmp, "t"), newBranch: false });
  });
});
