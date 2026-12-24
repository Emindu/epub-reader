import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
const base=process.argv[2]||'http://localhost:43932';
const server=process.argv[2]?null:spawn(process.execPath,['web/server/server.mjs'],{env:{...process.env,PORT:'43932'}});
if(server)await once(server.stdout,'data');
const browser=await chromium.launch({channel:'msedge'});
try{
 for(const mobile of [false,true]){
  const page=await browser.newPage({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,viewport:mobile?{width:390,height:844}:{width:1280,height:800}});
  const errors=[],calls=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(15000);
  let invalid=true;
  const nodes={root:'Garden',branches:[{label:'Birds',points:['Nests','Food']},{label:'Spring',points:['Flowers']}]};
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.hostname==='local.test'){
      const headers={'access-control-allow-origin':base,'access-control-allow-headers':'content-type'};
      if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
      if(url.pathname==='/models')return route.fulfill({headers,json:{data:[{id:'fixture'}]}});
      return route.fulfill({headers,json:{choices:[{message:{content:'Local test summary'}}]}});
    }
    if(url.hostname==='model.test'){
      const headers={'access-control-allow-origin':base,'access-control-allow-headers':'content-type,authorization'};
      if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
      const prompt=req.postDataJSON().messages.at(-1).content;
      calls.push(prompt);
      const content=prompt.includes('Extract concise')?'Factual notes':prompt.includes('Return only JSON')?
        (invalid?'{"branches":[]}':JSON.stringify(nodes)):'Birds build nests in spring.';
      return route.fulfill({headers,contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\ndata: [DONE]\n\n'});
    }
    if(url.origin!==base)return route.abort();
    if(url.pathname==='/api/article')return route.fulfill({contentType:'text/html',body:'<html><head><title>Garden guide</title></head><body><article><h1>Garden guide</h1>'+
     '<p>Birds return to the garden every spring. They build nests in the trees and search for food among the flowers.</p>'.repeat(90)+'<p>Final detail about migration.</p></article></body></html>'});
    return route.continue();
  });
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async v=>window.copied=v}});
    if(sessionStorage.getItem('configured')==='local'){
      localStorage.removeItem('read.byok.cfg');
      localStorage['read.llm.config']=JSON.stringify({provider:'server',serverUrl:'https://local.test'});
      return;
    }
    if(!sessionStorage.getItem('configured'))return;
    localStorage['read.byok.cfg']=JSON.stringify({presetId:'openai',kind:'openai',model:'test',enabled:true,baseUrl:'https://model.test/v1',maxContextTokens:2000});
    localStorage['read.byok.key.openai']='test-only';
  });
  const open=async mode=>{
    await page.goto(base+'/'+mode+'/https://example.org/garden',{waitUntil:'domcontentloaded',timeout:45000});
    await page.waitForSelector('.article-study[open]');
    assert.equal(await page.getAttribute('.article-study [data-'+mode+']','aria-pressed'),'true');
  };
  const act=name=>page.locator('.article-study [data-'+name+']').click();
  await open('summary');
  await act('prompt');
  assert.match(await page.evaluate(()=>window.copied),/send_document.*Final detail/s);
  await act('map');
  await act('prompt');
  assert.match(await page.evaluate(()=>window.copied),/create_mind_map.*Final detail/s);
  await page.evaluate(()=>sessionStorage.setItem('configured','yes'));
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForSelector('.article-study[open]');
  assert.equal(calls.length,0);
  await act('run');
  await page.waitForSelector('.article-study .study-summary');
  assert.equal(calls.length,3);
  assert.match(calls[1],/Final detail/);
  await act('save');
  await page.getByText('Summary saved to your library.').waitFor();
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage['read.library']).length),1);
  await open('map');
  assert.equal(calls.length,3);
  await act('run');
  await page.getByText(/invalid map/).waitFor();
  invalid=false;
  await act('run');
  await page.waitForSelector('.article-study .rc-plane svg g');
  assert.equal(await page.locator('.article-study [data-id]').count(),6);
  await act('plus');
  await act('fold');
  assert.equal(await page.locator('.article-study [data-id]').count(),1);
  await act('reset');
  await act('save');
  await page.getByText(/Map saved for this/).waitFor();
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForSelector('.article-study .rc-plane svg g');
  assert.equal(calls.length,9);
  assert.deepEqual(errors,[]);
  await act('close');
  await page.click('#article-study');
  await page.waitForSelector('.article-study[open]');
  await page.evaluate(()=>sessionStorage.setItem('configured','local'));
  await open('summary');
  await act('run');
  await page.getByText('Local test summary').waitFor();
  assert.equal(calls.length,9);
  assert.deepEqual(errors,[]);
  console.log(mobile?'mobile':'desktop','summary, full-text chunks, Connect prompts, map validation, persistence and controls passed');
  await page.close();
 }
}finally{await browser.close();server?.kill()}
