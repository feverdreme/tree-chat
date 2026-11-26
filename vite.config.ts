import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development Vite serves the web app on :5173 and forwards /api to the
// Node server on :8787 (see server/main.ts).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": { target: "http://127.0.0.1:8787", changeOrigin: true } },
  },
  build: { outDir: "dist" },
});
