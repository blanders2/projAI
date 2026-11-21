import path from "node:path";
import { app, BrowserWindow, shell } from "electron";
import { startHub, type RunningHub } from "@projai/hub";

// node:sqlite prints an ExperimentalWarning; expected.
process.removeAllListeners("warning");

// Bundled to CJS: tell the hub where its siblings are.
process.env.PROJAI_HOSTD_BUNDLE ??= path.join(__dirname, "hostd.cjs");

let hub: RunningHub | null = null;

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
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  // Links to the outside world open in the real browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
  await win.loadURL(hub.url);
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
