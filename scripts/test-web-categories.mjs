// Categories in the built web app, syncing with the real sync service running in memory here.
// Usage: node scripts/test-web-categories.mjs [screenshot folder]   (build web/ first)
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright-core';
import {preview} from 'vite';
import {createApp} from '../sync-server/server.mjs';
import {MemoryStore} from '../sync-server/store.mjs';
import {MemoryFiles} from '../sync-server/files.mjs';
import {exchange} from '../sync-server/kindle.mjs';
const shots=process.argv[2];
const web=await preview({root:'web',preview:{host:'127.0.0.1',port:0}});
const url='http://127.0.0.1:'+web.httpServer.address().port;
const store=new MemoryStore(),files=new MemoryFiles();
const api=http.createServer(createApp({store,files,verifyToken:async t=>t.slice(4)}));
await new Promise(r=>api.listen(0,'127.0.0.1',r));
const apiUrl=files.base='http://127.0.0.1:'+api.address().port;
const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'msedge'});
const bookId=key=>createHash('sha256').update('book|*|'+key).digest('hex');

async function check(mobile){
  const uid=mobile?'phone':'desktop',errors=[];
  const ctx=await browser.newContext({isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',deviceScaleFactor:shots?2:1,viewport:mobile?{width:390,height:844}:{width:1280,height:1000}});
  ctx.setDefaultTimeout(15000);
  await ctx.route('**/*',async route=>{
    const req=route.request(),target=new URL(req.url());
    if(target.origin===url||target.origin===apiUrl||target.protocol==='blob:'||target.protocol==='data:')return route.continue();
    const headers={'Access-Control-Allow-Origin':url,'Access-Control-Allow-Headers':'Content-Type, Authorization'};
    if(req.method()==='OPTIONS')return route.fulfill({headers,status:204});
    if(!target.pathname.startsWith('/v1/'))return route.abort();
    const res=await fetch(apiUrl+target.pathname+target.search,{method:req.method(),headers:{authorization:req.headers().authorization||'','content-type':'application/json'},body:req.postData()||undefined});
    return route.fulfill({headers,status:res.status,contentType:'application/json',body:await res.text()});
  });
  const page=await ctx.newPage();
  page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(url,{waitUntil:'domcontentloaded'});
  await page.evaluate(uid=>{
    localStorage['read.library']=JSON.stringify(Array.from({length:12},(_,n)=>({id:'g'+(n+1),contentKey:'sha256:g'+(n+1),title:'Study guide '+(n+1),author:n<6?'M. Trader':'H. Storian',
      format:'epub',filePath:'g'+n+'.epub',coverDataUrl:null,lastCfi:null,progress:0,addedAt:1000+n,updatedAt:1000+n})));
    localStorage['read.sync.auth']=JSON.stringify({uid,email:uid+'@example.test',idToken:'dev:'+uid,refreshToken:'r',expiresAt:Date.now()+3600000});
  },uid);
  await page.reload({waitUntil:'domcontentloaded'});
  const bar=page.locator('#category-bar'),dialog=page.locator('#category-dialog'),cards=page.locator('#library-grid .book-card');
  const chip=name=>bar.locator('.category-chip',{has:page.getByText(name,{exact:true})});
  const chips=async()=>(await bar.locator('.category-chip').evaluateAll(all=>all.map(c=>[...c.children].map(x=>x.textContent).join(' '))));
  const fits=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'no sideways scrolling');
  const until=async(what,fn)=>{for(let n=0;n<60;n++){if(await fn())return;await page.waitForTimeout(250);}throw Error('Timed out: '+what);};
  const server=async()=>exchange(store,files,uid,{action:'category',category:'none'},'full');
  const syncNow=()=>page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await cards.first().waitFor();
  assert.deepEqual(await chips(),[]);
  // A first category, with several documents at once.
  await bar.getByText('+ New category').click();
  await page.keyboard.type('Machine learning for trading');
  await page.keyboard.press('Enter');
  await dialog.getByRole('heading',{name:'Machine learning for trading'}).waitFor();
  const rows=dialog.locator('.category-row:visible');
  assert.deepEqual((await rows.allInnerTexts()).map(t=>t.split('\n')[0]).slice(0,3),['Study guide 1','Study guide 2','Study guide 3']);
  await dialog.getByLabel('Search documents').fill('trader');
  assert.equal(await rows.count(),6);
  for(let n=0;n<6;n++)await rows.nth(n).click();
  if(shots)await page.screenshot({path:`${shots}/categories-choose-${uid}.png`});
  await dialog.getByRole('button',{name:'Done'}).click();
  assert.equal(await cards.count(),6);
  assert.deepEqual(await chips(),['All categories 12','Machine learning for trading 6','Not in a category 6']);
  // One document at a time, from its cover, with a new name typed there.
  await chip('Not in a category').click();
  assert.equal(await cards.count(),6);
  await chip('All categories').click();
  const card=cards.filter({hasText:'Study guide 12'}).first();
  await card.scrollIntoViewIfNeeded();
  if(!mobile)await card.hover();
  await card.locator('.book-file').click();
  await dialog.getByLabel('Category name').fill('History');
  await dialog.getByRole('button',{name:'Add',exact:true}).click();
  await dialog.locator('.category-row',{hasText:'Machine learning'}).click();
  assert.equal(await dialog.locator('input:checked').count(),2);
  await dialog.getByRole('button',{name:'Done'}).click();
  assert.deepEqual(await chips(),['All categories 12','History 1','Machine learning for trading 7','Not in a category 5']);
  await fits();
  // With search and format filters.
  await chip('Machine learning for trading').click();
  await page.fill('#library-search','storian');
  assert.equal(await cards.count(),1);
  await page.fill('#library-search','');
  if(shots){await bar.scrollIntoViewIfNeeded();await page.screenshot({path:`${shots}/categories-library-${uid}.png`});}
  // The Kindle sees the same, and its change arrives here.
  const known=JSON.parse(await page.evaluate(()=>localStorage['read.categories']));
  const history=Object.keys(known).find(id=>known[id].name==='History');
  // Files are not in this browser, so they never upload; put stand-ins where the service looks for them.
  files.exists=async()=>true;
  await until('the first sync',async()=>(await server()).books?.length===5);
  await exchange(store,files,uid,{action:'file',id:bookId('sha256:g2'),changes:{[history]:true}},'full');
  await exchange(store,files,uid,{action:'newCategory',category:'e'.repeat(32),name:'From the Kindle'},'full');
  await syncNow();
  await until('the Kindle change',async()=>(await chips()).includes('History 2'));
  assert.ok((await chips()).includes('From the Kindle 0'));
  // Rename, then delete: documents stay.
  await chip('History').click();
  await bar.getByText('Edit category').click();
  await dialog.getByLabel('Category name').fill('World history');
  await dialog.getByRole('button',{name:'Rename'}).click();
  await dialog.getByRole('heading',{name:'World history'}).waitFor();
  await dialog.getByRole('button',{name:'Delete category'}).click();
  assert.ok((await chips()).includes('World history 2'),'one press does not delete');
  await dialog.getByRole('button',{name:/^Delete it/}).click();
  assert.equal(await cards.count(),12);
  // Kept after a reload, and no cards or names were lost.
  await page.reload({waitUntil:'domcontentloaded'});
  await cards.first().waitFor();
  assert.deepEqual(await chips(),['All categories 12','From the Kindle 0','Machine learning for trading 7','Not in a category 5']);
  // Two tabs: a change in each, neither lost.
  const other=await ctx.newPage();
  await other.goto(url,{waitUntil:'domcontentloaded'});
  const file=async(tab,title)=>{
    const c=tab.locator('#library-grid .book-card',{hasText:title}).first();
    await c.locator('.book-file').click({force:true});
    await tab.locator('#category-dialog .category-row',{hasText:'From the Kindle'}).click();
    await tab.locator('#category-dialog').getByRole('button',{name:'Done'}).click();
  };
  await file(other,'Study guide 8');
  await file(page,'Study guide 9');
  await until('both tabs',async()=>(await chips()).includes('From the Kindle 2'));
  await other.close();
  // The bookshelf shows the chosen category too.
  await chip('From the Kindle').click();
  await page.click('[data-library-view="shelf"]');
  await page.locator('#bookshelf').waitFor();
  await page.click('[data-library-view="grid"]');
  assert.equal(await cards.count(),2);
  await fits();
  if(shots&&!mobile){
    await chip('Machine learning for trading').click();
    await page.evaluate(()=>document.documentElement.dataset.appearance='dark');
    await page.waitForTimeout(600);
    await bar.scrollIntoViewIfNeeded();
    await page.screenshot({path:`${shots}/categories-library-dark.png`});
  }
  assert.deepEqual(errors,[]);
  await ctx.close();
}
try {
  const done=await Promise.allSettled([check(false),check(true)]);
  for(const [n,r] of done.entries())if(r.status==='rejected')console.error(n?'phone:':'desktop:',r.reason);
  if(done.some(r=>r.status==='rejected'))process.exitCode=1;
  else console.log('Categories: making, filing, filters, Kindle changes, rename, delete, reload and two tabs passed on desktop and phone sizes');
} finally {await browser.close();web.httpServer.close();web.httpServer.closeAllConnections?.();api.close();api.closeAllConnections();}
