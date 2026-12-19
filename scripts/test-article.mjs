import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {preview} from 'vite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const hosted=process.argv[2];
const server=hosted?null:await preview({root:'web',preview:{host:'127.0.0.1',port:0}});
const url=hosted||'http://127.0.0.1:'+server.httpServer.address().port;
const browser=await chromium.launch({channel:process.env.READ_BROWSER||'msedge'});
try{
  const page=await browser.newPage({viewport:{width:1520,height:980}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(12000);
  await page.route('**/*',route=>route.request().url().startsWith(url+'/')?route.continue():route.abort());
  await page.addInitScript(()=>{
    localStorage['read.library']=JSON.stringify(['City gardens in spring','Plain Markdown'].map((title,i)=>({
      id:'item'+i,title,author:'Ella Green',format:'md',filePath:'demo.md',storedRelPath:i?'books/plain.md':'books/demo.md',
      sourceUrl:i?undefined:'https://example.org/story',progress:0,updatedAt:100-i,addedAt:100-i
    })));
  });
  await page.goto(url);
  await page.waitForSelector('.book-card');
  await page.evaluate(()=>new Promise((resolve,reject)=>{
    const canvas=document.createElement('canvas');
    canvas.width=1200;canvas.height=400;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#17463b';ctx.fillRect(0,0,1200,400);
    for(let i=0;i<14;i++){
      ctx.fillStyle=i%2?'#719d77':'#edc879';
      ctx.beginPath();ctx.arc(80*i,380,95+i*7,0,Math.PI*2);ctx.fill();
    }
    const body='A morning walk through the [community garden](https://example.org) reveals a quieter side of the city. In the shade of the old trees, the first shoots of spring are coming through.';
    const raw='# City gardens in spring\n\n*Ella Green — [example.org](https://example.org/story)*\n\nElla Green\n\n![The garden]('+canvas.toDataURL()+')\n\n'+body+'\n\n## Taking root\n\n'+(body+'\n\n').repeat(40);
    const db=indexedDB.open('read-web',1);
    db.onupgradeneeded=()=>db.result.createObjectStore('blobs');
    db.onsuccess=()=>{
      const tx=db.result.transaction('blobs','readwrite');
      tx.objectStore('blobs').put(new TextEncoder().encode(raw),'books/demo.md');
      tx.objectStore('blobs').put(new TextEncoder().encode(raw),'books/plain.md');
      tx.oncomplete=()=>{db.result.close();resolve(true);};tx.onabort=()=>reject(tx.error);
    };
  }));
  const open=()=>page.locator('.book-card').filter({hasText:'City gardens'}).first().click();
  await open();
  const root=page.locator('.web-article');
  await root.waitFor();
  assert.equal(await page.locator('.article-repeated-author').isVisible(),false);
  assert.equal(await page.locator('.article-byline a').getAttribute('href'),'https://example.org/story');
  assert.equal(await page.locator('h2#heading-1').textContent(),'Taking root');
  const target='quieter side of the city';
  await page.locator('.article-lead').evaluate((p,needle)=>{
    const walker=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);
    let n;while((n=walker.nextNode())){
      const at=n.textContent.indexOf(needle);
      if(at<0)continue;
      const range=document.createRange();range.setStart(n,at);range.setEnd(n,at+needle.length);
      const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
      n.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
      return;
    }
    throw Error('selection text missing');
  },target);
  await page.locator('#selection-popover [data-color="yellow"]').click();
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get('read-yellow')][0]?.toString()),target);
  for(const width of [1520,375,320,768]){
    await page.setViewportSize({width,height:width>900?980:812});
    await page.screenshot({path:join(tmpdir(),'read-article-'+width+'.png')});
    const box=await root.boundingBox();
    assert.equal(box.width,width);
    assert.equal(await root.evaluate(el=>el.scrollWidth),await root.evaluate(el=>el.clientWidth));
    const lead=await page.locator('.article-lead').boundingBox();
    assert.ok(lead.width<=740&&lead.width>=Math.min(width-60,350));
    assert.ok(Math.abs(lead.x+lead.width/2-width/2)<12);
  }
  await root.evaluate(el=>el.scrollTop=(el.scrollHeight-el.clientHeight)*0.44);
  await page.waitForFunction(()=>JSON.parse(localStorage['read.library']).some(r=>r.progress>0.43));
  const back=()=>page.locator('#back-to-library-btn').evaluate(b=>b.click());
  await back();await open();
  await page.waitForFunction(()=>{const el=document.querySelector('.web-article');return el&&Math.abs(el.scrollTop/(el.scrollHeight-el.clientHeight)-0.44)<0.02;});
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get('read-yellow')][0]?.toString()),target);
  await page.keyboard.press('f');
  await page.waitForFunction(()=>{const o=document.querySelector('#text-container [data-focus-word]');return o&&parseFloat(getComputedStyle(o).opacity)>.5;});
  const alignment=await page.evaluate(()=>{
    const root=document.querySelector('#text-container');
    const overlay=root.querySelector('[data-focus-word]').getBoundingClientRect();
    const words=[];const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let node;
    while(node=walker.nextNode()){
      const re=/\S+/g;let match;
      while(match=re.exec(node.textContent||'')){
        const range=document.createRange();range.setStart(node,match.index);range.setEnd(node,match.index+match[0].length);
        const rect=range.getBoundingClientRect();if(rect.width&&rect.height)words.push({text:match[0],left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom});
      }
    }
    const distance=w=>Math.abs(overlay.left-w.left)+Math.abs(overlay.top-w.top)+Math.abs(overlay.width-(w.right-w.left))+Math.abs(overlay.height-(w.bottom-w.top));
    words.sort((a,b)=>distance(a)-distance(b));
    const sentenceRects=[...(root.querySelector('[data-focus-sentence]')?.children||[])].map(el=>el.getBoundingClientRect());
    const word=words[0];
    return {word,offset:{x:overlay.left-word.left,y:overlay.top-word.top},sentenceContainsWord:sentenceRects.some(r=>r.left<=overlay.left+1&&r.right>=overlay.right-1&&r.top<=overlay.top+1&&r.bottom>=overlay.bottom-1)};
  });
  assert.ok(Math.abs(alignment.offset.x)<2&&Math.abs(alignment.offset.y)<2,`TTS word overlay offset: ${JSON.stringify(alignment)}`);
  assert.ok(alignment.sentenceContainsWord,`TTS sentence overlay misses active word: ${JSON.stringify(alignment)}`);
  await page.keyboard.press('f');
  await back();await page.locator('.book-card').filter({hasText:'Plain Markdown'}).first().click();
  await page.waitForSelector('#text-container h1');
  assert.equal(await root.count(),0);
  assert.deepEqual(errors,[]);
  console.log('Article layout, byline, source, headings, progress restoration and plain Markdown passed');
}finally{await browser.close();server?.httpServer.close();}
