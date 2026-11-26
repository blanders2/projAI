#!/usr/bin/env node
// Adds projAI to the Linux app menu (or removes it): `pnpm app:install` / `pnpm app:uninstall`.
// Writes ~/.local/share/applications/projai.desktop and installs the icon into the user's
// hicolor theme. The entry starts this checkout's Electron app directly (no terminal, no pnpm),
// which attaches to the background service when it is running.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appDir = path.join(repo, "apps", "desktop");
const electron = path.join(appDir, "node_modules", "electron", "dist", "electron");
const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
const entryPath = path.join(data, "applications", "projai.desktop");
const pub = path.join(repo, "apps", "web", "public");
const icons = { "192x192": path.join(pub, "icon-192.png"), "512x512": path.join(pub, "icon-512.png"), scalable: path.join(pub, "icon.svg") };
const iconDir = (size) => path.join(data, "icons", "hicolor", size, "apps");
// Desktop shells cache icons by name (GNOME until you log out), so a new artwork gets a new name: "projai-<hash>".
const iconName = () =>
  `projai-${createHash("sha256")
    .update(Object.values(icons).map((f) => fs.readFileSync(f)).reduce((a, b) => Buffer.concat([a, b])))
    .digest("hex")
    .slice(0, 8)}`;

/** Removes projAI's icons (every version) from the user's hicolor theme. */
function removeIcons() {
  for (const size of Object.keys(icons)) {
    const dir = iconDir(size);
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (/^projai(-[0-9a-f]{8})?\.(png|svg)$/.test(f)) fs.rmSync(path.join(dir, f), { force: true });
  }
}

/** Desktop Entry Exec quoting: wrap in double quotes, escape `"`, `` ` ``, `$` and `\`. */
const q = (s) => `"${s.replace(/(["`$\\])/g, "\\$1")}"`;

function refreshCaches() {
  for (const [cmd, args] of [
    ["update-desktop-database", [path.dirname(entryPath)]],
    ["gtk-update-icon-cache", ["-f", "-t", path.join(data, "icons", "hicolor")]],
  ]) {
    try {
      execFileSync(cmd, args, { stdio: "ignore" });
    } catch {
      /* optional tools; menus pick the entry up anyway */
    }
  }
}

function install() {
  if (process.platform !== "linux") {
    console.error(`App menu entries are Linux-only for now (this is ${process.platform}).`);
    return 1;
  }
  if (!fs.existsSync(path.join(appDir, "dist", "main.cjs"))) {
    console.error("Build projAI first: pnpm build");
    return 1;
  }
  if (!fs.existsSync(electron)) {
    // Electron 44+ downloads its binary on demand, not at install time.
    execFileSync(process.execPath, [path.join(appDir, "node_modules", "electron", "install.js")], { stdio: "inherit" });
  }
  const icon = iconName();
  removeIcons();
  for (const [size, src] of Object.entries(icons)) {
    fs.mkdirSync(iconDir(size), { recursive: true });
    fs.copyFileSync(src, path.join(iconDir(size), `${icon}${path.extname(src)}`));
  }
  const entry = [
    "[Desktop Entry]",
    "Type=Application",
    "Name=projAI",
    "GenericName=Coding agents",
    "Comment=Agent sessions across your projects and machines",
    `Exec=${q(electron)} ${q(appDir)}`,
    `Path=${repo}`,
    `Icon=${icon}`,
    "Terminal=false",
    "Categories=Development;IDE;",
    "Keywords=claude;gemini;opencode;grok;agent;ai;",
    "StartupNotify=true",
    // Must match the window's WM_CLASS / Wayland app id, set in apps/desktop/src/main.ts.
    "StartupWMClass=projai",
    "",
  ].join("\n");
  fs.mkdirSync(path.dirname(entryPath), { recursive: true });
  fs.writeFileSync(entryPath, entry, { mode: 0o755 });
  refreshCaches();
  console.log(`Added projAI to your app menu (${entryPath}).`);
  console.log("It runs this checkout, so after `git pull && pnpm build` the menu entry opens the new version");
  console.log("(run this again when the icon changes).");
  return 0;
}

function uninstall() {
  fs.rmSync(entryPath, { force: true });
  removeIcons();
  refreshCaches();
  console.log("Removed projAI from your app menu.");
  return 0;
}

const cmd = process.argv[2];
process.exit(cmd === "install" ? install() : cmd === "uninstall" ? uninstall() : (console.error("Usage: app-entry.mjs install | uninstall"), 1));
