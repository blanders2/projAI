import { describe, expect, it } from "vitest";
import { ghCandidates, githubHostname, parseSshCheck, sshRemoteFor } from "./githubAuth.ts";

describe("githubHostname", () => {
  it("maps API bases to the host gh logs in to", () => {
    expect(githubHostname("https://api.github.com")).toBe("github.com");
    expect(githubHostname("https://ghe.example.com/api/v3")).toBe("ghe.example.com");
    expect(githubHostname("not a url")).toBe("github.com");
  });
});

describe("parseSshCheck", () => {
  const run = (output: string, exitCode: number | null = 255) => parseSshCheck("github.com", { exitCode, output, missing: false });

  it("reads GitHub's greeting as success, although ssh exits 1", () => {
    expect(run("Hi octo! You've successfully authenticated, but GitHub does not provide shell access.", 1)).toMatchObject({ ok: true, user: "octo", hint: null });
  });

  it("explains the usual failures", () => {
    expect(run("git@github.com: Permission denied (publickey).").hint).toMatch(/ssh-keygen -t ed25519/);
    expect(run("Host key verification failed.").message).toMatch(/host key/);
    expect(run("ssh: Could not resolve hostname github.com: Name or service not known").message).toMatch(/Couldn't reach/);
    expect(parseSshCheck("github.com", { exitCode: null, output: "", missing: true }).message).toMatch(/isn't installed/);
    expect(run("something odd").message).toBe("ssh to github.com didn't sign in: something odd");
  });
});

describe("sshRemoteFor", () => {
  it("turns HTTPS remotes on the server into SSH ones", () => {
    expect(sshRemoteFor("https://github.com/octo/app.git", "github.com")).toBe("git@github.com:octo/app.git");
    expect(sshRemoteFor("https://user@github.com/octo/app", "github.com")).toBe("git@github.com:octo/app.git");
    expect(sshRemoteFor("https://gitlab.com/octo/app.git", "github.com")).toBeNull();
    expect(sshRemoteFor("git@github.com:octo/app.git", "github.com")).toBeNull();
  });
});

describe("ghCandidates", () => {
  it("tries PATH first, then the usual install places", () => {
    expect(ghCandidates("darwin", "/Users/me")[0]).toBe("gh");
    expect(ghCandidates("darwin", "/Users/me")).toContain("/opt/homebrew/bin/gh");
    expect(ghCandidates("win32", "C:\\Users\\me")).toContain("C:\\Program Files\\GitHub CLI\\gh.exe");
  });
});
