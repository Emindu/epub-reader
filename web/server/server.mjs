// Production server: serves the built app from ../dist and the article
// importer endpoint. No dependencies beyond Node's standard library.
//
//   npm run build && npm start        (PORT defaults to 8080)

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { articleMiddleware } from './article-proxy.mjs';
import { staticServer } from './static.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(here, '..', 'dist');
const port = Number(process.env.PORT) || 8080;

const serveStatic = staticServer(distDir);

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
