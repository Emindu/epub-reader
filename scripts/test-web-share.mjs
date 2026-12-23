import assert from 'node:assert/strict';
import { chromium, webkit, devices } from 'playwright-core';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
const base=process.argv[2] || 'http://localhost:43929';
const server=process.argv[2]?null:spawn(process.execPath,['web/server/server.mjs'],{env:{...process.env,PORT:'43929'}});
if(server) await once(server.stdout,'data');
const source='https://example.org/story/a%2Fb?name=trees%20and%20birds&a=1+2&b=three';
const share=base+'/share#url='+encodeURIComponent(source);
async function test(engine,mobile){
 const browser=await engine.launch(engine===chromium?{channel:'msedge'}:{});
 try{
 const context=await browser.newContext({serviceWorkers:'block',...(mobile?devices['iPhone 12']:{})});
 const calls=[],errors=[];
 context.setDefaultTimeout(15000);
 context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
 await context.route('https://fonts.**',r=>r.abort());
 await context.route('**/api/article?*',route=>{
   calls.push(new URL(route.request().url()).searchParams.get('url'));
   return route.fulfill({contentType:'text/html',body:'<html><head><title>Garden guide</title></head><body><article><h1>Garden guide</h1>'+
     '<p>Birds return to the garden every spring. They build nests in the trees and search for food among the flowers.</p>'.repeat(32)+'</article></body></html>'});
 });
 await context.addInitScript(text=>{
   Object.defineProperty(navigator,'clipboard',{configurable:true,value:{readText:async()=>text,writeText:async v=>window.copied=v}});
   Object.defineProperty(navigator,'share',{configurable:true,value:async v=>window.shared=v});
 },source);
 const page=await context.newPage();
 // Let background Sync and live-reader imports finish before replacing the
 // document. WebKit reports canceled module downloads as uncaught errors.
 const settle=async()=>{if(engine===webkit)await page.waitForLoadState('networkidle')};
 const go=async url=>{
   await page.goto(url,{waitUntil:'domcontentloaded',timeout:45000});
   await settle();
 };
 const ready=async p=>{
   await p.waitForSelector('#article-actions');
   assert.equal(p.url(),share);
   assert.equal(calls.at(-1),source);
   assert.equal(await p.evaluate(()=>JSON.parse(localStorage['read.library']||'[]').length),0);
 };
 await go(base);
 const manifest=await page.evaluate(async()=> (await (await fetch('/manifest.webmanifest')).json()).share_target);
 assert.deepEqual(manifest,{action:'/share',method:'GET',params:{url:'url',text:'text',title:'title'}});
 await page.locator('#import-url-btn').evaluate(b=>b.click());
 if(!mobile){
   await page.click('#bookmark-help summary');
   await page.click('#copy-bookmarklet');
   const code=await page.evaluate(()=>window.copied);
   assert.equal(await page.locator('#read-bookmarklet').evaluate(a=>a.href),code);
   await context.route('https://example.org/**',r=>r.fulfill({contentType:'text/html',body:'<a id="test">Read this</a>'}));
   const other=await context.newPage();
   await other.goto(source+'#top');
   await other.locator('#test').evaluate((a,c)=>a.href=c,code);
   const opened=context.waitForEvent('page');
   await other.click('#test');
   const popup=await opened;
   await ready(popup);
   assert.equal(await popup.evaluate(()=>window.opener===null),true);
   await popup.close();
   await other.close();
 }else{
   await page.click('#mobile-share-help summary');
   await page.click('#copy-shortcut');
   assert.equal(await page.evaluate(()=>window.copied),base+'/share#url=');
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 }
 await page.click('#paste-article');
 await ready(page);
 await page.locator('#share-article').evaluate(b=>b.click());
 const payload=await page.evaluate(()=>window.shared);
 assert.deepEqual(Object.keys(payload).sort(),['title','url']);
 assert.equal(payload.url,share);
 await page.evaluate(()=>{Object.defineProperty(navigator,'share',{value:undefined});window.copied=''});
 await page.locator('#share-article').evaluate(b=>b.click());
 assert.equal(await page.evaluate(()=>window.copied),share);
 for(const path of ['/share?url='+encodeURIComponent(source),'/share?text='+encodeURIComponent('Great story\n'+source),'/share#url='+encodeURIComponent(source)]){
   await go(base+path);
   await ready(page);
 }
 await page.click('#article-save');
 await page.waitForSelector('#article-actions',{state:'hidden'});
 const before=calls.length;
 await page.reload({waitUntil:'domcontentloaded'});
 await page.waitForSelector('#article-listen');
 await settle();
 assert.equal(await page.isVisible('#article-save'),false);
 await go(base+'/share#url='+encodeURIComponent('https://example.org/second'));
 await page.waitForSelector('#article-save');
 await settle();
 assert.equal(calls.at(-1),'https://example.org/second');
 for(const input of ['url=javascript:alert(1)','text=no-link','url=https://127.0.0.1/test','text=https://a.test+https://b.test']){
   await go(base+'/share?'+input);
   await page.getByText('Invalid article link').waitFor();
 }
 assert.equal(calls.length,before+1);
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage['read.library']).length),1);
 assert.deepEqual(errors,[]);
 console.log(engine.name(),mobile?'mobile':'desktop','sharing passed');
 }finally{await browser.close()}
}
try{await Promise.all([test(chromium,false),test(chromium,true),test(webkit,true)])}finally{server?.kill()}
