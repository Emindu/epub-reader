// Exercise both real clients with separate IndexedDBs and a disposable local backend.
import assert from 'node:assert/strict';
import http from 'node:http';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {createApp} from '../sync-server/server.mjs';
import {MemoryStore} from '../sync-server/store.mjs';
import {MemoryFiles} from '../sync-server/files.mjs';

const files=new MemoryFiles();
const server=http.createServer(createApp({store:new MemoryStore(),files,verifyToken:async token=>token}));
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base=files.base='http://127.0.0.1:'+server.address().port;
let browser;
async function device(root,account='reader'){
  const page=await browser.newPage();
  await page.route('**/*',r=>{
    const url=r.request().url();
    if(url===base+'/test')return r.fulfill({contentType:'text/html',body:'<body></body>'});
    if(url.startsWith('https://identitytoolkit.googleapis.com/'))
      return r.fulfill({json:{localId:account,email:account,idToken:account,expiresIn:'3600',refreshToken:'r'}});
    return url.startsWith(base+'/')?r.continue():r.abort();
  });
  await page.goto(base+'/test');
  const bundle=await build({stdin:{resolveDir:process.cwd(),contents:`
    import {Sync} from './${root}src/sync.ts';
    import {pdfStudy,watchStudy} from './src/pdf/sync.ts';
    import {markStore} from './src/pdf/storage.ts';
    Object.assign(window,{Sync,pdfStudy,watchStudy,markStore});`},bundle:true,write:false});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(async root=>{
    window.papers=['a','b'].map(x=>({id:root+x,contentKey:'sha256:'+x.repeat(64)}));
    window.key='read.pdf.research.v1';
    window.groups=()=>JSON.parse(localStorage.getItem(key)||'[]');
    window.marks=()=>markStore('readonly',s=>s.getAll());
    window.sync=new Sync({serviceUrl:location.origin,apiKey:'test'},{
      books:()=>papers.map(p=>p.contentKey),items:()=>[],apply:()=>{throw Error('legacy data affected')},
      onStatus(){},pdfStudy:f=>pdfStudy(papers,f)
    });
    watchStudy(()=>{});
    await sync.signIn('test@example.org','test',false);
  },root);
  return page;
}
async function run(page,enable=false){
  const error=await page.evaluate(async enable=>{
    if(enable)sync.setPdfEnabled(true);
    await sync.syncNow();
    return sync.status().lastError;
  },enable);
  assert.equal(error,'');
}
try{
  browser=await chromium.launch({channel:process.env.READ_BROWSER||'msedge'});
  const a=await device(''),b=await device('web/');
  await a.evaluate(async()=>{
    localStorage.setItem(key,JSON.stringify([{name:'Study',ids:['a','b'],links:[
      {text:'Compare',a:{id:'a',page:2},b:{id:'b',page:3}}]}]));
    for(const kind of ['Note','Drawing','Highlight','Area','Underline']){
      const mark={id:crypto.randomUUID(),book:'a',kind,color:'#edb727',page:2,created:Date.now(),
        boxes:[[.2,.3,.1,.2]],text:'quote',note:'note'};
      if(kind==='Drawing')mark.points=Array.from({length:9000},(_,i)=>[i/9000,.5]);
      if(kind==='Area')mark.image='data:image/png;base64,'+'ABCD'.repeat(20000);
      await markStore('readwrite',s=>s.put(mark));
    }
  });
  await run(a);
  await run(b,true);
  assert.deepEqual(await b.evaluate(()=>groups()),[]);
  await run(a,true);
  // A missing attachment must leave the entire pull unacknowledged.
  await b.route('**/v1/files/download?*',r=>r.fulfill({status:503,json:{error:'attachment unavailable'}}));
  assert.match(await b.evaluate(async()=>{await sync.syncNow();return sync.status().lastError;}),/attachment unavailable/);
  assert.deepEqual(await b.evaluate(()=>marks()),[]);
  assert.deepEqual(await b.evaluate(()=>groups()),[]);
  await b.unroute('**/v1/files/download?*');
  await run(b);
  const result=await b.evaluate(async()=>({groups:groups(),marks:await marks()}));
  assert.equal(result.groups.length,1);
  assert.equal(result.groups[0].links[0].b.id,'web/b');
  assert.deepEqual(result.groups[0].ids.sort(),['web/a','web/b']);
  assert.equal(result.marks.length,5);
  assert.ok(result.marks.every(m=>m.book==='web/a'));
  assert.equal(result.marks.find(m=>m.kind==='Drawing').points.length,9000);
  assert.equal(result.marks.find(m=>m.kind==='Area').image.length,80022);
  await b.evaluate(async()=>{
    const list=groups();
    list[0].links[0].text='edited';
    localStorage.setItem(key,JSON.stringify(list));
    for(const m of await marks()){
      if(m.kind==='Drawing')await markStore('readwrite',s=>s.delete(m.id));
      if(m.kind==='Note')await markStore('readwrite',s=>s.put({...m,note:'new'}));
    }
  });
  await a.evaluate(()=>{
    const list=groups();
    list[0].name='Renamed';
    localStorage.setItem(key,JSON.stringify(list));
  });
  await run(b);await run(a);await run(b);
  for(const page of [a,b]){
    assert.deepEqual(await page.evaluate(async()=>[groups()[0].name,groups()[0].links[0].text,
      (await marks()).length,(await marks()).find(m=>m.kind==='Note').note]),['Renamed','edited',4,'new']);
  }
  await b.evaluate(()=>localStorage.setItem(key,'[]'));
  await run(b);await run(a);
  assert.deepEqual(await a.evaluate(()=>groups()),[]);
  await b.evaluate(()=>{papers[0].id='reimported';});
  await run(b);
  assert.ok(await b.evaluate(async()=> (await marks()).every(m=>m.book==='reimported')));
  await b.evaluate(()=>sync.signOut());
  assert.equal(await b.evaluate(()=>localStorage.getItem('read.pdf.sync.account')),null);
  const other=await device('web/','different');
  await run(other,true);
  assert.deepEqual(await other.evaluate(()=>marks()),[]);
  console.log('PDF sync passed: opt-in, migration, attachments, mappings, edits, deletes, account isolation');
}finally{
  await browser?.close();
  server.close();
}
