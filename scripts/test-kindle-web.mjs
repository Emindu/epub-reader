import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {preview} from 'vite';
const server=process.argv[2]?null:await preview({root:'web',preview:{host:'127.0.0.1',port:0}});
const url=process.argv[2]||'http://127.0.0.1:'+server.httpServer.address().port;
const browser=await chromium.launch({channel:'msedge'});
try {
  const page=await browser.newPage({serviceWorkers:'block'});
  page.setDefaultTimeout(15000);
  const actions=[];
  await page.route('**/*',route=>{
    const req=route.request(), target=new URL(req.url());
    if(target.pathname==='/api/article')return route.fulfill({contentType:'text/html',body:'<article><h1>Story</h1>'+('<p>Birds return to the garden every spring to find food.</p>').repeat(30)+'</article>'});
    if(target.origin===url)return route.continue();
    const headers={'Access-Control-Allow-Origin':url,'Access-Control-Allow-Headers':'Content-Type, Authorization'};
    const ok=json=>route.fulfill({headers,json});
    if(req.method()==='OPTIONS')return route.fulfill({headers,status:204});
    if(target.pathname==='/v1/kindle'){
      actions.push(req.postDataJSON());
      return ok({credential:'fixture',queued:true});
    }
    if(target.pathname==='/v1/files/upload')return ok({exists:true});
    if(target.pathname==='/v1/sync')return req.method()==='GET'?ok({items:[],cursor:0,more:false}):ok({results:req.postDataJSON().items.map(i=>({id:i.id,status:'ok'}))});
    return route.abort();
  });
  page.on('dialog',d=>d.accept());
  await page.addInitScript(()=>localStorage['read.sync.auth']=JSON.stringify({uid:'fixture',email:'fixture@example.test',idToken:'fake',refreshToken:'fake',expiresAt:Date.now()+600000}));
  await page.goto(url+'/https://example.com/story',{waitUntil:'domcontentloaded',timeout:60000});
  await page.waitForSelector('#article-actions');
  const click=id=>page.locator('#'+id).evaluate(e=>e.click());
  await click('article-dismiss');
  await click('send-kindle');
  await page.waitForFunction(()=>!document.querySelector('#send-kindle').disabled);
  assert.equal(actions[0]?.action,'send');
  assert.equal(actions[0].book,await page.evaluate(()=>JSON.parse(localStorage['read.library'])[0].contentKey));
  const download=page.waitForEvent('download');
  await click('kindle-pair');
  assert.equal((await download).suggestedFilename(),'readsync.json');
  await click('kindle-revoke');
  await page.waitForFunction(()=>!document.querySelector('#kindle-revoke').disabled);
  assert.deepEqual(actions.map(a=>a.action),['send','pair','revoke']);
  console.log('Save preview, queue article, pair and revoke passed with simulated account');
} finally { await browser.close();server?.httpServer.close(); }
