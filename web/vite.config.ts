import { defineConfig, type Plugin } from 'vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';
// @ts-expect-error plain ESM helper with no type declarations
import { articleMiddleware } from './server/article-proxy.mjs';

// Mounts the same article importer the production server uses, so "Save
// article" works under `npm run dev` too.
const articleApi = (): Plugin => ({
  name: 'read-article-api',
  configureServer(server) {
    server.middlewares.use(articleMiddleware);
  },
  configurePreviewServer(server) {
    server.middlewares.use(articleMiddleware);
  },
});

export default defineConfig({
  plugins: [articleApi(),viteStaticCopy({targets:[{src:'../public/voca',dest:'.'}]})],
  resolve:{dedupe:['pdfjs-dist','lucide','onnxruntime-web','tesseract.js','tesseract.js-core','@tesseract.js-data/eng']},
  optimizeDeps:{include:['onnxruntime-web/wasm','pdfjs-dist/web/pdf_viewer.mjs','tesseract.js','lucide']},
  server:{fs:{allow:['.','../src','../public/voca']}},
  build: {
    target: 'es2022',
    rollupOptions:{output:{assetFileNames:asset=>asset.names.includes('eng.traineddata.gz')
      ?'assets/ocr/eng.traineddata.gz':'assets/[name]-[hash][extname]'}},
  },
  worker: {
    format: 'es',
  },
});
