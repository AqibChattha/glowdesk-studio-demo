import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // `npm run dev` proxies /api to the Pages Functions (`npm run dev:functions`, 127.0.0.1 only)
  server: { proxy: { "/api": "http://127.0.0.1:8788" } },
});
