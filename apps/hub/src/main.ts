import { startHub } from "./hub.ts";

// node:sqlite prints an ExperimentalWarning on Node 22; it is expected here.
process.removeAllListeners("warning");
process.on("warning", (w) => {
  if (w.name === "ExperimentalWarning" && /SQLite/i.test(w.message)) return;
  console.warn(w);
});

const port = Number(process.env.PROJAI_PORT ?? 4317);
const hub = await startHub({ port });

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    void hub.close().then(() => process.exit(0));
  });
}
