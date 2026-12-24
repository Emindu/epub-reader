import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {preview} from 'vite';
const server=process.argv[2]?null:await preview({root:'web',preview:{host:'127.0.0.1',port:0}});
const base=process.argv[2]||'http://127.0.0.1:'+server.httpServer.address().port;
const browser=await chromium.launch({channel:'msedge'});
try{
 for(const missing of [false,true]){
  const page=await browser.newPage({serviceWorkers:'block',isMobile:missing,hasTouch:missing,viewport:missing?{width:390,height:844}:{width:1200,height:800}});
  page.setDefaultTimeout(15000);
  const url='https://example.org/ambition';
  let cloud=0,source=0,uploaded=0;
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(({url,missing})=>{
    if(localStorage['read.library'])return;
    localStorage['read.sync.auth']=JSON.stringify({uid:'fixture',email:'reader@example.test',idToken:'fake',refreshToken:'fake',expiresAt:Date.now()+600000});
    localStorage['read.library']=JSON.stringify([{id:'article',title:'How to be more ambitious',author:'Writer',sourceUrl:url,contentKey:'url:'+url,filePath:url,storedRelPath:missing?undefined:'books/article.md',cloudOnly:missing,format:'md',lastCfi:'scroll-0.3700',progress:.37,addedAt:100,updatedAt:200}]);
    localStorage['read.marks.article']=JSON.stringify({highlights:[],bookmarks:[{cfi:'scroll-0.3700',text:'Keep this note',createdAt:100}]});
  },{url,missing});
  await page.route('**/*',route=>{
    const req=route.request(),target=new URL(req.url());
    const headers={'Access-Control-Allow-Origin':base,'Access-Control-Allow-Headers':'Content-Type, Authorization','Access-Control-Allow-Methods':'GET, PUT, POST, OPTIONS'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const ok=json=>route.fulfill({headers,json});
    if(target.pathname==='/api/article'){
      source++;
      assert.equal(target.searchParams.get('url'),url);
      return route.fulfill({contentType:'text/html',body:'<html><head><title>Story</title></head><body><article>'+'<p>Recovered original. The article has plenty of readable sentences to scroll and test.</p>'.repeat(60)+'</article></body></html>'});
    }
    if(target.origin===base)return route.continue();
    if(target.pathname==='/v1/files/download'){
      cloud++;
      assert.equal(target.searchParams.get('book'),'url:'+url);
      return missing?route.fulfill({headers,status:404,json:{error:'no stored file for this book'}}):ok({url:'https://files.test/book'});
    }
    if(target.hostname==='files.test'){
      if(req.method()==='PUT'){uploaded++;return route.fulfill({headers,body:''})}
      return route.fulfill({headers,body:'Downloaded copy with text.\n\n'.repeat(100)});
    }
    if(target.pathname==='/v1/files/upload')return ok(missing?{exists:false,url:'https://files.test/book',contentType:'application/octet-stream'}:{exists:true});
    if(target.pathname==='/v1/sync')return req.method()==='GET'?ok({items:[],cursor:0,more:false}):ok({results:req.postDataJSON().items.map(i=>({id:i.id,status:'ok'}))});
    return route.abort();
  });
  await page.goto(base+'/',{waitUntil:'domcontentloaded'});
  await page.click('#recent-article-list button');
  if(missing){
    await page.waitForSelector('#article-restore');
    assert.equal(source,0);
    await page.click('#article-restore');
  }
  await page.waitForSelector('#text-container');
  await page.waitForFunction(()=>document.querySelector('#text-container').scrollTop>0);
  assert.match(await page.innerText('#text-container'),missing?/Recovered original/:/Downloaded copy/);
  if(missing){for(let i=0;i<50&&!uploaded;i++)await page.waitForTimeout(100);assert.ok(uploaded)}
  await page.goto(base+'/read/'+url,{waitUntil:'domcontentloaded'});
  await page.waitForSelector('#text-container');
  const records=await page.evaluate(()=>JSON.parse(localStorage['read.library']));
  assert.equal(records.length,1);
  assert.equal(records[0].id,'article');
  assert.ok(Math.abs(records[0].progress-.37)<.01);
  assert.match(await page.evaluate(()=>localStorage['read.marks.article']),/Keep this note/);
  assert.equal(cloud,1);
  assert.equal(source,Number(missing));
  assert.deepEqual(errors,[]);
  console.log(missing?'Missing cloud file restored and uploaded':'Evicted browser file redownloaded','progress, bookmark and cached reopen passed');
  await page.close();
 }
}finally{await browser.close();await server?.close()}
