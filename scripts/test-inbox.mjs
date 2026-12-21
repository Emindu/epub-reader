// Production reader bundles, the actual MCP SDK client and a local relay.
// No production credentials, library data or storage writes.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {preview} from 'vite';
import {createApp} from '../cloud-mcp/app.mjs';
import {digest} from '../cloud-mcp/auth.mjs';
import {Client} from '../cloud-mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import {StreamableHTTPClientTransport} from '../cloud-mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
import {fixture} from './pdf-fixture.mjs';

const journalOnly=process.argv.includes('--journal');
const target=process.argv.find(v=>v.startsWith('https://'));
const hosted=process.argv.includes('--hosted')||!!target;
const issuer='https://test.example',uid='fixture',token='u'.repeat(43);
const store=new Map();
const grants={
  get:k=>store.get(k),put:(k,v)=>store.set(k,v),remove:k=>store.delete(k),
  list:p=>[...store.keys()].filter(k=>k.startsWith(p))
};
const evidenceRows=['Bayesian probability updates beliefs','Evidence changes probability'].map((text,i)=>({
  id:digest('mark'+i),kind:'highlight',book:'book'+i,data:{text}
}));
let snapshot={};
const file={kind:'book',id:digest('book|*|cars'),key:'cars',updatedAt:1,data:{title:'Manual',format:'txt'}};
const memory={
  semantic:{
    async read(){return structuredClone(snapshot);},
    async write(_,generation,index){snapshot={generation:1,index};},
    async erase(){snapshot={};}
  },
  async catalog(){return [file];},
  async file(){return Buffer.from('Automobile servicing and engine maintenance');},
  async evidence(){return evidenceRows;},
  async titles(){return new Map([[file.id,file],...evidenceRows.map((r,i)=>[digest('book|*|'+r.book),{data:{title:'Methods '+i}}])]);},
  async get(user,key){return key===file.id?file:evidenceRows.find(r=>r.id===key)||(await this.titles()).get(key);}
};
let savedCards=[];
const reviews={
  async read(user){assert.equal(user,uid);return {generation:1,cards:structuredClone(savedCards)};},
  async write(user,generation,cards){assert.equal(user,uid);assert.equal(generation,1);savedCards=cards;}
};
const relay=createApp({issuer,apiKey:'fake',allowed:new Set([uid]),db:memory,reviews,grants,
  usage:async()=>({asOf:Date.now(),metrics:{requests:{'read-web':420},cpu:{all:13},memory:{all:27},reads:{all:601},writes:{all:3}}}),
  verify:async t=>({uid:t==='fake'?uid:'denied'})}).listen(0,'127.0.0.1');
await new Promise(r=>relay.once('listening',r));
const base='http://127.0.0.1:'+relay.address().port;
const browser=await chromium.launch({channel:process.env.READ_BROWSER||'msedge'});
try{
  for(const web of hosted||journalOnly?[true]:[false,true]){
    store.clear();savedCards=[];
    store.set('access/'+digest(token),{uid,expires:Date.now()+180000,resource:issuer+'/mcp',client:'read-claude'});
    const client=new Client({name:'inbox-test',version:'1.0'});
    await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{
      requestInit:{headers:{Authorization:'Bearer '+token}}
    }));
    const server=hosted?null:await preview({root:web?'web':'.',preview:{host:'127.0.0.1',port:0}});
    const cloud='https://read-web-82386277894.asia-south1.run.app';
    const origin=hosted?(target||cloud):'http://127.0.0.1:'+server.httpServer.address().port;
    const page=await browser.newPage({viewport:{width:1300,height:900}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(hosted?40000:10000);
    try{
      await page.route('**/*',async route=>{
        const req=route.request();
        if(req.url().startsWith(origin+'/'))return route.continue();
        const path=new URL(req.url()).pathname;
        if(!['/live/inbox','/live/knowledge','/live/semantic','/live/usage'].includes(path))return route.abort();
        const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'Content-Type, Authorization'};
        if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
        const res=await fetch(base+path,{method:'POST',headers:{origin:web?cloud:'http://tauri.localhost',
          authorization:req.headers().authorization,'content-type':'application/json'},body:req.postData()});
        return route.fulfill({status:res.status,headers,json:await res.json()});
      });
      await page.addInitScript(({web,bytes})=>{
        localStorage['read.sync.auth']=JSON.stringify({uid:'fixture',email:'reader@example.test',idToken:'fake',refreshToken:'fake',expiresAt:Date.now()+600000});
        localStorage['read.library']??=JSON.stringify([{id:'prob',title:'Probability',author:'Test',filePath:'prob.pdf',
          storedRelPath:'books/prob.pdf',progress:0,addedAt:1,updatedAt:1,format:'pdf'}]);
        if(!web)window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(cmd,args)=>{
          if(cmd==='take_opened_files')return [];
          if(cmd==='plugin:event|listen'||cmd==='plugin:fs|exists')return 1;
          if(cmd==='plugin:fs|read_file')return bytes;
          if(cmd==='plugin:fs|write_file'){window.written=new TextDecoder().decode(args);return;}
          throw Error('Unavailable in test');
        }};
      },{web,bytes:fixture()});
      await page.goto(origin);
      if(web)await page.evaluate(bytes=>new Promise((resolve,reject)=>{
        const db=indexedDB.open('read-web',1);
        db.onupgradeneeded=()=>db.result.createObjectStore('blobs');
        db.onsuccess=()=>{
          const tx=db.result.transaction('blobs','readwrite');
          tx.objectStore('blobs').put(new Uint8Array(bytes),'books/prob.pdf');
          tx.oncomplete=()=>{db.result.close();resolve();};tx.onabort=()=>reject(tx.error);
        };
      }),fixture());
      const panel=page.locator('.ci-dialog');
      const click=name=>panel.getByRole('button',{name,exact:true}).click();
      const open=async()=>{
        await page.waitForFunction(()=>!document.querySelector('#connect-inbox').hidden);
        await page.locator('#connect-inbox').evaluate(b=>b.click());
        await panel.locator('section:not([inert])').waitFor();
      };
      const select=name=>panel.locator('.ci-row').filter({hasText:name}).first().click();
      const send=async(name,args)=>{
        const result=await client.callTool({name,arguments:args});
        assert.ok(!result.isError,JSON.stringify(result.content));
      };
      await open();
      await panel.getByRole('checkbox').click();
      await page.waitForFunction(()=>document.querySelector('.ci-controls input')?.checked);
      await panel.getByText('Receiving drafts for 30 days.').waitFor();
      if(journalOnly){
        await click('Close');
        await page.evaluate(()=>{
          localStorage['read.marks.prob']=JSON.stringify({bookmarks:[],highlights:[
            {text:'Evidence updates beliefs',chapter:'Prior',createdAt:Date.now()},
            {text:'Earlier material',chapter:'Intro',createdAt:1}
          ]});
          localStorage['read.vocab.prob']=JSON.stringify({words:[{word:'prior',definition:'Initial belief',createdAt:Date.now()}]});
        });
        await page.evaluate(()=>new Promise((resolve,reject)=>{
          const req=indexedDB.open('read-pdf-annotations',1);
          req.onupgradeneeded=()=>req.result.createObjectStore('marks',{keyPath:'id'}).createIndex('book','book');
          req.onsuccess=()=>{
            const tx=req.result.transaction('marks','readwrite');
            tx.objectStore('marks').put({id:'a',book:'prob',kind:'Note',page:2,note:'PDF test note',created:Date.now()});
            tx.oncomplete=()=>{req.result.close();resolve();};
            tx.onabort=()=>reject(tx.error);
          };
        }));
        await page.locator('#library-journal-btn').click();
        await page.locator('#journal-entries').click();
        await page.fill('#journal-reflection','My own words');
        await page.locator('#journal-knowledge').click();
        const view=page.locator('#journal-explore');
        await view.getByText('PDF test note').waitFor();
        await view.getByText('prior — Initial belief').waitFor();
        const prompt=view.locator('textarea');
        const text=await prompt.inputValue();
        const title=text.match(/Daily reflection [0-9-]+/)[0];
        assert.ok(text.includes('get_daily_journal')&&!text.includes('Evidence updates beliefs'));
        assert.ok(!(await view.innerText()).includes('Earlier material'));
        await view.getByPlaceholder('Search captures').fill('Evidence');
        await view.getByRole('checkbox').check();
        assert.ok((await prompt.inputValue()).includes('Evidence updates beliefs'));
        await page.setViewportSize({width:375,height:812});
        assert.ok(await view.evaluate(el=>el.scrollWidth<=el.clientWidth+2));
        await send('create_daily_reflection',{day:title.slice(-10),markdown:'Evidence can change a prior.'});
        assert.equal(await view.locator('.jk-result').count(),0);
        await view.getByRole('button',{name:'Connect Inbox',exact:true}).click();
        await select(title);await click('Save');
        await panel.getByText('Saved document.').waitFor();
        await click('Close');
        await view.locator('.jk-result summary').click();
        await view.getByText('Add to my reflection',{exact:true}).click();
        const answer=await page.inputValue('#journal-reflection');
        assert.ok(answer.startsWith('My own words')&&answer.includes('Evidence can change a prior.'));
        await page.locator('#journal-prev').click();
        await page.locator('#journal-knowledge').click();
        assert.equal(await view.locator('.jk-result').count(),0);
        await page.reload();
        await page.locator('#library-journal-btn').click();
        await page.locator('#journal-entries').click();
        assert.equal(await page.inputValue('#journal-reflection'),answer);
        assert.deepEqual(errors,[]);
        console.log('Web knowledge, MCP approval, correct date and reflection persistence passed');
        continue;
      }
      const search=await client.callTool({name:'search_reading_memory',arguments:{query:'Bayesian'}});
      const {hits}=JSON.parse(search.content[0].text);
      await send('create_recall_deck',{title:'Statistics',cards:[{question:'What updates?',answer:'Beliefs',source:hits[0].source}]});
      await click('Refresh');await select('Statistics');await click('Save');
      await panel.getByText('Saved recall deck.').waitFor();
      await click('Review');await click('Show answer');await click('Good · 1 day');
      await panel.getByText('0 due · 1 saved').waitFor();
      if(web)await page.setViewportSize({width:375,height:812});
      await click('Usage');
      await panel.getByText('Cloud usage').waitFor();
      assert.equal(await panel.locator('progress').count(),5);
      assert.equal(await panel.locator('progress').first().evaluate(p=>p.value),420);
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2));
      await click('Knowledge');
      await click('Enable indexing');
      await panel.getByText(/1 book · 1 passage/).waitFor();
      await panel.getByLabel('Search reading memory').fill('car mechanic');await click('Search');
      await panel.getByText('Manual',{exact:true}).waitFor();
      const matches=await client.callTool({name:'search_reading_memory',arguments:{query:'car mechanic'}});
      assert.equal(JSON.parse(matches.content[0].text).mode,'hybrid');
      page.once('dialog',d=>d.accept());
      await click('Erase index');await panel.getByText('Enable indexing').waitFor();
      await panel.getByLabel('Search mode').selectOption('classic');
      await panel.getByLabel('Search reading memory').fill('Bayesian');await click('Search');
      await panel.getByText('Related via probability').waitFor();
      await click('Open graph');await panel.locator('svg g').first().waitFor();await click('‹ Results');
      await panel.getByText('Make card').first().click();
      await panel.getByLabel('Question',{exact:true}).fill('What changes probability?');
      await panel.getByLabel('Answer',{exact:true}).fill('Evidence');
      await click('Save card');await panel.getByText(/Card saved/).waitFor();
      await click('Review');await panel.getByText('1 due · 2 saved').waitFor();
      if(web){
        assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2));
        await page.setViewportSize({width:1300,height:900});
      }
      await click('Pending · 0');
      await send('send_document',{title:'New paper',markdown:'# Evidence\n\nA **new** paper.'});
      await send('send_document',{title:'Invalid content',markdown:'<img src="https://example.invalid/leak">'});
      await send('create_study_note',{title:'Study session',note:'An observation',source:'Page 1'});
      await send('create_annotation',{title:'Probability',location:'pdf-page-1',note:'Consider the prior.'});
      await send('create_mind_map',{title:'Concepts',nodes:[{id:'r',label:'Root'},{id:'a',label:'Branch',parent:'r'}]});
      await send('create_reading_plan',{title:'Study week',goal:'Learn',steps:[{task:'Read page 5',minutes:15},{task:'Review'}]});
      await click('Refresh');
      await select('Invalid content');await click('Save');
      await panel.getByText(/Send Markdown without HTML/).waitFor();await click('Decline');
      assert.equal(await page.evaluate(()=>JSON.parse(localStorage['read.library']).length),1);
      for(const title of ['New paper','Study session']){
        await select(title);await click('Save');await panel.getByText(/^Saved /).waitFor();
        assert.ok(await page.evaluate(t=>JSON.parse(localStorage['read.library']).some(b=>b.title===t),title));
      }
      await select('Concepts');await click('Collapse');
      assert.equal(await panel.locator('svg g').count(),1);await click('Expand all');
      assert.equal(await panel.locator('svg g').count(),2);await click('Save');
      await panel.getByText('Saved mind map.').waitFor();
      await click('Pending · 2');await select('Study week');await click('Save');
      await panel.getByText('Saved reading plan.').waitFor();await select('Study week');
      await panel.locator('.ci-task input').first().check();
      await click('Close');await page.reload();await open();await click('My maps & plans');
      await select('Study week');assert.ok(await panel.locator('.ci-task input').first().isChecked());
      await click('‹ Back');await select('Concepts');await panel.locator('svg g').first().waitFor();
      await click('Close');await open();await select('Probability');await click('Save');
      await panel.getByText(/Open the original book/).waitFor();
      await click('Close');
      await page.locator('.book-card').filter({hasText:'Probability'}).first().click();
      await page.waitForSelector('.rp-host .textLayer span');
      await open();await select('Probability');await click('Save');
      await panel.getByText('Saved annotation.').waitFor();await click('Close');
      await page.locator('.rp-host').getByRole('button',{name:'Annotations',exact:true}).first().click();
      await page.getByText('Consider the prior.',{exact:true}).first().waitFor();
      assert.deepEqual(errors,[]);
      console.log(hosted?'hosted web':web?'web':'desktop','inbox passed');
    }catch(err){console.log((await page.locator('.ci-dialog').innerText().catch(()=>'' )).slice(0,400),errors);throw err;}
    finally{await page.close();await client.close();server?.httpServer.close();}
  }
}finally{await browser.close();relay.close();}
