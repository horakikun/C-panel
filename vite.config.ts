import path from "path";
import { fileURLToPath } from "url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  server: {
    host: true,
    port: 5173,
    // Allow the panel to be opened through a proxied preview host (*.e2b.app)
    // as well as any LAN address — without this Vite answers 403.
    allowedHosts: true,
    // Same-origin in development: the browser calls /api/... on the dev server
    // and Vite forwards it to the Horeki agent (systemd horeki-api, 127.0.0.1:8091).
    proxy: {
      "/api": {
        target: process.env.HOREKI_API_URL || "http://127.0.0.1:8091",
        changeOrigin: false,
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
});
