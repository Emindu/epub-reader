import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {preview} from 'vite';
import {fixture} from './pdf-fixture.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const hosted=process.argv[2];
const server=hosted?null:await preview({root:'web',preview:{host:'127.0.0.1',port:0}});
const url=hosted||'http://127.0.0.1:'+server.httpServer.address().port;
const browser=await chromium.launch({channel:process.env.READ_BROWSER||'msedge'});
try{
  const page=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:375,height:812}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(12000);
  await page.route('**/*',route=>route.request().url().startsWith(url+'/')?route.continue():route.abort());
  await page.addInitScript(()=>{
    localStorage['read.library']=JSON.stringify(['Probability and Statistics','Patterns in Science','A Guide to the History of Financial Markets'].map((title,i)=>({
      id:'book'+i,title,author:'Reader Test',format:'pdf',filePath:'demo.pdf',storedRelPath:'books/demo.pdf',
      progress:i?0:0.3,updatedAt:100-i,addedAt:100-i,lastOpenedAt:i?0:Date.now()
    })));
  });
  await page.goto(url);
  await page.waitForSelector('.book-card');
  await page.evaluate(bytes=>new Promise((resolve,reject)=>{
    const db=indexedDB.open('read-web',1);
    db.onupgradeneeded=()=>db.result.createObjectStore('blobs');
    db.onsuccess=()=>{
      const tx=db.result.transaction('blobs','readwrite');
      tx.objectStore('blobs').put(new Uint8Array(bytes),'books/demo.pdf');
      tx.oncomplete=()=>{db.result.close();resolve();};tx.onabort=()=>reject(tx.error);
    };
  }),fixture());
  const snap=name=>page.screenshot({path:join(tmpdir(),'read-phone-'+name+'.png')});
  async function fits(selector){
    const overflow=await page.locator(selector).evaluateAll(els=>els.filter(el=>el.clientWidth>0&&
      (el.scrollWidth>el.clientWidth+2||el.getBoundingClientRect().right>innerWidth+2||el.getBoundingClientRect().left< -2))
      .map(el=>[el.className,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(overflow,[]);
  }
  for(const [width,height] of [[320,640],[390,844],[768,1024],[1024,768],[844,390],[375,812]]){
    await page.setViewportSize({width,height});
    await snap(width);
    await fits('.library-screen,.library-main,.library-header,.library-grid,.library-actions,.library-toolbar,.continue-reading,.library-sidebar');
    if(width<500)assert.equal(await page.locator('.library-grid').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),2);
  }
  await page.tap('#library-settings-btn');
  await page.waitForSelector('.settings-content');
  await snap('settings');
  await fits('.settings-container,.settings-content,.settings-content-body');
  await page.tap('#close-settings-btn');
  await page.locator('.book-card').first().tap();
  await page.waitForSelector('.rp-host .textLayer span');
  await snap('reader');
  await page.tap('#mobile-tools');
  await page.waitForSelector('#reader-tools');
  await snap('tools');
  await fits('.reader-topbar,.reader-screen,#reader-tools,.rp-host');
  await page.tap('#mobile-tools');
  await page.tap('#back-to-library-btn');
  await page.waitForSelector('.library-grid');
  assert.deepEqual(errors,[]);
  console.log('Responsive library, settings, PDF, reading menu and return navigation passed');
}finally{await browser.close();server?.httpServer.close();}
