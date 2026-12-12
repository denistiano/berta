import { defineConfig } from "vite";

// GitHub Pages serves the site from /berta/. Locally we use "/".
export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  build: { outDir: "dist", sourcemap: false, chunkSizeWarningLimit: 1500 },
  test: { include: ["tests/**/*.test.ts"], testTimeout: 60000 },
} as any);
