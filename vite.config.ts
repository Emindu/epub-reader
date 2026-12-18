import { defineConfig } from "vite";
import { rmSync } from "node:fs";
import { resolve } from "node:path";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
// The Tiny Voca assets are local files (about 55 MB). Let the webview keep them
// (and the compiled WebAssembly) between launches instead of re-checking each one.
const cacheVocaAssets = {
  name: "cache-voca-assets",
  configureServer(server: any) {
    server.middlewares.use("/voca", (_req: any, res: any, next: () => void) => {
      res.setHeader("Cache-Control", "public, max-age=86400");
      next();
    });
  },
};

// public/voca/ is only for `tauri dev`. Release builds leave it out (it was ~118 MB
// that Tauri brotli-compressed into the binary on every build); the app downloads
// it on first use instead: src/voca-assets.ts, src/voca-manifest.json.
const dropVocaFromBuild = {
  name: "drop-voca-from-build",
  apply: "build" as const,
  closeBundle() {
    rmSync(resolve(__dirname, "dist/voca"), { recursive: true, force: true });
  },
};

export default defineConfig(async () => ({
  plugins: [cacheVocaAssets, dropVocaFromBuild],
  // Tesseract resolves language files by code under langPath.
  build: { rollupOptions: { output: {
    assetFileNames: asset => asset.names.includes('eng.traineddata.gz')
      ? 'assets/ocr/eng.traineddata.gz' : 'assets/[name]-[hash][extname]',
  } } },
  // Let Rollup omit the desktop UI, icons and extra fonts from mobile builds.
  envPrefix: ["VITE_", "TAURI_ENV_PLATFORM"],

  // Module workers (voca, piper-wasm). piper-tts-web code-splits, which the
  // default "iife" worker format can't do.
  worker: {
    format: "es" as const,
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1520,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1521,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
