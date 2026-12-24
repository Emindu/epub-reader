import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { fixture } from './pdf-fixture.mjs';
import { preview } from 'vite';
const server = process.argv[2] ? null : await preview({root:'web', preview:{host:'127.0.0.1',port:0}});
const browser = await chromium.launch({channel:'msedge'});
try {
  const url=process.argv[2] || 'http://127.0.0.1:'+server.httpServer.address().port;
  for(const mobile of [false,true]) {
  const page=await browser.newPage({serviceWorkers:'block',hasTouch:mobile,isMobile:mobile,viewport:mobile?{width:390,height:844}:{width:1280,height:850}});
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(45000);
  await page.route('https://fonts.**',route=>route.abort());
  page.on('pageerror',error=>console.error(error.message));
  const requests=[];
  await page.route('**/api/dictionary?*',route=>{
    const word=new URL(route.request().url()).searchParams.get('word');
    requests.push(word);
    return route.fulfill({json:[{word,meanings:[{partOfSpeech:'noun',definitions:[{definition:'Sample definition'}]}]}]});
  });
  const article='<p>Birds return to the garden every spring. They build nests in the trees and search for food among the flowers.</p>';
  await page.route('**/api/article?*',route=>route.fulfill({contentType:'text/html',body:'<html><head><title>Test article</title></head><body><article>'+article.repeat(18)+'</article></body></html>'}));
  await page.goto(url,{waitUntil:'domcontentloaded'});
  const click=id=>page.locator(id).evaluate(b=>b.click());
  const mode=value=>page.locator('#dictionary-mode').evaluate((select,value)=>{
    select.value=value;
    select.dispatchEvent(new Event('change'));
  },value);
  const word=async(target,token,action)=>{
    await target.waitFor();
    await target.scrollIntoViewIfNeeded();
    const pos=await target.evaluate((el,[token,action])=>{
      const doc=el.ownerDocument;
      const walk=doc.createTreeWalker(el,4);
      while(walk.nextNode()){
        const node=walk.currentNode, start=node.data.indexOf(token);
        if(start<0)continue;
        const range=doc.createRange();
        range.setStart(node,start);range.setEnd(node,start+token.length);
        if(action==='select'){
          doc.getSelection().removeAllRanges();
          doc.getSelection().addRange(range);
        }
        const rect=range.getBoundingClientRect(), box=el.getBoundingClientRect();
        return {x:rect.left+rect.width/2-box.left,y:rect.top+rect.height/2-box.top};
      }
      throw Error('Missing '+token);
    },[token,action]);
    if(action!=='select')await target[action]({position:pos});
  };
  const verify=async token=>{
    await page.locator('#dict-meanings').getByText('Sample definition',{exact:false}).first().waitFor();
    if(requests.at(-1)!==token)throw Error(requests.join(','));
    await page.locator('#dict-popover').evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
    const box=await page.locator('#dict-popover').boundingBox();
    if(mobile && Math.abs(box.y+box.height-844)>2)throw Error(JSON.stringify(box));
  };
  const expected=mobile?'quick':'on-demand';
  if(await page.inputValue('#dictionary-mode')!==expected)throw Error('Expected '+expected);
  if(await page.evaluate(()=>localStorage.getItem('read.web.dictionaryMode')!==null))throw Error('Default was persisted');
  await click('#import-url-btn');
  await page.locator('#url-import-form input').fill('https://example.com/test');
  await click('#url-import-form button[type=submit]');
  const paragraph=page.locator('#text-container p').filter({hasText:'Birds return'}).first();
  await word(paragraph,'garden',mobile?'tap':'click');
  if(mobile){
    await verify('garden');
    await page.tap('#dict-close');
    requests.length=0;
  }else{
    await page.waitForTimeout(450);
    if(requests.length)throw Error('Desktop click triggered lookup');
  }
  await word(paragraph,'garden',mobile?'select':'dblclick');
  await page.locator('#popover-define').waitFor();
  if(requests.length)throw Error('Selection triggered automatic lookup');
  if(mobile)await page.tap('#popover-define');else await page.keyboard.press('d');
  await verify('garden');
  await page.click('#dict-vocab-btn');
  await page.getByText('In vocabulary',{exact:true}).first().waitFor();
  await page.click('#dict-close');
  if(!mobile){
    await paragraph.evaluate(el=>getSelection().collapse(el.firstChild,0));
    await page.evaluate(()=>getSelection().modify('extend','forward','word'));
    if(await page.evaluate(()=>getSelection().toString().trim())!=='Birds')throw Error('Keyboard did not select Birds');
    await page.locator('#popover-define').waitFor();
    await page.keyboard.press('Escape');
    if(await page.isVisible('#selection-popover'))throw Error('Escape failed');
  }
  await mode('off');
  await word(paragraph,'trees','select');
  await page.locator('#popover-listen').waitFor();
  if(await page.isVisible('#popover-define'))throw Error('Off ignored');
  await page.click('#selection-popover .hl-yellow');
  if(!await page.evaluate(()=>Object.values(localStorage).some(v=>v.includes('dom:')&&v.includes('trees'))))throw Error('Highlight missing');
  await mode('automatic');
  await word(paragraph,'spring','select');
  await verify('spring');
  await mode('quick');
  await page.evaluate(()=>getSelection().removeAllRanges());
  await word(paragraph,'garden',mobile?'tap':'click');
  await verify('garden');
  console.log('Article passed',mobile,requests);
  await page.reload({waitUntil:'domcontentloaded'});
  if(await page.inputValue('#dictionary-mode')!=='quick')throw Error('Mode not persisted');
  const zip = new JSZip();
  zip.file('mimetype','application/epub+zip');
  zip.file('META-INF/container.xml','<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>');
  zip.file('book.opf','<package version="3.0" xmlns="http://www.idpf.org/2007/opf"><metadata><title>Test</title></metadata><manifest><item id="cover" properties="cover-image" href="cover.png" media-type="image/png"/><item id="text" href="text.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="text"/></spine></package>');
  zip.file('text.xhtml','<html><body><p>Welcome to the garden today.</p></body></html>');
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

  for(const format of ['epub','pdf']){

    await page.reload({waitUntil:'domcontentloaded'});
    await click('.book-cover[data-thumbnail='+format+']');
    const target=format==='epub'?page.frameLocator('iframe').first().locator('p').first():page.locator('.textLayer span').filter({hasText:'Evidence changes'}).first();
    const token=format==='epub'?'garden':'changes';
    await word(target,token,'select');
    const selector=format==='epub'?'#popover-define':'.rp-pop button[title="Define"]';
    if(mobile)await page.tap(selector);else await page.click(selector);
    await verify(token);
    await page.click('#dict-close');
    await word(target,format==='epub'?'Welcome':'Evidence',mobile?'tap':'click');
    await verify(format==='epub'?'welcome':'evidence');
    console.log(format,'passed',mobile,requests);
    await click('#back-to-library-btn');
  }
  for(const saved of ['on-demand','automatic','off','quick']){
    await mode(saved);
    await page.reload({waitUntil:'domcontentloaded'});
    if(await page.inputValue('#dictionary-mode')!==saved ||
       await page.evaluate(()=>JSON.parse(localStorage['read.web.dictionaryMode']))!==saved)
      throw Error('Lost saved preference '+saved);
  }
  console.log('Default and saved settings passed',expected);
  await page.close();
  }
} finally {await browser.close();await server?.close();}
