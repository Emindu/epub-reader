// Voice files stay on the device: after one download they are never fetched
// again, not even after an app update, unless the file itself changed.
//   npm run build (in web/), then: node scripts/test-web-kept.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {staticServer} from '../web/server/static.mjs';

const serve=staticServer(fileURLToPath(new URL('../web/dist',import.meta.url)));
const BIG=['/voca/model/onnx/model.onnx','/voca/ort/ort-wasm-simd-threaded.wasm','/voca/pyodide/pyodide.asm.wasm','/voca/model/phonemizer/lexicon.tsv','/piper/piper_phonemize.data'];
let update=0,hits=[],sent=0;
const server=http.createServer(async(req,res)=>{
  hits.push(req.url.split('?')[0]);
  const socketBefore=req.socket.bytesWritten;
  res.on('finish',()=>{sent+=req.socket.bytesWritten-socketBefore;});
  if(update&&req.url==='/sw.js'){
    // A new release in which only one voice file differs.
    const page=await (await fetch(origin+'/sw.js?plain',{headers:{'Accept-Encoding':'identity'}})).text();
    res.setHeader('Content-Type','text/javascript');res.setHeader('Cache-Control','no-cache');
    return res.end(page.replace(/read-web-shell-\w+/,'read-web-shell-next').replace(/("\/voca\/model\/phonemizer\/lexicon\.tsv":")\w+/,'$1changed'));
  }
  serve(req,res).catch(()=>{res.statusCode=500;res.end();});
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({channel:process.env.READ_BROWSER||'msedge'});
try{
  const context=await browser.newContext();
  const open=async()=>{const p=await context.newPage();await p.goto(origin);await p.evaluate(()=>navigator.serviceWorker.ready);return p;};
  // Fetch inside a worker, as the voice engine does, and hash what arrives.
  const load=page=>page.evaluate(async files=>{
    const code=`onmessage=async e=>{try{const out=[];for(const f of e.data){const r=await fetch(f);if(!r.ok)throw Error(f+r.status);
      const h=await crypto.subtle.digest('SHA-256',await r.arrayBuffer());out.push([...new Uint8Array(h)].join())}postMessage(out)}catch(x){postMessage(String(x))}}`;
    const w=new Worker(URL.createObjectURL(new Blob([code],{type:'text/javascript'})));
    return new Promise(r=>{w.onmessage=e=>r(e.data);w.postMessage(files);});
  },BIG.map(f=>origin+f));
  const kept=page=>page.evaluate(async()=>(await (await caches.open('read-web-kept-v1')).keys()).length);
  const until=async(page,n)=>{for(let i=0;i<100&&await kept(page)!==n;i++)await new Promise(r=>setTimeout(r,100));assert.equal(await kept(page),n);};

  let page=await open();
  await page.reload();
  assert.ok(await page.evaluate(()=>!!navigator.serviceWorker.controller));
  sent=0;const first=await load(page);
  assert.ok(Array.isArray(first),first);
  const downloaded=sent;
  await until(page,BIG.length);
  hits=[];sent=0;
  await page.reload();
  assert.deepEqual(await load(page),first);
  assert.deepEqual(hits.filter(h=>BIG.includes(h)),[],'voice files were downloaded again');

  update=1;
  await page.evaluate(async()=>{await (await navigator.serviceWorker.getRegistration()).update();});
  await page.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration()).waiting);
  await page.close();
  hits=[];page=await open();
  await page.waitForFunction(async()=>(await caches.keys()).includes('read-web-shell-next')&&(await caches.keys()).length===2);
  hits=[];
  assert.deepEqual(await load(page),first);
  assert.deepEqual(hits.filter(h=>BIG.includes(h)),['/voca/model/phonemizer/lexicon.tsv'],'only the changed file should be downloaded');
  console.log(`Voice files kept across reloads and updates passed (first download ${(downloaded/1e6).toFixed(1)} MB, later 0)`);
}finally{await browser.close();server.close();}
