import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {preview} from 'vite';
// Usage: node scripts/test-web-kindle-status.mjs [url] [screenshot folder]
const server=process.argv[2]?null:await preview({root:'web',preview:{host:'127.0.0.1',port:0}});
const url=process.argv[2]||'http://127.0.0.1:'+server.httpServer.address().port;
const shots=process.argv[3];
const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'msedge'});
const DAY=86400000,now=Date.now();
const full={paired:true,scope:'full',expiresAt:now+80*DAY,
  status:{at:now-5*60000,battery:72,charging:false,charged:false,freeBytes:2.4e9,totalBytes:6.1e9,model:'KindleBasic3',version:'v2026.10',page:12,pages:64,downloads:7,blocked:0},
  book:{key:'k',title:'A <b>story</b> of birds',author:'A. Writer',progress:0.19,finished:false},
  inbox:{count:7,titles:['One','Two','Three','Four','Five']},reading:{today:1500,week:9000}};
const bare={...full,status:null,book:null,inbox:{count:0,titles:[]},reading:null};
try {
  for(const mobile of [false,true]){
    const ctx=await browser.newContext({isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',viewport:mobile?{width:390,height:844}:{width:1280,height:900}});
    ctx.setDefaultTimeout(15000);
    const page=await ctx.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(String(e)));
    let answer=full,asked=null;
    await page.route('**/*',route=>{
      const req=route.request(),target=new URL(req.url());
      if(target.origin===url)return route.continue();
      const headers={'Access-Control-Allow-Origin':url,'Access-Control-Allow-Headers':'Content-Type, Authorization'};
      if(req.method()==='OPTIONS')return route.fulfill({headers,status:204});
      if(target.pathname==='/v1/kindle'){asked=req.postDataJSON();return answer?route.fulfill({headers,json:answer}):route.fulfill({headers,status:500,json:{error:'internal error'}});}
      if(target.pathname==='/v1/sync')return route.fulfill({headers,json:req.method()==='GET'?{items:[],cursor:0,more:false}:{results:[]}});
      return route.abort();
    });
    const nav=name=>page.click(`[data-library-nav="${name}"]`);
    const shown=async()=>[await page.locator('#kindle-view').isVisible(),await page.locator('#news-view').isVisible(),await page.locator('.library-main h1:visible').first().innerText()];
    const cards=page.locator('#kindle-cards');
    const refresh=async next=>{answer=next;await page.click('#kindle-refresh');await page.waitForFunction(()=>!document.querySelector('#kindle-refresh').disabled);};
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await nav('kindle');
    assert.match(await cards.innerText(),/Sign in to see your Kindle/);
    await page.evaluate(()=>localStorage['read.sync.auth']=JSON.stringify({uid:'fixture',email:'fixture@example.test',idToken:'fake',refreshToken:'fake',expiresAt:Date.now()+3600000}));
    await page.reload({waitUntil:'domcontentloaded'});
    assert.equal(await page.locator('#kindle-view').isVisible(),false);
    await nav('kindle');
    await cards.getByText('72%').waitFor();
    assert.equal(asked.action,'status');assert.match(asked.day,/^\d{4}-\d\d-\d\d$/);
    const text=await cards.innerText();
    for(const part of ['A <b>story</b> of birds','19% read · page 12 of 64','25 min','2 h 30 min in the last 7 days','2.4 GB free','7 articles','and 2 more','Kindle Basic 3','KOReader v2026.10'])
      assert.ok(text.includes(part),part);
    assert.match(await page.locator('#kindle-seen').innerText(),/^Last connected 5 min ago/);
    assert.ok(!text.includes('Needs attention')&&!text.includes('Open here'));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'no sideways scrolling');
    if(shots){
      await page.screenshot({path:`${shots}/kindle-${mobile?'phone':'desktop'}.png`});
      await page.evaluate(()=>document.documentElement.dataset.appearance='dark');
      await page.waitForTimeout(700);
      await page.screenshot({path:`${shots}/kindle-${mobile?'phone':'desktop'}-dark.png`});
    }
    // Moving between pages shows exactly one of them.
    await nav('news');assert.deepEqual((await shown()).slice(0,2),[false,true]);
    await nav('kindle');assert.deepEqual((await shown()).slice(0,2),[true,false]);
    await nav('library');assert.deepEqual((await shown()).slice(0,2),[false,false]);
    assert.equal(await page.locator('.sidebar-nav-item.active').getAttribute('data-library-nav'),'library');
    await nav('kindle');
    await refresh({...full,status:{...full.status,battery:9,blocked:1,page:null,freeBytes:null},expiresAt:now+3*DAY-60000});
    assert.match(await cards.innerText(),/Low, charge it soon[\s\S]*1 change\n[\s\S]*in 3 days\. Pair again/);
    await refresh(null);
    assert.match(await page.locator('#kindle-seen').innerText(),/Couldn't load.*internal error/);
    assert.match(await cards.innerText(),/9%/,'the last answer stays');
    await refresh(bare);assert.match(await cards.innerText(),/Waiting for the Kindle[\s\S]*0 articles/);
    await refresh({...bare,scope:'core'});assert.match(await cards.innerText(),/Full pairing is needed/);
    await refresh({...bare,expiresAt:now-1});assert.match(await cards.innerText(),/Pairing has expired/);
    await refresh({...bare,paired:false,expiresAt:null});assert.match(await cards.innerText(),/No Kindle is paired/);
    assert.deepEqual(errors,[]);
    await ctx.close();
  }
  console.log('Kindle page: sign-in, status, navigation, low battery, failure and pairing states passed on desktop and phone sizes');
} finally { await browser.close();server?.httpServer.close(); }
