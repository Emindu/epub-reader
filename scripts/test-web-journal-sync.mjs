import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {preview} from 'vite';
const mixed=process.argv.includes('--desktop');
const native=mixed?await preview({root:'.',preview:{host:'127.0.0.1',port:0}}):null;
const hosted=process.argv.find(arg=>arg.startsWith('https://'));
const server=hosted?null:await preview({root:'web',preview:{host:'127.0.0.1',port:0}});
const webUrl=hosted||'http://127.0.0.1:'+server.httpServer.address().port;
const browser=await chromium.launch({channel:'msedge'});
const items=new Map();
let seq=0;
async function device(id,seconds) {
  const desktop=mixed&&id==='one';
  const url=desktop?'http://127.0.0.1:'+native.httpServer.address().port:webUrl;
  const page=await browser.newPage({serviceWorkers:'block'});
  page.setDefaultTimeout(12000);
  await page.route('**/*',async route=>{
    const req=route.request();
    const target=new URL(req.url());
    if(target.origin===new URL(url).origin)return route.continue();
    const headers={'Access-Control-Allow-Origin':new URL(url).origin,'Access-Control-Allow-Headers':'Content-Type, Authorization'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const ok=json=>route.fulfill({headers,json});
    if(target.pathname==='/v1/files/upload')return ok({exists:true});
    if(target.pathname!=='/v1/sync')return route.abort();
    if(req.method()==='GET')return ok({items:[...items.values()].filter(i=>i.seq>Number(target.searchParams.get('since'))),cursor:seq,more:false});
    const results=req.postDataJSON().items.map(item=>{
      if(item.kind==='journal')assert.ok(item.key.endsWith('|'+id));
      items.set(item.id,{...item,seq:++seq});
      return {id:item.id,status:'ok'};
    });
    return ok({results});
  });
  await page.addInitScript(({id,seconds,desktop})=>{
    if(desktop)window.__TAURI_INTERNALS__={
      transformCallback:()=>1,
      invoke:async cmd=>{
        if(cmd==='take_opened_files')return [];
        if(cmd==='plugin:event|listen'||cmd==='plugin:fs|exists')return 1;
        throw Error('Unavailable in test');
      }
    };
    if(localStorage['read.library'])return;
    const t=Date.now(), day=new Date(t-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
    const book={id,title:'Test title',author:'Example',contentKey:'sha256:'+'b'.repeat(64),format:'pdf',filePath:'a.pdf',progress:0,addedAt:1,updatedAt:1};
    const recent={...book,id:'latest-'+id,title:'Latest across devices',contentKey:'sha256:'+'c'.repeat(64)};
    localStorage['read.library']=JSON.stringify([book,recent]);
    localStorage['read.sync.device']=id;
    localStorage['read.sync.auth']=JSON.stringify({uid:'fixture',email:'reader@example.test',idToken:'fake',refreshToken:'fake',expiresAt:t+600000});
    localStorage['read.journal']=JSON.stringify({[day]:{books:{[id]:{...book,seconds,sections:[],firstAt:t,lastAt:t,startProgress:0,endProgress:0}},reflection:''}});
    if (id==='one') {
      const days=JSON.parse(localStorage['read.journal']);
      days[day].books[recent.id]={...recent,seconds:90,sections:[],firstAt:t,lastAt:t+60000,startProgress:0,endProgress:0};
      localStorage['read.journal']=JSON.stringify(days);
    }
    localStorage['read.web.articleActivity']=JSON.stringify({[day]:{[id]:{reading:seconds*1000,idle:2000,listening:0,lastAt:t}}});
    localStorage['read.web.journalSegments']=JSON.stringify([{id,mode:'reading',start:t-seconds*1000,end:t}]);
  },{id,seconds,desktop});
  await page.goto(url);
  await synced(page);
  return page;
}
const synced=page=>page.waitForFunction(()=>document.querySelector('#sync-status').textContent.startsWith('Synced'));
async function enable(page){
  await page.locator('#sync-activity').evaluate(el=>el.click());
  await synced(page);
}
async function check(page,expected){
  await page.locator('#library-journal-btn').click();
  assert.equal(await page.locator('[data-article-time=reading]').innerText(),expected+'s');
  await page.locator('#journal-timeline').click();
  assert.equal((await page.locator('#journal-explore .jx-row').allInnerTexts()).some(t=>t.includes('Other device')),expected===30);
  await page.locator('#close-journal-btn').click();
}
try{
  const book='sha256:'+'b'.repeat(64), key='koreader:'+'a'.repeat(64);
  for(const [kind,name,data] of [
    ['highlight',key,{cfi:key,text:'Kindle fixture highlight',chapter:'KOReader',createdAt:Date.now(),color:'yellow'}],
    ['progress','',{lastCfi:'pdf-page-7',progress:0.7,finishedAt:null}],
  ]){
    const id=createHash('sha256').update([kind,book,name].join('|')).digest('hex');
    items.set(id,{kind,book,key:name,data,id,seq:++seq,updatedAt:Date.now()});
  }
  const a=await device('one',10);
  assert.equal(await a.evaluate(()=>JSON.parse(localStorage['read.library']).find(b=>b.id==='one').lastCfi),'pdf-page-7');
  await a.locator('#library-journal-btn').click();
  await a.getByText('Kindle fixture highlight',{exact:false}).first().waitFor({state:'attached'});
  await a.locator('#close-journal-btn').click();
  assert.ok(![...items.values()].some(i=>i.data?.webActivity));
  await enable(a);
  const b=await device('two',20);
  assert.equal(await b.locator('#continue-heading').innerText(),'Latest across devices');
  assert.equal(await b.locator('#sidebar-streak-today').innerText(),'2 min today');
  assert.ok((await b.locator('.book-card').first().innerText()).includes('Latest across devices'));
  await b.locator('#library-journal-btn').click();
  assert.equal(await b.locator('[data-article-group=read] strong').first().innerText(),'Latest across devices');
  assert.equal(await b.locator('.today-feature strong').innerText(),'Latest across devices');
  await b.locator('#close-journal-btn').click();
  await check(b,20);
  await enable(b);
  await check(b,30);
  await a.reload();await synced(a);
  if(mixed){
    await a.locator('#library-journal-btn').click();
    assert.match(await a.locator('#shared-activity').textContent(),/30s reading/);
    assert.equal(await a.locator('#sidebar-streak-today').textContent(),'2 min today');
    await a.locator('#close-journal-btn').click();
  } else await check(a,30);
  await b.reload();await synced(b);await check(b,30);
  assert.equal([...items.values()].filter(i=>i.data?.webActivity).length,2);
  await b.evaluate(()=>localStorage['read.web.activityAccount']='different');
  await check(b,20);
  await b.evaluate(()=>{
    localStorage['read.journal.remote']=localStorage['read.journal.remote.fixture'];
    const state=JSON.parse(localStorage['read.sync.state']);
    state.uid='second';
    localStorage['read.sync.state']=JSON.stringify(state);
    localStorage['read.sync.auth']=JSON.stringify({...JSON.parse(localStorage['read.sync.auth']),uid:'second'});
    localStorage['read.journal.remote.legacyOwner']=JSON.stringify('fixture');
  });
  await b.reload();
  await synced(b);
  assert.equal(await b.locator('#continue-heading').innerText(),'Test title');
  console.log(mixed?'Desktop + web':'Two web devices', ' opt-in, account gating, stable content IDs, repeat sync and timeline passed');
}finally{await browser.close();await server?.close();await native?.close();}
