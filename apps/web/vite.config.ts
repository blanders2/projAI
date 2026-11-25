import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const hub = process.env.PROJAI_HUB ?? "http://127.0.0.1:4317";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5317,
    strictPort: true,
    proxy: { "/ws": { target: hub.replace(/^http/, "ws"), ws: true }, "/api": { target: hub } },
  },
});
