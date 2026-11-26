import path from "node:path";
import { app, BrowserWindow, shell } from "electron";
import { startHub, type RunningHub } from "@projai/hub";

// node:sqlite prints an ExperimentalWarning; expected.
process.removeAllListeners("warning");

// Linux: give the window its own WM_CLASS so docks group it under the projAI launcher instead of the generic
// "Electron". Lowercase, because Chromium lowercases it anyway (a "projAI" here came out as "projai"), and it then
// matches projai.desktop's name and StartupWMClass=projai, which Wayland's app id (from desktopName) also uses.
app.setName("projAI");
if (process.platform === "linux") app.commandLine.appendSwitch("class", "projai");

// Bundled to CJS: tell the hub where its siblings are.
process.env.PROJAI_HOSTD_BUNDLE ??= path.join(__dirname, "hostd.cjs");

/** A hub we started ourselves (null when attached to the background service). */
let hub: RunningHub | null = null;
let hubUrl: string | null = null;
const HUB_PORT = Number(process.env.PROJAI_PORT ?? 4317);

/** Is a projAI hub (e.g. the background service) already answering on the standard port? */
async function findRunningHub(): Promise<string | null> {
  const url = `http://127.0.0.1:${HUB_PORT}`;
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(800) });
    const body = (await res.json()) as { app?: string };
    return body.app === "projai" ? url : null;
  } catch {
    return null;
  }
}

/**
 * Attach to the background service if it runs; otherwise run the hub inside
 * this app (it then stops when the app quits). The in-app hub takes the
 * standard port so that two hubs never share one database.
 */
async function ensureHub(): Promise<string> {
  if (hubUrl) return hubUrl;
  const running = await findRunningHub();
  if (running) return (hubUrl = running);
  const webDist = path.join(__dirname, "web");
  try {
    hub = await startHub({ port: HUB_PORT, webDist });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
    hub = await startHub({ port: 0, webDist }); // something else owns the port
  }
  return (hubUrl = hub.url);
}

/** Height of the app's top bar; the native window buttons are drawn inside it. */
const TITLEBAR_HEIGHT = 44;

/**
 * No OS title bar and no File/Edit/View menu row: the app's own top bars
 * double as the title bar (same approach as T3 Code).
 * - macOS: traffic lights inset into the sidebar's top bar.
 * - Windows/Linux: Electron draws min/max/close over the top-right corner
 *   (Window Controls Overlay); the page reserves that space via CSS env().
 */
function titleBarOptions(): Electron.BrowserWindowConstructorOptions {
  if (process.platform === "darwin") {
    return { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: TITLEBAR_HEIGHT / 2 - 7 } };
  }
  return {
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#01000000", // transparent; #00000000 misbehaves on Linux
      symbolColor: "#e5e5e5",
      height: TITLEBAR_HEIGHT,
    },
  };
}

async function createWindow() {
  const url = await ensureHub();

  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: "#1a1a1a",
    title: "projAI",
    // The app icon (taskbar, window switcher) on Linux and Windows; macOS takes it from the app bundle.
    icon: path.join(__dirname, "web", "icon-512.png"),
    autoHideMenuBar: true,
    ...titleBarOptions(),
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  // Links to the outside world open in the real browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
  // Tell the UI it is inside the desktop shell, and on which OS, so it can
  // make its top bars draggable and leave room for the window buttons.
  await win.loadURL(`${url}/?shell=desktop&os=${process.platform}`);
}

app.whenReady().then(createWindow).catch((err) => {
  console.error(err);
  app.exit(1);
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) void createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

let quitting = false;
app.on("before-quit", (e) => {
  if (quitting || !hub) return;
  quitting = true;
  e.preventDefault();
  void hub.close().finally(() => app.quit());
});
