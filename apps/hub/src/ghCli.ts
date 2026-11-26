import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import { ghCandidates } from "@projai/contracts";

/**
 * The GitHub CLI's login on this computer, for tracker accounts set to use it. The token is asked from `gh` when
 * needed and kept in memory for a few minutes; projAI never stores it.
 */

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; token: Promise<string> }>();

/** `gh` itself: PROJAI_GH (tests), then PATH, then the usual install places (apps started from a dock lack PATH). */
function ghCommands(): string[] {
  const env = process.env.PROJAI_GH;
  if (env) return [env];
  const [onPath, ...rest] = ghCandidates(process.platform, os.homedir());
  return [onPath!, ...rest.filter((p) => existsSync(p))];
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        timeout: 15_000,
        windowsHide: true,
        env: {
          ...process.env,
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
        },
      },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout.trim());
        const e = err as NodeJS.ErrnoException;
        reject(
          Object.assign(new Error(String(stderr || err.message).trim()), {
            code: e.code,
          }),
        );
      },
    );
  });
}

async function fetchToken(hostname: string): Promise<string> {
  let lastMissing = true;
  for (const gh of ghCommands()) {
    try {
      const token = await run(gh, ["auth", "token", "--hostname", hostname]);
      if (token) return token;
      lastMissing = false;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      lastMissing = false;
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `The GitHub CLI isn't logged in to ${hostname} on this computer. Run \`gh auth login${hostname === "github.com" ? "" : ` --hostname ${hostname}`}\` in a terminal, then try again. (${msg.split(/\r?\n/)[0]})`,
      );
    }
  }
  throw new Error(
    lastMissing
      ? "The GitHub CLI (gh) isn't installed on this computer. Install it from https://cli.github.com, run `gh auth login`, then try again."
      : `The GitHub CLI gave no token for ${hostname}. Run \`gh auth login\` in a terminal, then try again.`,
  );
}

/** A token for `hostname` from the GitHub CLI. Failed attempts aren't cached, so fixing the login works at once. */
export function ghToken(hostname: string): Promise<string> {
  const hit = cache.get(hostname);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.token;
  const token = fetchToken(hostname);
  cache.set(hostname, { at: Date.now(), token });
  token.catch(() => cache.delete(hostname));
  return token;
}

/** Forget cached tokens (after `gh auth logout`, the next call asks again). */
export function clearGhTokens() {
  cache.clear();
}
