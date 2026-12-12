import { defineConfig } from "vite";

// GitHub Pages serves the site from /berta/. Locally we use "/".
export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  build: { outDir: "dist", sourcemap: false, chunkSizeWarningLimit: 1500 },
  // the Whisper worker imports transformers.js; keep workers as ES modules
  worker: { format: "es" },
  // transformers.js ships its own ONNX Runtime loader; pre-bundling it breaks the WASM paths
  optimizeDeps: { exclude: ["@huggingface/transformers"] },
  test: { include: ["tests/**/*.test.ts"], testTimeout: 60000 },
} as any);
