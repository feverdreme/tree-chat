import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { DEFAULT_PORT } from "./shared/api.ts";

// In development Vite serves the web app on :5173 and forwards /api to the
// Node server on DEFAULT_PORT (see server/main.ts).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": { target: `http://127.0.0.1:${DEFAULT_PORT}`, changeOrigin: true } },
  },
  build: { outDir: "dist" },
});
