import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { fixture } from './pdf-fixture.mjs';
import { preview } from 'vite';
const server = process.argv[2] ? null : await preview({root:'web', preview:{host:'127.0.0.1',port:0}});
const browser = await chromium.launch({channel:'msedge'});
try {
  const page = await browser.newPage();
  await page.goto(process.argv[2] || 'http://127.0.0.1:'+server.httpServer.address().port);
  await page.clock.install({ time: new Date(2026, 11, 21, 14) });
  const zip = new JSZip();
  zip.file('mimetype','application/epub+zip');
  zip.file('META-INF/container.xml','<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>');
  zip.file('book.opf','<package version="3.0" xmlns="http://www.idpf.org/2007/opf"><metadata><title>Test</title></metadata><manifest><item id="cover" properties="cover-image" href="cover.png" media-type="image/png"/><item id="text" href="text.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="text"/></spine></package>');
  zip.file('text.xhtml','<html><body>Test</body></html>');
  zip.file('cover.png',await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1]),{base64:true});
  await page.evaluate(async files=>{
    const db = await new Promise(resolve=>{
      const req=indexedDB.open('read-web',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('blobs');
      req.onsuccess=()=>resolve(req.result);
    });
    const tx=db.transaction('blobs','readwrite');
    localStorage['read.library']=JSON.stringify(Object.entries(files).map(([format,data])=>{
      const path='books/test.'+format;
      tx.objectStore('blobs').put(new Uint8Array(data),path);
      return {id:format,title:format,author:'Test',format,filePath:path,storedRelPath:path,progress:0.25,addedAt:Date.now(),updatedAt:Date.now()};
    }));
    await new Promise(resolve=>tx.oncomplete=resolve);
  },{pdf:fixture(),epub:await zip.generateAsync({type:'array'})});
  for(let i=0;i<2;i++){
    await page.reload();
    await page.waitForFunction(()=>['.continue-cover img','[data-thumbnail=pdf].book-cover img','[data-thumbnail=epub].book-cover img'].every(sel=>document.querySelector(sel)?.naturalWidth>0),null,{timeout:15000});
  }
  for (const format of ['pdf', 'epub']) {
    await page.locator('.book-cover[data-thumbnail='+format+']').click();
    await page.locator(format === 'pdf' ? '#pdf-container' : 'iframe').first().waitFor({timeout:10000});
    await page.waitForFunction(() => localStorage['read.web.articleActivity']?.includes(document.documentElement.dataset.format), null, {timeout:12000});
    await page.clock.runFor(62000);
    await page.locator('#back-to-library-btn').evaluate(button => button.click());
    const entry = await page.evaluate(id => JSON.parse(localStorage['read.web.articleActivity'])['2026-12-21'][id],format);
    if (entry.reading < 55000 || entry.idle < 1000) throw Error(format + JSON.stringify(entry));
  }
  await page.locator('#library-journal-btn').click();
  await page.selectOption('#journal-scope','books');
  if (await page.locator('[data-article-group=read] button').count() !== 2) throw Error('Missing journal books');
  console.log('EPUB and PDF covers, reading, idle and Journal filters passed');
} finally {await browser.close(); await server?.close();}
