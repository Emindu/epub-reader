import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

const server=process.argv[2]?null:spawn(process.execPath,['web/server/server.mjs'],{env:{...process.env,PORT:'43928'}});
const base=process.argv[2] || 'http://localhost:43928';
if(server) await once(server.stdout,'data');
const browser=await chromium.launch({channel:process.env.READ_BROWSER||'msedge'});
try {
 for(const mobile of [false,true]){
  const page=await browser.newPage({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,
    viewport:mobile?{width:390,height:844}:{width:1280,height:800}});
  const errors=[], calls=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(10000);
  await page.route('https://fonts.**',r=>r.abort());
  await page.addInitScript(()=>{
    localStorage['read.tts']=JSON.stringify({engine:'system',vocaDefaulted:true});
    speechSynthesis.speak=u=>{window.spoken=u.text;u.onstart?.(new Event('start'))};
  });
  const go=path=>page.goto(base+'/'+path,{waitUntil:'domcontentloaded',timeout:45000});
  const books=()=>page.evaluate(()=>JSON.parse(localStorage['read.library']||'[]'));
  const source='https://example.com/news/a%2Fb?section=4&lang=en';
  await page.route('**/api/article?*',async route=>{
    const url=new URL(route.request().url()).searchParams.get('url');
    calls.push(url);
    if(url.endsWith('/auth'))return route.fulfill({status:401,body:'Sign in to Read in Settings → Sync before importing articles.'});
    if(url.endsWith('/bad'))return route.fulfill({body:'empty'});
    return route.fulfill({contentType:'text/html',body:'<html><head><title>Garden guide</title></head><body><article><h1>Garden guide</h1>'+
      '<p>Birds return to the garden every spring. They build nests in the trees and search for food among the flowers.</p>'.repeat(64)+'</article></body></html>'});
  });
  await go(source);
  await page.waitForSelector('#article-actions');
  assert.deepEqual(calls,[source]);
  assert.equal((await books()).length,0);
  assert.ok((await page.innerText('#text-container')).includes('Birds return'));
  await page.click('#article-dismiss');
  await page.locator('#back-to-library-btn').evaluate(el=>el.click());
  assert.equal(page.url(),base+'/');
  assert.equal((await books()).length,0);
  await go('save/'+source);
  await page.waitForSelector('#article-save');
  assert.equal((await books()).length,0);
  await page.evaluate(()=>{const c=document.querySelector('#text-container');c.scrollTop=(c.scrollHeight-c.clientHeight)*.42});
  await page.waitForTimeout(250);
  await page.click('#article-save');
  await page.waitForSelector('#article-actions',{state:'hidden'});
  const saved=await books();
  assert.equal(saved.length,1);
  assert.ok(saved[0].contentKey.startsWith('url:')&&saved[0].storedRelPath);
  assert.ok(saved[0].progress>.4);
  await go('listen/example.com/news/a%2Fb?lang=en&section=4&utm_source=test#heading');
  await page.waitForSelector('#article-listen');
  await page.waitForFunction(()=>document.querySelector('#text-container')?.scrollTop>50);
  assert.equal(await page.isVisible('#article-save'),false);
  assert.equal(calls.length,2);
  await page.click('#article-listen');
  await page.waitForFunction(()=>window.spoken);
  await page.locator('#tts-close').evaluate(el=>el.click());
  await go(encodeURIComponent(source));
  await page.waitForSelector('#article-actions');
  assert.equal((await books()).length,1);
  assert.equal(calls.length,2);
  await go('save/https://127.0.0.1/private');
  await page.getByText('Invalid article link').waitFor();
  assert.equal(calls.length,2);
  await page.click('#article-cancel');
  await go('https://example.com/bad');
  await page.waitForSelector('#article-retry');
  assert.match(await page.innerText('#article-link-status'),/No readable/);
  await go('https://example.com/auth');
  await page.click('#article-retry');
  await page.waitForSelector('#sync-signed-out');
  await page.click('#close-settings-btn');
  await page.waitForFunction(()=>location.pathname==='/');
  assert.equal((await books()).length,1);
  assert.deepEqual(errors,[]);
  console.log(mobile?'Mobile':'Desktop','preview, explicit save, resume, listen, query, duplicates, invalid links and sign-in passed');
  await page.close();
 }
}finally{await browser.close();server?.kill()}
