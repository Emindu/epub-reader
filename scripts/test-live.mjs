// Real built clients and isolated accounts. Only the relay and file bridge are mocked.
import {chromium} from 'playwright-core';
import {preview} from 'vite';
import assert from 'node:assert/strict';
import {fixture} from './pdf-fixture.mjs';
import {randomUUID,createHash} from 'node:crypto';

import JSZip from 'jszip';
const zip = new JSZip();
zip.file('mimetype', 'application/epub+zip');
zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
zip.file('book.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Sample</dc:title><dc:identifier id="uid">test</dc:identifier><dc:language>en</dc:language></metadata>
  <manifest><item id="text" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="text"/></spine></package>`);
zip.file('chapter.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Sample</title></head><body><h1>First chapter</h1>' +
  '<p>Pages turn slowly in the afternoon sunshine. We read until the light fades.</p>'.repeat(80) + '</body></html>');
const epub = await zip.generateAsync({type:'array'});

const browser=await chromium.launch({channel:process.env.READ_BROWSER||'msedge'});
try{
  for(const web of [false,true]){
    const device=web?'web':'desktop';
    const server=await preview({root:web?'web':'.',preview:{host:'127.0.0.1',port:0,strictPort:false}});
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    const page=await browser.newPage({viewport:{width:1280,height:860}});
    const errors=[],replies=[];
    let requests=[],polls=0;
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>{console.error(e);errors.push(e.message);});
    const pdf=fixture(),txt=Array.from(new TextEncoder().encode('Second document. Independent reading context. '.repeat(100)));
    try{
      await page.route('**/*',async route=>{
        const req=route.request(),url=req.url();
        if(url.startsWith(origin+'/'))return route.continue();
        if(url.startsWith('https://read-connect-82386277894.asia-south1.run.app/live/')){
          const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'Authorization, Content-Type'};
          if(req.method()==='OPTIONS')return route.fulfill({headers,status:204});
          const body=req.postDataJSON();
          assert.equal(body.device,device);
          assert.equal(req.headers().authorization,'Bearer fake');
          if(url.endsWith('/poll')){
            polls++;
            const list=requests;requests=[];
            return route.fulfill({headers,json:{requests:list}});
          }
          replies.push(body);
          return route.fulfill({headers,status:204});
        }
        return route.abort();
      });
      await page.addInitScript(({web,pdf,txt,epub})=>{
        localStorage['read.sync.auth']=JSON.stringify({uid:'fixture',email:'reader@example.test',idToken:'fake',refreshToken:'fake',expiresAt:Date.now()+600000});
        localStorage['read.library']=JSON.stringify(['prob.pdf','second.txt','sample.epub'].map((name,i)=>({
          id:['prob','second','sample'][i],title:['Probability','Second','Sample'][i],author:'Test',format:name.split('.')[1],
          filePath:name,storedRelPath:'books/'+name,addedAt:1,updatedAt:1,progress:0
        })));
        if(!web)window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(cmd,args)=>{
          if(cmd==='take_opened_files')return [];
          if(cmd==='plugin:event|listen')return 1;
          if(cmd==='plugin:fs|read_file')return JSON.stringify(args).includes('second')?txt:JSON.stringify(args).includes('sample')?epub:pdf;
          throw Error('Unavailable in test');
        }};
        const timer=window.setTimeout;
        window.setTimeout=(fn,ms,...rest)=>timer(fn,ms===3000||ms===1000?150:ms,...rest);
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async v=>{window.copied=v;}}});
      },{web,pdf,txt,epub});
      await page.goto(origin);
      if(web)await page.evaluate(({pdf,txt,epub})=>new Promise((resolve,reject)=>{
        const db=indexedDB.open('read-web',1);
        db.onupgradeneeded=()=>db.result.createObjectStore('blobs');
        db.onsuccess=()=>{
          const tx=db.result.transaction('blobs','readwrite');
          for(const [key,value] of [['prob.pdf',pdf],['second.txt',txt],['sample.epub',epub]])tx.objectStore('blobs').put(new Uint8Array(value),'books/'+key);
          tx.oncomplete=()=>{db.result.close();resolve();};
          tx.onabort=()=>reject(tx.error);
        };
      }),{pdf,txt,epub});
      const until=async check=>{
        for(let i=0;i<100;i++){if(check())return;await page.waitForTimeout(70);}
        throw Error('No response '+JSON.stringify({polls,replies:replies.length,status:await page.textContent('#live-sharing small')}));
      };
      const ask=async(scope,extra={},expected=true)=>{
        const id=randomUUID();
        requests.push({scope,id,client:'read-claude',...extra});
        const match=()=>replies.find(r=>r.id===id);
        if(expected)await until(match);
        else{const start=polls;await until(()=>polls>=start+2);assert.equal(match(),undefined);}
        return match();
      };
      console.log('Testing',device);
      await page.waitForFunction(()=>!document.querySelector('#live-sharing').hidden);
      const librarySettings=async()=>{
        await page.locator('#library-settings-btn').evaluate(el=>el.click());
        await page.click('#settings-sync-nav');
        await page.waitForSelector('#live-enabled');
      };
      const toggle=id=>page.locator('#'+id).evaluate(el=>el.click());
      const open=title=>page.locator('.book-card').filter({hasText:title}).first().click();
      await librarySettings();
      assert.equal(await page.isChecked('#live-enabled'),false);
      assert.equal(polls,0);
      await page.check('#live-enabled');
      await page.click('#close-settings-btn');
      await open('Probability');
      await page.waitForSelector('.rp-host .textLayer span');
      const meta=(await ask('metadata')).context;
      assert.equal(meta.title,'Probability');assert.equal(meta.page,1);assert.equal(meta.text,undefined);
      await ask('page',{},false);await ask('selection',{},false);
      await toggle('live-page');await toggle('live-selection');
      assert.match((await ask('page')).context.text,/Evidence/);
      const word=page.locator('.page[data-page-number="1"] .textLayer span').filter({hasText:'Evidence'}).first();
      await word.dblclick({position:{x:12,y:7}});
      assert.match((await ask('selection')).context.text,/Evidence/);
      const click=name=>page.locator('.rp-host').getByRole('button',{name,exact:true}).first().click();
      await page.evaluate(()=>document.getSelection().removeAllRanges());
      await click('Area');
      const box=await page.locator('.page[data-page-number="1"] canvas').first().boundingBox();
      await page.mouse.move(box.x+70,box.y+210);
      await page.mouse.down();
      await page.mouse.move(box.x+275,box.y+315,{steps:10});
      await page.mouse.up();
      await click('Study figure');
      await click('Share once via Cloud MCP');
      await page.waitForFunction(()=>window.copied?.includes('get_pdf_figure'));
      const token=(await page.evaluate(()=>window.copied)).match(/token ([a-f0-9-]+)/)[1];
      const figureHash=createHash('sha256').update(token).digest('hex');
      assert.ok((await ask('figure',{figureHash})).image);
      await ask('figure',{figureHash},false);
      await click('Close study');
      await page.fill('[aria-label="Page number"]','3');
      await page.press('[aria-label="Page number"]','Enter');
      await page.waitForFunction(()=>document.querySelector('.rp-bar input')?.value==='3');
      const moved=(await ask('metadata')).context;
      assert.equal(moved.page,3);assert.equal(moved.progress,50);
      await toggle('back-to-library-btn');
      await page.waitForTimeout(350);
      const before=polls;
      await page.waitForTimeout(400);
      assert.equal(polls,before);
      await open('Second');
      await page.waitForTimeout(500);
      const second=(await ask('page')).context;
      assert.equal(second.title,'Second');assert.match(second.text,/Independent reading/);
      await toggle('back-to-library-btn');
      await open('Sample');
      await page.frameLocator('.epub-container iframe').first().locator('h1').waitFor();
      const chapter=(await ask('page')).context;
      assert.equal(chapter.title,'Sample');
      assert.equal(chapter.chapter,'First chapter');
      assert.match(chapter.text,/afternoon sunshine/);
      await toggle('live-enabled');
      const stopped=polls;
      await page.waitForTimeout(600);assert.equal(stopped,polls);
      await toggle('back-to-library-btn');
      await librarySettings();
      await page.check('#live-enabled');
      await page.click('#sync-signout');
      await page.waitForFunction(()=>!document.querySelector('#live-enabled').checked);
      assert.deepEqual(errors,[]);
      console.log(device,'live sharing passed');
    }finally{await page.close();server.httpServer.close();}
  }
}finally{await browser.close();}
