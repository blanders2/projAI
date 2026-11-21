import path from "node:path";
import { app, BrowserWindow, shell } from "electron";
import { startHub, type RunningHub } from "@projai/hub";

// node:sqlite prints an ExperimentalWarning; expected.
process.removeAllListeners("warning");

// Bundled to CJS: tell the hub where its siblings are.
process.env.PROJAI_HOSTD_BUNDLE ??= path.join(__dirname, "hostd.cjs");

let hub: RunningHub | null = null;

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
  hub ??= await startHub({
    port: 0, // any free port; the UI is loaded from it directly
    webDist: path.join(__dirname, "web"),
  });

  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: "#1a1a1a",
    title: "projAI",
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
  await win.loadURL(`${hub.url}/?shell=desktop&os=${process.platform}`);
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
