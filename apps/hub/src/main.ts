import { fileURLToPath } from "node:url";
import { startHub } from "./hub.ts";
import { runServiceCommand } from "./service.ts";

// node:sqlite prints an ExperimentalWarning on Node 22; it is expected here.
process.removeAllListeners("warning");
process.on("warning", (w) => {
  if (w.name === "ExperimentalWarning" && /SQLite/i.test(w.message)) return;
  console.warn(w);
});

const [cmd, sub] = process.argv.slice(2);
if (cmd === "service") {
  process.exit(runServiceCommand(sub, fileURLToPath(import.meta.url)));
}

const port = Number(process.env.PROJAI_PORT ?? 4317);
try {
  const hub = await startHub({ port });
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      void hub.close().then(() => process.exit(0));
    });
  }
} catch (err) {
  if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
    console.error(`Port ${port} is busy: projAI is probably already running (the background service or the desktop app).`);
    process.exit(2);
  }
  throw err;
}
