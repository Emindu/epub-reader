// Production server: serves the built app from ../dist and the article
// importer endpoint. No dependencies beyond Node's standard library.
//
//   npm run build && npm start        (PORT defaults to 8080)

import http from 'node:http';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { articleMiddleware } from './article-proxy.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(here, '..', 'dist');
const port = Number(process.env.PORT) || 8080;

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

// dist is immutable in a Cloud Run revision. Share in-flight hashes across
// simultaneous requests without holding model files in the Node heap.
const tags=new Map();
async function validator(file){
  if(!tags.has(file))tags.set(file,(async()=>{
    const hash=createHash('sha256');
    for await(const chunk of createReadStream(file))hash.update(chunk);
    return 'W/"'+hash.digest('base64url')+'"';
  })().catch(error=>{tags.delete(file);throw error;}));
  return tags.get(file);
}
async function serveStatic(req, res) {
  const pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname);
  let file = path.join(distDir, pathname);
  // Refuse anything that escapes dist/ (path traversal).
  if (!file.startsWith(distDir + path.sep) && file !== distDir) {
    res.statusCode = 403;
    return res.end('Forbidden');
  }
  try {
    const info = await stat(file);
    if (info.isDirectory()) file = path.join(file, 'index.html');
  } catch {
    // Single-page app: unknown paths fall back to the shell.
    file = path.join(distDir, 'index.html');
  }

  const ext = path.extname(file).toLowerCase();
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  const hashed=file.includes(path.sep+'assets'+path.sep);
  const ttl=hashed?'max-age=31536000, immutable':ext==='.html'||ext==='.webmanifest'||pathname==='/sw.js'?'no-cache':'max-age=86400, must-revalidate';
  res.setHeader('Cache-Control','public, '+ttl);
  if(!hashed){
    const tag=await validator(file);
    res.setHeader('ETag',tag);
    if(req.headers['if-none-match']?.split(',').some(v=>v.trim()===tag||v.trim()==='*')){
      res.statusCode=304;return res.end();
    }
  }
  if(req.method==='HEAD')return res.end();
  createReadStream(file)
    .on('error', () => { if (!res.headersSent) res.statusCode = 500; res.end(); })
    .pipe(res);
}

// Only the hosted importer requires a Read account. Verify the caller with
// Firebase before fetching external content and never forward the bearer.
async function allowedImporter(req){
  const token=/^Bearer (.+)$/.exec(req.headers.authorization||'')?.[1];
  if(!token||!process.env.FIREBASE_API_KEY)return false;
  const response=await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key='+encodeURIComponent(process.env.FIREBASE_API_KEY),{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:token}),
    signal:AbortSignal.timeout(8000)
  });
  if(!response.ok)return false;
  const user=(await response.json()).users?.[0];
  return user?.localId&&!user.disabled&&process.env.ALLOWED_UIDS.split(',').includes(user.localId);
}

const server = http.createServer(async(req, res) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  let pathname;
  try{pathname=new URL(req.url,'http://local').pathname;decodeURIComponent(pathname);}
  catch{res.statusCode=400;return res.end('Invalid URL');}
  if(process.env.K_SERVICE&&(pathname==='/api/article'||pathname==='/api/feed')){
    if(!await allowedImporter(req).catch(()=>false)){
      res.statusCode=401;
      return res.end('Sign in to Read in Settings → Sync before importing articles.');
    }
    res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'");
  }
  articleMiddleware(req, res, () => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405;
      return res.end('Method not allowed');
    }
    serveStatic(req,res).catch(()=>{res.statusCode=500;res.end();});
  });
});

server.listen(port, () => {
  console.log(`Read web app running at http://localhost:${server.address().port}`);
});
