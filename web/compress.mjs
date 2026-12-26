// Last build step: makes dist/ as small to upload and download as it can be.
//   - tells the service worker which voice files exist, by content hash
//   - drops the bundler's second copy of the voice engine
//   - replaces every file that compresses well with its Brotli version
// server/static.mjs serves the result. Compressed files are kept in
// node_modules/.cache, so only files that changed are compressed again.

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';

const brotli = promisify(brotliCompress);
const TYPES = /\.(?:js|mjs|css|html|json|webmanifest|svg|wasm|data|onnx|tsv|txt|py)$/;
const KEPT = /^(?:voca|ort|piper|assets\/ocr)\//;      // large files the browser keeps between updates

export async function packDist(dist, cache) {
  const names = (await readdir(dist, { recursive: true, withFileTypes: true })).filter(f => f.isFile())
    .map(f => path.relative(dist, path.join(f.parentPath, f.name)).split(path.sep).join('/')).sort();
  const hashes = new Map();
  for (const name of names) hashes.set(name, createHash('sha256').update(await readFile(path.join(dist, name))).digest('hex'));

  const kept = Object.fromEntries(names.filter(n => KEPT.test(n)).map(n => ['/' + n, hashes.get(n).slice(0, 16)]));
  if (!kept['/voca/ort/ort-wasm-simd-threaded.wasm']) throw Error('The voice files are missing from dist/voca');
  const sw = path.join(dist, 'sw.js'), source = await readFile(sw, 'utf8');
  if (!source.includes('__KEPT__')) throw Error('sw.js has no place for the voice file list');
  await writeFile(sw, source.replace('__KEPT__', JSON.stringify(kept)));

  // The voice worker always loads its engine from voca/ort/.
  const engine = hashes.get('voca/ort/ort-wasm-simd-threaded.wasm');
  const twins = names.filter(n => /^assets\/ort-wasm[^/]*\.wasm$/.test(n) && hashes.get(n) === engine);
  for (const name of twins) await rm(path.join(dist, name));

  await mkdir(cache, { recursive: true });
  const used = new Set();
  let before = 0, after = 0;
  const queue = names.filter(n => !twins.includes(n));
  const work = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const file = path.join(dist, name), bytes = await readFile(file);
      before += bytes.length;
      if (!TYPES.test(name) || bytes.length < 1024) { after += bytes.length; continue; }
      const key = createHash('sha256').update(bytes).digest('hex') + (name.endsWith('.onnx') ? '-6' : '') + '.br', saved = path.join(cache, key);
      used.add(key);
      let small = await readFile(saved).catch(() => null);
      if (!small) {
        small = await brotli(bytes, { params: {
          // Voice models barely compress, so do not spend minutes on them.
          [constants.BROTLI_PARAM_QUALITY]: name.endsWith('.onnx') ? 6 : 11, [constants.BROTLI_PARAM_LGWIN]: 24,
          [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
        await writeFile(saved + '.tmp', small);
        await rename(saved + '.tmp', saved);
      }
      if (small.length > bytes.length * 0.95) { after += bytes.length; continue; }
      await writeFile(file + '.br', small);
      await rm(file);
      after += small.length;
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  for (const old of await readdir(cache)) if (!used.has(old)) await rm(path.join(cache, old));
  console.log(`dist packed: ${(before / 1e6).toFixed(1)} MB -> ${(after / 1e6).toFixed(1)} MB`);
}
