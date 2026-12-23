import {chromium} from 'playwright-core';
import {preview} from 'vite';
import assert from 'node:assert/strict';
const server=process.argv[2]?null:await preview({root:'web',preview:{host:'127.0.0.1',port:0}});
const url=process.argv[2]||'http://127.0.0.1:'+server.httpServer.address().port;
const browser=await chromium.launch({channel:'msedge'});
try {
 for(const mobile of [false,true]){
  const ctx=await browser.newContext({isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',viewport:mobile?{width:390,height:844}:{width:1280,height:900}});
  ctx.setDefaultTimeout(15000);
  await ctx.route('https://fonts.**',r=>r.abort());
  await ctx.route('**/api/article?*',r=>{
    const title=new URL(r.request().url()).searchParams.get('url').split('/').pop();
    return r.fulfill({contentType:'text/html',body:'<html><head><title>'+title+'</title></head><body><article><h1>'+title+'</h1>'+
      '<p>Birds return to the garden every spring. They build nests in the trees and search for food among the flowers.</p>'.repeat(40)+'</article></body></html>'});
  });
  const home=await ctx.newPage(),reader=await ctx.newPage();
  const books=()=>home.evaluate(()=>JSON.parse(localStorage['read.library']||'[]'));
  const row=home.locator('#recent-article-list strong');
  await home.goto(url,{waitUntil:'domcontentloaded'});
  await home.waitForSelector('#library-empty');
  async function add(title){
    await reader.goto(url+'/save/https://example.com/'+title,{waitUntil:'domcontentloaded'});
    await reader.waitForSelector('#article-save');
    assert.ok(!(await books()).some(b=>b.title===title));
    await reader.click('#article-save');
    await row.filter({hasText:title}).waitFor();
    assert.equal(await row.first().innerText(),title);
  }
  await add('Earlier');
  await home.click('#recent-article-list button');
  await home.waitForSelector('#text-container');
  await reader.goto(url+'/share?url='+encodeURIComponent('https://example.com/Latest'),{waitUntil:'domcontentloaded'});
  await reader.click('#article-save');
  await reader.waitForSelector('#article-actions',{state:'hidden'});
  await home.evaluate(()=>{const c=document.querySelector('#text-container');c.scrollTop=c.scrollHeight*.35});
  await home.waitForFunction(()=>JSON.parse(localStorage['read.library']).some(b=>b.title==='Earlier'&&b.progress>.2));
  await home.locator('#back-to-library-btn').evaluate(b=>b.click());
  assert.deepEqual(await row.allInnerTexts(),['Latest','Earlier']);
  await add('Newest');
  await home.reload({waitUntil:'domcontentloaded'});
  await row.first().waitFor();
  assert.deepEqual(await row.allInnerTexts(),['Newest','Latest','Earlier']);
  await home.click('#recent-articles-all');
  assert.equal(await home.innerText('#library-sort-label'),'Recently added');
  assert.deepEqual(await home.locator('#library-grid .book-title').allInnerTexts(),['Newest','Latest','Earlier']);
  assert.ok((await books()).find(b=>b.title==='Earlier').progress>.2);
  await ctx.close();
  console.log(mobile?'Mobile':'Desktop','live multi-tab saves, progress, refresh and recently added ordering passed');
 }
}finally{await browser.close();await server?.close()}
