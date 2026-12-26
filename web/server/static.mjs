// Serves the built app. The build stores compressible files only as `<name>.br`
// (see ../compress.mjs), so they are sent as they are to browsers that accept
// Brotli and unpacked on the way out for anything that does not.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { createBrotliDecompress } from 'node:zlib';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

/** Whether an Accept-Encoding header allows `name` (and does not refuse it with q=0). */
export const accepts = (req, name) => String(req.headers['accept-encoding'] || '').split(',').some(part => {
  const [coding, ...params] = part.trim().toLowerCase().split(';');
  return coding === name && !params.some(p => /^\s*q=0(\.0*)?\s*$/.test(p));
});

const info = file => stat(file).catch(() => null);

export function staticServer(distDir) {
  // dist is immutable in a Cloud Run revision. Share in-flight hashes across
  // simultaneous requests without holding model files in the Node heap.
  const tags = new Map();
  async function validator(file) {
    if (!tags.has(file)) tags.set(file, (async () => {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(file)) hash.update(chunk);
      return 'W/"' + hash.digest('base64url') + '"';
    })().catch(error => { tags.delete(file); throw error; }));
    return tags.get(file);
  }
  /** The file on disk for a path: itself, or its compressed copy. */
  async function find(file) {
    const plain = await info(file);
    if (plain?.isDirectory()) return find(path.join(file, 'index.html'));
    if (plain) return { file, stored: file, size: plain.size, packed: false };
    const packed = await info(file + '.br');
    return packed && { file, stored: file + '.br', size: packed.size, packed: true };
  }

  return async function serveStatic(req, res) {
    const pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname);
    const wanted = path.join(distDir, pathname);
    // Refuse anything that escapes dist/ (path traversal).
    if (!wanted.startsWith(distDir + path.sep) && wanted !== distDir) {
      res.statusCode = 403;
      return res.end('Forbidden');
    }
    // Single-page app: unknown paths fall back to the shell.
    const found = await find(wanted) || await find(path.join(distDir, 'index.html'));
    if (!found) throw Error('The app has not been built');
    const { file, stored, size, packed } = found;

    const ext = path.extname(file).toLowerCase();
    res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
    const hashed = file.includes(path.sep + 'assets' + path.sep);
    const ttl = hashed ? 'max-age=31536000, immutable' : ext === '.html' || ext === '.webmanifest' || pathname === '/sw.js' ? 'no-cache' : 'max-age=86400, must-revalidate';
    res.setHeader('Cache-Control', 'public, ' + ttl);
    if (packed) res.setHeader('Vary', 'Accept-Encoding');
    if (!hashed) {
      const tag = await validator(stored);
      res.setHeader('ETag', tag);
      if (req.headers['if-none-match']?.split(',').some(v => v.trim() === tag || v.trim() === '*')) {
        res.statusCode = 304; return res.end();
      }
    }
    const unpack = packed && !accepts(req, 'br');
    if (packed && !unpack) res.setHeader('Content-Encoding', 'br');
    if (!unpack) res.setHeader('Content-Length', size);
    if (req.method === 'HEAD') return res.end();
    const done = error => { if (error && !res.headersSent) { res.statusCode = 500; res.end(); } };
    if (unpack) pipeline(createReadStream(stored), createBrotliDecompress(), res, done);
    else pipeline(createReadStream(stored), res, done);
  };
}
