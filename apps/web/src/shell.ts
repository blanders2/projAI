/**
 * Detects whether the UI runs inside the projAI desktop shell (Electron) and
 * on which OS, and records it as classes on <html>:
 *   desktop  os-linux | os-win32 | os-darwin
 * styles.css uses them to turn the top bars into the window's title bar.
 *
 * The shell passes ?shell=desktop&os=<platform> on first load; it is kept in
 * sessionStorage so in-app navigation and reloads keep it.
 */
const KEY = "projai.shell";

function detect(): { desktop: boolean; os: string | null } {
  const q = new URLSearchParams(location.search);
  if (q.get("shell") === "desktop") {
    const v = { desktop: true, os: q.get("os") };
    try {
      sessionStorage.setItem(KEY, JSON.stringify(v));
    } catch {
      /* storage unavailable */
    }
    return v;
  }
  try {
    const saved = sessionStorage.getItem(KEY);
    if (saved) return JSON.parse(saved) as { desktop: boolean; os: string | null };
  } catch {
    /* ignore */
  }
  return { desktop: false, os: null };
}

export const shell = detect();

export function applyShellClasses() {
  const root = document.documentElement;
  root.classList.toggle("desktop", shell.desktop);
  if (shell.os) root.classList.add(`os-${shell.os}`);
}
