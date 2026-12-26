import { defineConfig, type Plugin } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { viteStaticCopy } from 'vite-plugin-static-copy';
// @ts-expect-error plain ESM helper with no type declarations
import { articleMiddleware } from './server/article-proxy.mjs';
// @ts-expect-error plain ESM helper with no type declarations
import { staticServer } from './server/static.mjs';
// @ts-expect-error plain ESM helper with no type declarations
import { packDist } from './compress.mjs';

const dist = fileURLToPath(new URL('./dist', import.meta.url));

// Mounts the same article importer the production server uses, so "Save
// article" works under `npm run dev` too.
const articleApi = (): Plugin => ({
  name: 'read-article-api',
  configureServer(server) {
    server.middlewares.use(articleMiddleware);
  },
  configurePreviewServer(server) {
    server.middlewares.use(articleMiddleware);
    const serve = staticServer(dist);
    server.middlewares.use((req, res) => { serve(req, res).catch(() => { res.statusCode = 500; res.end(); }); });
  },
});

const offlineShell = (): Plugin => ({
  name: 'read-offline-shell',
  apply: 'build',
  enforce: 'post',
  generateBundle(_options, bundle) {
    const shell = new Set(['/', '/manifest.webmanifest', '/icon.png', '/icon-192.png']);
    const visit = (file: string) => {
      if (shell.has('/' + file)) return;
      const output = bundle[file];
      if (!output) return;
      shell.add('/' + file);
      if (output.type === 'chunk') output.imports.forEach(visit);
    };
    for (const output of Object.values(bundle)) {
      if ((output.type === 'chunk' && (output.isEntry || /^(live|sync|passage)-/.test(output.fileName.split('/').at(-1) || ''))) ||
          output.fileName.endsWith('.css')) visit(output.fileName);
    }
    const template = readFileSync(new URL('./pwa-sw.js', import.meta.url), 'utf8');
    const files = JSON.stringify([...shell].sort());
    const html = bundle['index.html'];
    const version = createHash('sha256').update(template).update(files)
      .update(html?.type === 'asset' ? html.source : '').digest('hex').slice(0, 16);
    this.emitFile({
      type: 'asset',
      fileName: 'sw.js',
      source: template.replace('__BUILD__', version).replace('__SHELL__', files),
    });
  },
});

const packed = (): Plugin => ({
  name: 'read-packed-dist',
  apply: 'build',
  enforce: 'post',
  closeBundle: {
    order: 'post',
    sequential: true,
    handler: () => packDist(dist, fileURLToPath(new URL('./node_modules/.cache/read-br', import.meta.url))),
  },
});

export default defineConfig({
  plugins: [articleApi(),viteStaticCopy({targets:[{src:'../public/voca',dest:'.'}]}),offlineShell(),packed()],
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
