// Run after building desktop and web. Local PDF fixture, no external traffic.
import {chromium} from 'playwright-core';
import {preview} from 'vite';
import assert from 'node:assert/strict';
import {fixture} from './pdf-fixture.mjs';
import {readFileSync} from 'node:fs';
import {related} from '../src/pdf/related.ts';

const kernel=new WebAssembly.Instance(new WebAssembly.Module(
  readFileSync(new URL('../src/pdf/ranking.wasm',import.meta.url)))).exports;
let seed=123;
const pages=Array.from({length:400},()=>Array.from({length:250},()=>
  'term'+((seed=seed*16807%2147483647)%7000)).join(' '));
const query=pages[2].slice(0,100);
for(const [texts,q] of [[[], ''],[['the of',''], 'absent'],[pages,query],
    [['café 漢字語','தமிழ் café','café café',''], 'CAFÉ'],[['single'], 'single'],[pages,query]]){
  const js=related(texts,q);
  assert.deepEqual(related(texts,q,kernel),js);
  assert.ok(js.every(Number.isFinite));
}
console.log('Ranking parity passed, including large batches, Unicode, empty queries and memory reuse.');

const browser=await chromium.launch({channel:process.env.READ_BROWSER||'msedge'});
try{
  for(const web of [false,true]){
    const server=await preview({root:web?'web':'.',preview:{host:'127.0.0.1',port:0,strictPort:false}});
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    let expected;
    try{
      for(const mode of ['wasm','js','blocked']){
        const page=await browser.newPage({viewport:{width:1140,height:820}});
        page.setDefaultTimeout(15000);
        const errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        await page.route('**/*',route=>{
          const url=route.request().url();
          if(!url.startsWith(origin+'/'))return route.abort();
          if(mode==='js'&&/ranking-.*\.wasm/.test(url))return route.fulfill({status:404});
          return route.continue();
        });
        await page.addInitScript(({web,mode,bytes})=>{
          localStorage['read.library']=JSON.stringify([{id:'prob',title:'Probability',author:'Test',
            filePath:'prob.pdf',storedRelPath:'books/prob.pdf',progress:0,addedAt:1,updatedAt:1,format:'pdf'}]);
          if(!web)window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async cmd=>{
            if(cmd==='take_opened_files')return [];
            if(cmd==='plugin:event|listen')return 1;
            if(cmd==='plugin:fs|read_file')return bytes;
            throw Error('Unavailable in test');
          }};
          window.engines=[];
          window.Worker=class extends Worker{
            constructor(url,opts){
              const rank=String(url).includes('ranking.worker');
              if(rank&&mode==='blocked'){window.engines.push('blocked');throw Error('Blocked');}
              super(url,opts);
              if(rank)this.addEventListener('message',e=>window.engines.push(e.data.engine));
            }
          };
        },{web,mode,bytes:fixture(true)});
        await page.goto(origin);
        if(web)await page.evaluate(bytes=>new Promise((resolve,reject)=>{
          const db=indexedDB.open('read-web',1);
          db.onupgradeneeded=()=>db.result.createObjectStore('blobs');
          db.onsuccess=()=>{
            const tx=db.result.transaction('blobs','readwrite');
            tx.objectStore('blobs').put(new Uint8Array(bytes),'books/prob.pdf');
            tx.oncomplete=()=>{db.result.close();resolve();};
            tx.onabort=()=>reject(tx.error);
          };
        }),fixture(true));
        await page.click('.book-card');
        const click=name=>page.locator('.rp-host').getByRole('button',{name,exact:true}).first().click();
        await click('Research');
        await page.locator('.rx-sheet canvas').nth(1).waitFor();
        const results=[];
        for(const [kind,q] of [['exact','evidence'],['related','distributions'],['related','probability'],['references','[1]'],['exact','evidence']]){
          await page.selectOption('[aria-label="Search mode"]',kind);
          await page.fill('.rx input[type=search]',q);
          await click('Search PDFs');
          await page.waitForSelector('.rx-results button');
          results.push(await page.locator('.rx-results button').allTextContents());
        }
        assert.deepEqual(results[0],results.at(-1));
        assert.equal(results[0].length,5);
        expected??=results;
        assert.deepEqual(results,expected);
        assert.deepEqual(await page.evaluate(()=>window.engines),mode==='blocked'?[mode]:[mode,mode]);
        await click('Close research');
        assert.deepEqual(errors,[]);
        await page.close();
        console.log(web?'web':'desktop',mode,'passed');
      }
    }finally{server.httpServer.close();}
  }
}finally{await browser.close();}
