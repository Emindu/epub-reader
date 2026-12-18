// Test the real stdio server against the built desktop UI in an isolated Edge profile.
// Only Tauri's event, filesystem and loopback transports are simulated here.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile,unlink } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { validateTree } from './schema.ts';
import JSZip from 'jszip';
import {fixture} from '../scripts/pdf-fixture.mjs';
import {schedule,updateProgress,retention} from '../src/connect/review.ts';

let now=new Date(2026,11,31,20).getTime(),state={step:0,due:now,reviews:[]};
for (const days of [1,3,7,30,30]) {
  const target=new Date(now);
  target.setDate(target.getDate()+days);
  target.setHours(0,0,0,0);
  state=updateProgress(state,'Good',now);
  assert.equal(state.due,target.getTime());
  now=state.due;
}
state=updateProgress(state,'Again',now);
assert.equal(state.step,0);
assert.equal(state.due-now,600000);
assert.deepEqual(retention([state],0,now+1),{correct:4,total:5,percent:80});
assert.equal(schedule(1,'Easy',now).label,'7 days');
assert.equal(schedule(1,'Hard',now).label,'1 day');

async function sampleBook() {
  const zip=new JSZip();
  zip.file('mimetype','application/epub+zip');
  zip.file('META-INF/container.xml','<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  const files=['copyright','intro','more','end'];
  zip.file('book.opf','<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">'+
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Sample</dc:title><dc:identifier id="uid">test</dc:identifier><dc:language>en</dc:language></metadata>'+
    '<manifest><item id="toc" properties="nav" href="nav.xhtml" media-type="application/xhtml+xml"/>'+
    files.map(f=>'<item id="'+f+'" href="'+f+'.xhtml" media-type="application/xhtml+xml"/>').join('')+
    '</manifest><spine>'+files.map(f=>'<itemref idref="'+f+'"/>').join('')+'</spine></package>');
  const html=(f,s)=>zip.file(f+'.xhtml','<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Sample</title></head><body>'+s+'</body></html>');
  html('nav','<nav epub:type="toc"><ol><li><a href="intro.xhtml">Introduction</a><ol><li><a href="intro.xhtml#topic">Topic</a></li><li><a href="end.xhtml#second">Second</a></li></ol></li></ol></nav>');
  html('copyright','<p>Copyright mechanical accuracy</p>');
  html('intro','<h1>Opening</h1><h2 id="topic">Topic</h2><p>https://substackcdn.com/image/fetch/w_1200/encoded</p>'+'<p>Consider the distribution of observations over time.</p>'.repeat(710));
  html('more','<p>Continuation</p>');
  html('end','<p>Final sentence.</p><h1 id="second">Unrelated</h1>');
  return zip.generateAsync({type:'base64'});
}

assert.throws(()=>validateTree({nodes:[{id:'a'},{id:'c',parent:'d'},{id:'d',parent:'c'}]}),/cycle/);
assert.throws(()=>validateTree({nodes:[{id:'a'},{id:'c',parent:'d'}]}),/Missing/);
const file = join(tmpdir(),'read-'+randomBytes(12).toString('hex')+'.json');
const server = await preview({root:fileURLToPath(new URL('..',import.meta.url)),preview:{host:'127.0.0.1',port:0}});
const origin = 'http://127.0.0.1:'+server.httpServer.address().port;
const client = new Client({name:'read-connect-test',version:'1'});
let browser, bridge;
try {
  browser = await chromium.launch({channel:process.env.READ_BROWSER || 'msedge'});
  const page = await browser.newPage({viewport:{width:1100,height:780}});
  page.setDefaultTimeout(5000);
  page.on('pageerror',error=>console.error(error.message));
  await page.route('**/*',r => r.request().url().startsWith(origin) ? r.continue() : r.abort());
  await page.addInitScript(()=>{
    const handlers=[];
    window.__TAURI_INTERNALS__ = {
      transformCallback: fn => handlers.push(fn)-1,
      invoke: async (cmd,args,options) => {
        if (cmd==='plugin:event|listen') {
          if (args.event==='read-connect-request') window.receive = handlers[args.handler];
          return 1;
        }
        if (cmd==='connect_start') { window.token=args.token; return; }
        if (cmd==='connect_reply') { window.reply=args.result; return; }
        if (cmd==='plugin:fs|exists') return true;
        if (cmd==='plugin:dialog|save') return 'memory.json';
        if (cmd==='plugin:fs|write_file') {
          sessionStorage.setItem('file:'+decodeURIComponent(options.headers.path),new TextDecoder().decode(args));
          return;
        }
        if (cmd==='plugin:fs|read_file' && args.path.endsWith('.epub')) return Uint8Array.from(atob(sessionStorage.epub),c=>c.charCodeAt(0));
        if (cmd==='plugin:fs|read_file' && args.path.endsWith('.pdf')) return JSON.parse(sessionStorage.pdf);
        if (cmd==='plugin:fs|read_file') return new TextEncoder().encode(sessionStorage.getItem('file:'+args.path) || '');
        if (cmd==='take_opened_files') return [];
        throw Error('No native plugin in test');
      }
    };
    localStorage.setItem('read.tts',JSON.stringify({engine:'system',vocaDefaulted:true}));
    const now=Date.now(), day=new Date(now-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
    const b={id:'one',title:'Earlier',author:'Author',format:'epub',seconds:60,firstAt:now-60000,lastAt:now,startProgress:.04,endProgress:.057,sections:['One']};
    const older=new Date(now-new Date().getTimezoneOffset()*60000-4*86400000).toISOString().slice(0,10);
    localStorage.setItem('read.journal',JSON.stringify({[day]:{books:{one:b,two:{...b,id:'two',title:'Later'}},reflection:'Private'},[older]:{books:{},reflection:'Connecting earlier ideas'}}));
    localStorage.setItem('read.journal.text',JSON.stringify({[day]:{one:{title:b.title,chars:6,sections:[{label:'One',parts:['Logged https://images.example.org/photo.jpg?width=300']}]}},
      [older]:{two:{title:'Long reading',chars:20000,sections:[{label:'Introduction',parts:['Body '.repeat(4000)]}]}}}));
    window.older=older;
  });
  await page.goto(origin);
  const launch='.sidebar-nav .rc-launch';
  await page.click(launch);
  const setting=k=>'#read-connect input[name='+k+']';
  assert.equal(await page.isChecked(setting('enabled')),false);
  await client.connect(new StdioClientTransport({
    command:process.execPath, args:[fileURLToPath(new URL('server.mjs',import.meta.url))],
    env:{...process.env,READ_CONNECT_SESSION:file},
  }));
  const call=(name,args={})=>client.callTool({name,arguments:args});
  const ok=async(name,args)=>{
    const result=await call(name,args);
    assert.ok(!result.isError,result.content[0].text);
    return result.structuredContent;
  };
  assert.equal((await client.listTools()).tools.length,20);
  const contextSchema=(await client.listTools()).tools.find(t=>t.name==='get_reading_context').inputSchema;
  assert.equal(contextSchema.properties.cursor.type,'string');
  const mapPrompt=await client.getPrompt({name:'daily-journal-knowledge',arguments:{date:'2026-01-01'}});
  assert.match(mapPrompt.messages[0].content.text,/2026-01-01.*get_daily_digest_context.*save_knowledge_map/);
  const recallPrompt=await client.getPrompt({name:'daily-journal-recall',arguments:{date:'2026-01-01'}});
  assert.match(recallPrompt.messages[0].content.text,/2026-01-01.*get_daily_digest_context.*save_recall_deck/);
  const prompt=await client.getPrompt({name:'daily-journal-digest',arguments:{date:'2026-01-01'}});
  assert.match(prompt.messages[0].content.text,/2026-01-01.*get_daily_digest_context.*save_daily_digest/);
  assert.equal((await call('read_status')).isError,true);
  await page.check(setting('enabled'));
  const token=await page.evaluate(()=>window.token);
  assert.equal(token.length,64);
  bridge=createServer(async socket=>{
    const lines=createInterface({input:socket,crlfDelay:Infinity});
    let ready=false;
    for await(const line of lines) {
      if (!ready) {
        if (line!==token) return socket.destroy();
        socket.write('ready\n'); ready=true; continue;
      }
      const answer=await page.evaluate(async request=>{
        window.reply=null;
        await window.receive({payload:{id:1,request}});
        return window.reply;
      },JSON.parse(line));
      socket.end(JSON.stringify(answer)+'\n');
      break;
    }
  });
  bridge.listen(0,'127.0.0.1');
  await once(bridge,'listening');
  await writeFile(file,JSON.stringify({port:bridge.address().port,token}));
  assert.equal((await ok('read_status')).online,true);
  assert.equal((await call('get_reading_context')).isError,true);
  assert.equal((await call('get_reading_history')).isError,true);
  assert.equal((await call('get_daily_digest_context')).isError,true);
  await page.check(setting('history'));
  const history=await ok('get_reading_history',{days:2});
  assert.deepEqual(history.entries.map(b=>b.title),['Earlier','Later']);
  assert.equal(history.entries[0].endPercent,5.7);
  assert.equal(history.totalActiveSeconds,120);
  assert.doesNotMatch(JSON.stringify(history),/Private|Logged/);
  assert.equal((await call('get_reading_passages')).isError,true);
  await page.check(setting('logs'));
  assert.match((await ok('get_reading_passages')).text,/Logged\s*$/);
  const ctx=await ok('get_daily_digest_context');
  assert.doesNotMatch(JSON.stringify(ctx),/Private|photo.jpg|bookId|location/);
  assert.equal(ctx.sources.length,1);
  const point={text:'The recorded passage is brief.',sources:['P1']};
  const draft={date:ctx.date,contextId:ctx.contextId,summary:'A short reading session.',takeaways:[point],
    concepts:[{term:'Reading',...point}],readingSummaries:[point],questions:['What stood out?'],nextReading:['Continue the chapter.']};
  assert.equal((await call('save_daily_digest',draft)).isError,true);
  const deck={date:ctx.date,contextId:ctx.contextId,title:'Reading practice',cards:[
    {kind:'choice',question:'Which word appears in the passage?',choices:['Missing','Logged','Unseen'],answer:'Logged',sources:['P1']},
    {kind:'open',question:'What is recorded?',answer:'A short passage.',sources:['P1']},
    {kind:'flashcard',question:'Recorded',answer:'Logged',explanation:'A record of reading.',sources:['P1']},
  ]};
  assert.equal((await call('save_recall_deck',deck)).isError,true);
  await page.check(setting('recall'));
  for (const bad of [{answer:'None'},{choices:['Logged','logged']},{sources:['P99']}])
    assert.equal((await call('save_recall_deck',{...deck,cards:[{...deck.cards[0],...bad}]})).isError,true);
  assert.equal((await ok('save_recall_deck',deck)).cards,3);
  assert.equal((await ok('save_recall_deck',deck)).id,ctx.contextId);
  assert.equal((await call('save_recall_deck',{...deck,title:'Replacement'})).isError,true);
  await page.check(setting('digests'));
  const past=await ok('get_daily_digest_context',{date:await page.evaluate(()=>window.older)});
  assert.ok(past.nextOffset);
  const pastDraft={...draft,date:past.date,contextId:past.contextId};
  const earlierMap={date:past.date,contextId:past.contextId,title:'Earlier ideas',
    concepts:[{id:'a',label:'Evidence',description:'Examining observations',sources:['P1']}],links:[]};
  await page.check(setting('knowledge'));
  assert.equal((await call('save_knowledge_map',earlierMap)).isError,true);
  assert.equal((await call('save_daily_digest',pastDraft)).isError,true);
  assert.equal((await call('save_recall_deck',{...deck,date:past.date,contextId:past.contextId})).isError,true);
  assert.equal((await ok('get_daily_digest_context',{date:past.date,contextId:past.contextId,offset:past.nextOffset})).nextOffset,null);
  assert.equal((await ok('save_knowledge_map',earlierMap)).concepts,1);
  assert.equal((await call('save_daily_digest',{...draft,date:past.date})).isError,true);
  assert.equal((await call('save_daily_digest',{...draft,takeaways:[{...point,sources:['P999']}]})).isError,true);
  assert.equal((await ok('save_daily_digest',draft)).id,ctx.contextId);
  assert.equal((await ok('save_daily_digest',draft)).id,ctx.contextId);
  await page.uncheck(setting('history'));
  assert.equal(await page.isChecked(setting('digests')),false);
  assert.equal(await page.isChecked(setting('recall')),false);
  assert.equal(await page.isChecked(setting('knowledge')),false);
  assert.equal((await call('save_knowledge_map',earlierMap)).isError,true);
  assert.equal((await call('get_reading_passages')).isError,true);
  assert.equal(await page.isChecked(setting('logs')),false);
  for (const k of ['metadata','documents','maps','show']) await page.check(setting(k));
  const close=()=>page.click('#read-connect [data-close]');
  await close();
  const doc={title:'Waves',markdown:'# Waves\n\nSound travels through air.\n\n**Frequency** determines pitch.'};
  assert.equal((await call('send_document',{...doc,markdown:'<img src=x onerror=alert(1)>'})).isError,true);
  assert.equal((await call('send_document',{...doc,markdown:'[click](javascript:alert(1))'})).isError,true);
  const created=await ok('send_document',doc);
  assert.equal((await ok('send_document',doc)).id,created.id);
  assert.equal(await page.locator('.book-card').count(),1);
  assert.equal((await ok('get_reading_context')).reading,false);
  await page.click('.book-card');
  await page.waitForSelector('#text-container p');
  assert.equal((await ok('get_reading_context')).title,'Waves');
  assert.equal((await call('get_reading_context',{scope:'page'})).isError,true);
  await page.mouse.move(24,10);
  await page.click('[title="More reading tools"]');
  await page.click('.desk-menu .rc-launch');
  await page.click('[data-tab="settings"]');
  await page.check(setting('passage'));
  assert.equal((await call('get_current_chapter')).isError,true);
  await page.check(setting('chapters'));
  await page.check(setting('history'));
  await page.check(setting('logs'));
  assert.equal(await page.isChecked(setting('scroll')),false);
  await page.check(setting('scroll'));
  await page.check(setting('digests'));
  await page.check(setting('knowledge'));
  assert.equal((await call('save_daily_digest',pastDraft)).isError,true);
  await close();
  const context=await ok('get_reading_context',{scope:'page'});
  assert.match(context.text,/Sound travels/);
  // Simulate the rendered output of an imported article, including a raw proxy URL.
  await page.evaluate(()=>{
    const p=document.createElement('p');
    p.id='article-example';
    p.innerHTML='Before https://substackcdn.com/image/fetch/w_800,c_limit/encoded '+
      '<img width="40" height="24" alt="Wave diagram"> <img width="10" height="10" alt=""> '+
      'https://example.org/chart.PNG?size=200 After https://example.org/article?ref=test.jpg '+
      '[ ](https://substackcdn.com/image/fetch/w_800,c_limit/encoded) [ ]() '+
      '![Useful caption](https://example.org/chart.png) [Article](https://example.org/story)';
    const pre=document.createElement('pre');
    pre.textContent='code\n    indented';
    p.insertAdjacentHTML('beforeend','<span style="display:none">Hidden text</span>');
    document.querySelector('#text-container').append(p,pre);
  });
  const articlePage=await ok('get_reading_context',{scope:'page'});
  const articleDocument=await ok('get_current_chapter');
  for (const result of [articlePage,articleDocument]) {
    assert.doesNotMatch(result.text,/substackcdn|chart\.PNG|Hidden text/);
    assert.match(result.text,/\[Image: Wave diagram\]/);
    assert.match(result.text,/After https:\/\/example.org\/article\?ref=test.jpg/);
    assert.doesNotMatch(result.text,/\[\s*\]\s*\(|\[\s*$/);
    assert.match(result.text,/Useful caption\s+\[Article\]\(https:\/\/example.org\/story\)/);
  }
  assert.match(articlePage.text,/Before\s+\[Image: Wave diagram\]\s+After/);
  assert.match(articleDocument.text,/code\n    indented/);
  assert.match(await page.locator('#article-example').innerText(),/substackcdn/);
  await page.evaluate(()=>{
    const p=document.querySelector('#article-example');
    p.style.whiteSpace='pre-wrap';
    p.textContent='Boundary [\n'+'\n'.repeat(100)+' ](https://substackcdn.com/image/fetch/w_800/encoded)';
  });
  assert.match((await ok('get_reading_context',{scope:'page'})).text,/Boundary\s*$/);
  const waitForScroll=async(title,marker)=>{
    const end=Date.now()+8000;
    while(Date.now()<end){
      const result=await ok('get_reading_passages',{title});
      if(result.includesScrolling && result.text.includes(marker)) return result.text;
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    assert.fail('Missing scrolling capture for '+title+' at '+marker);
  };
  await page.evaluate(()=>{
    const root=document.querySelector('#text-container');
    for (const text of ['Quickly skipped',Array.from({length:800},(_,i)=>'word'+i).join(' ')+' Final visible passage']) {
      const p=document.createElement('p');
      p.style.marginTop='1400px';
      p.textContent=text;
      root.append(p);
    }
  });
  const opening=await waitForScroll('Waves','Sound travels');
  assert.doesNotMatch(opening,/Quickly skipped|Final visible|substackcdn/);
  await page.evaluate(()=>{
    const root=document.querySelector('#text-container');
    root.scrollTop=root.scrollHeight/2;
    root.scrollTop=root.scrollHeight;
  });
  const recap=await waitForScroll('Waves','Final visible passage');
  assert.doesNotMatch(recap,/Quickly skipped|word100\b/);
  assert.equal((recap.match(/Sound travels/g)||[]).length,1);
  const firstWord=Number(recap.match(/word(\d+)/)[1]);
  await page.evaluate(()=>document.querySelector('#text-container').scrollTop-=180);
  const expanded=await waitForScroll('Waves','word'+(firstWord-1));
  const updated=await ok('get_daily_digest_context');
  const wave=updated.sources.find(p=>p.estimated && p.title==='Waves');
  assert.ok(wave);
  const dailyMap={date:updated.date,contextId:updated.contextId,title:'Patterns in sound',
    concepts:[{...earlierMap.concepts[0],label:'evidence'},{id:'b',label:'Frequency',description:'Cycles per second',sources:[wave.id]}],
    links:[{from:'a',to:'b',relation:'helps measure'}]};
  for (const change of [{links:[{...dailyMap.links[0],to:'x'}]},{links:[{...dailyMap.links[0],to:'a'}]},
    {concepts:[{...dailyMap.concepts[0],sources:['P999']},dailyMap.concepts[1]]}])
    assert.equal((await call('save_knowledge_map',{...dailyMap,...change})).isError,true);
  assert.equal((await ok('save_knowledge_map',dailyMap)).concepts,2);
  assert.equal((await ok('save_knowledge_map',dailyMap)).id,updated.contextId);
  assert.equal((await call('save_knowledge_map',{...dailyMap,title:'Replacement'})).isError,true);
  const wavePoint={text:'Sound travels through air.',sources:[wave.id]};
  const refreshed={...draft,contextId:updated.contextId,summary:'Wave mechanics and earlier reading.',
    takeaways:[wavePoint],concepts:[{term:'Frequency',...wavePoint}],readingSummaries:[point,wavePoint],
    connections:[{text:'Review both readings.',sources:['P1',wave.id]}]};
  assert.ok((await ok('save_daily_digest',refreshed)).saved);
  assert.equal(expanded.split('word'+firstWord+' ').length,2);
  assert.doesNotMatch(await page.evaluate(()=>localStorage['read.journal.text']),/Final visible/);
  await page.evaluate(()=>document.querySelector('#text-container').scrollTop=0);
  await page.evaluate(()=>getSelection().selectAllChildren(document.querySelector('#text-container strong')));
  assert.equal((await ok('get_reading_context',{scope:'selection'})).text,'Frequency');
  const tree={title:'Sound',show:true,nodes:[
    {id:'a',label:'Sound'},{id:'b',label:'Frequency',parent:'a',source:context.source,note:'Cycles per second'},
    {id:'c',label:'Pitch',parent:'b'},{id:'d',label:'Amplitude',parent:'a'},{id:'e',label:'Volume',parent:'d'},
  ]};
  assert.equal((await call('create_mind_map',{...tree,nodes:[{id:'bad',label:'bad',parent:'missing'}]})).isError,true);
  assert.equal((await ok('create_mind_map',tree)).shown,true);
  await page.click('.rc-plane [data-id=b]');
  await page.click('[data-fold]');
  assert.equal(await page.locator('.rc-plane g').count(),4);
  await page.click('[data-reset]');
  await page.click('[data-plus]');
  await page.click('[data-fit]');
  await page.click('.rc-plane [data-id=b]');
  if(process.env.READ_SCREENSHOTS) await page.screenshot({path:join(tmpdir(),'read-connect-map.png')});
  await page.click('[data-visit]');
  await page.reload();
  await page.click(launch);
  await page.click('.rc-row button:first-child');
  assert.equal(await page.locator('.rc-plane g').count(),5);
  await page.click('[data-tab="settings"]');
  await page.uncheck(setting('enabled'));
  assert.equal((await call('get_reading_context')).isError,true);
  await close();
  await page.click('#library-journal-btn');
  await page.waitForSelector('.jr-results .journal-read');
  await page.waitForSelector('.jw-session');
  await page.click('.jw-tabs button:nth-child(2)');
  const recall=page.locator('.jw-recall');
  const button=name=>recall.getByRole('button',{name,exact:true});
  await button('Review due cards').waitFor();
  assert.equal(await recall.locator('article').count(),1);
  if(process.env.READ_SCREENSHOTS) await page.screenshot({path:join(tmpdir(),'journal-recall.png')});
  await button('Review due cards').click();
  await button('Missing').click();
  assert.equal(await recall.locator('.rq-answer p').first().innerText(),'Logged');
  assert.equal(await recall.locator('.rq-actions button').count(),1);
  await recall.locator('.rq-actions button').first().click();
  await recall.locator('textarea').fill('A private response');
  await button('Compare answer').click();
  assert.match(await recall.innerText(),/A private response/);
  if(process.env.READ_SCREENSHOTS) await page.screenshot({path:join(tmpdir(),'journal-recall-review.png')});
  await recall.locator('.rq-actions button').filter({hasText:'Good'}).click();
  assert.doesNotMatch(await recall.innerText(),/A record of reading/);
  await button('Flip card').click();
  assert.match(await recall.innerText(),/A record of reading/);
  await recall.locator('.rq-actions button').filter({hasText:'Easy'}).click();
  await button('Back to Recall').click();
  await button('Practice').click();
  await button('Logged').click();
  assert.match(await recall.innerText(),/Correct/);
  await button('Continue practice').click();
  await button('End session').click();
  await button('Practice').waitFor();
  await page.click('.jw-tabs button:has-text("Knowledge")');
  const knowledge=page.locator('.jw-knowledge');
  await knowledge.getByText('Across titles').click();
  await knowledge.locator('summary').click();
  await knowledge.locator('blockquote').filter({hasText:wave.text.slice(0,25)}).waitFor();
  await knowledge.locator('textarea').fill('My observation');
  await knowledge.getByText('Save observation').click();
  await knowledge.locator('.kn-branches button').click();
  await knowledge.getByText('All time',{exact:true}).click();
  assert.equal(await knowledge.locator('article').count(),2);
  assert.match(await knowledge.innerText(),/Earlier ideas/);
  if(process.env.READ_SCREENSHOTS) await page.screenshot({path:join(tmpdir(),'journal-knowledge.png')});
  await knowledge.getByText('Month',{exact:true}).click();
  assert.equal(await knowledge.locator('article').count(),past.date.slice(0,7)===updated.date.slice(0,7)?2:1);
  await page.click('.jw-tabs button:first-child');
  await page.waitForFunction(()=>document.querySelector('.jd-preview')?.textContent.includes('Wave mechanics'));
  await page.click('.jd-expand');
  assert.equal(await page.locator('.jd-body option').count(),2);
  assert.match(await page.locator('.jd-content').textContent(),/Frequency/);
  assert.match(await page.locator('.jd-content .jw-link').first().innerText(),/Waves/);
  if(process.env.READ_SCREENSHOTS) await page.screenshot({path:join(tmpdir(),'journal-digest.png')});
  await page.selectOption('.jd-body select',ctx.contextId);
  assert.match(await page.locator('.jd-content').textContent(),/short reading session/);
  await page.click('.jd-connect');
  await page.waitForSelector('#read-connect[open]');
  await close();
  await page.click('.jd-expand');
  if(process.env.READ_SCREENSHOTS) await page.screenshot({path:join(tmpdir(),'journal-workspace.png')});
  assert.equal(await page.locator('.jw-grid button').count(),42);
  await page.click('.jw-storage summary');
  await page.selectOption('.jw-storage select','90');
  assert.equal(await page.evaluate(()=>localStorage['read.journal.scrollDays']),'90');
  page.once('dialog',d=>d.dismiss());
  await page.selectOption('.jw-storage select','30');
  assert.equal(await page.inputValue('.jw-storage select'),'90');
  await page.click('[data-backup]');
  await page.waitForFunction(()=>sessionStorage['file:memory.json']?.includes('"scrolling"'));
  const backup=await page.evaluate(()=>JSON.parse(sessionStorage['file:memory.json']));
  assert.ok(backup.sessions.some(s=>s.mode==='read'));
  assert.equal(backup.digests.length,2);
  assert.equal(backup.recallDecks.length,1);
  assert.equal(backup.knowledgeMaps.length,2);
  assert.equal(backup.knowledgeMaps[0].notes.b,'My observation');
  assert.doesNotMatch(JSON.stringify(backup.knowledgeMaps),/Final visible/);
  assert.deepEqual(backup.recallDecks[0].progress.map(p=>p.reviews.map(r=>r.rating)),[['Again'],['Good'],['Easy']]);
  assert.doesNotMatch(JSON.stringify(backup.recallDecks),/A private response|photo.jpg/);
  assert.doesNotMatch(JSON.stringify(backup.digests),/word799|Private/);
  assert.match(JSON.stringify(backup.scrolling),/Final visible/);
  await page.click('.jw-storage summary');
  await page.click('.jd-expand');
  await page.selectOption('.jd-body select',ctx.contextId);
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'Delete version'}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.jd-body option').length===1);
  assert.match(await page.locator('.jd-content').textContent(),/Wave mechanics/);
  await page.click('.jd-expand');
  await page.click('.jw-tabs button:last-child');
  await page.selectOption('.jw-memory select','Daily digest');
  await page.fill('.jw-memory input[type=search]','Wave mechanics');
  await page.waitForFunction(()=>document.querySelector('.jw-hits mark')?.textContent==='Wave mechanics');
  await page.selectOption('.jw-memory select','');
  await page.fill('.jw-memory input[type=search]','Final visible');
  await page.waitForFunction(()=>document.querySelector('.jw-hits mark')?.textContent==='Final visible');
  assert.match(await page.locator('.jw-hits').textContent(),/Waves/);
  if(process.env.READ_SCREENSHOTS) await page.screenshot({path:join(tmpdir(),'journal-memory.png')});
  await page.selectOption('.jw-memory select','Reflection');
  await page.fill('.jw-memory input[type=search]','earlier ideas');
  await page.waitForFunction(()=>document.querySelector('.jw-hits mark')?.textContent==='earlier ideas');
  await page.click('.jw-hits article button');
  assert.equal(await page.inputValue('#journal-reflection'),'Connecting earlier ideas');
  await page.click('#journal-today');
  await page.click('.jw-tabs button:last-child');
  await page.fill('.jw-memory input[type=search]','Private');
  await page.waitForFunction(()=>document.querySelector('.jw-hits mark')?.textContent==='Private');
  await page.click('.jw-hits article button');
  await page.waitForSelector('.jr-results .journal-read');
  assert.equal(await page.isChecked('.jr-capture input'),false);
  assert.match(await page.locator('.jr-results').textContent(),/Final visible passage/);
  await page.selectOption('.jr-filters select','logged');
  assert.doesNotMatch(await page.locator('.jr-results').textContent(),/Final visible passage/);
  assert.match(await page.locator('.jr-results').textContent(),/Logged/);
  await page.selectOption('.jr-filters select','scroll');
  await page.fill('.jr-filters input','final visible');
  assert.match(await page.locator('.jr-results').innerText(),/Final visible passage/);
  assert.equal(await page.inputValue('#journal-reflection'),'Private');
  await page.click('#journal-prev');
  await page.waitForSelector('.journal-empty');
  assert.equal(await page.locator('.jr-results .journal-read').count(),0);
  await page.click('#journal-next');
  await page.check('.jr-capture input');
  await page.click('#close-journal-btn');
  await page.evaluate(epub=>{
    sessionStorage.epub=epub;
    localStorage.setItem('read.library',JSON.stringify([{id:'sample',title:'Sample',author:'Writer',format:'epub',
      filePath:'sample.epub',storedRelPath:'books/sample.epub',progress:0,addedAt:1,updatedAt:1}]));
  },await sampleBook());
  await page.reload();
  await page.click('.book-card');
  await page.waitForFunction(()=>window.__read.sectionFile==='copyright.xhtml');
  // Allow two 1.5 s viewport samples while the MCP bridge is disabled.
  await page.waitForTimeout(3400);
  await page.mouse.move(30,14);
  await page.click('#back-to-library-btn');
  await page.click('#library-journal-btn');
  await page.waitForSelector('.jr-results .journal-read');
  assert.match(await page.locator('.jr-results').textContent(),/Copyright mechanical/);
  await page.click('.jw-tabs button:nth-child(2)');
  await button('Practice').waitFor();
  assert.match(await recall.innerText(),/3 reviewed today/);
  assert.equal(await button('Review due cards').count(),0);
  page.once('dialog',d=>d.accept());
  await button('Delete').click();
  await page.waitForFunction(()=>document.querySelector('.jw-recall').textContent.includes('Your first deck'));
  assert.equal(await page.inputValue('#journal-reflection'),'Private');
  await page.click('.jw-tabs button:has-text("Knowledge")');
  await knowledge.locator('select').selectOption('frequency');
  assert.equal(await knowledge.locator('textarea').inputValue(),'My observation');
  page.once('dialog',d=>d.accept());
  await knowledge.getByText('Delete map').click();
  await knowledge.getByText('No maps for this period').waitFor();
  assert.match(await knowledge.locator('.kn-history').innerText(),/Earlier ideas/);
  await knowledge.getByText('All time',{exact:true}).click();
  assert.equal(await knowledge.locator('article').count(),1);
  await page.click('.jw-tabs button:last-child');
  await page.fill('.jw-memory input[type=search]','Final visible');
  await page.waitForSelector('.jw-hits mark');
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'Delete passage',exact:true}).first().click();
  await page.waitForFunction(()=>document.querySelector('.jw-count').textContent==='No matches');
  await page.click('.jw-tabs button:first-child');
  await page.waitForSelector('.jr-results .journal-read');
  assert.match(await page.locator('.jr-results').textContent(),/Copyright mechanical/);
  assert.equal(await page.evaluate(()=>typeof window.receive),'undefined');
  await page.uncheck('.jr-capture input');
  page.once('dialog',d=>d.accept());
  await page.click('.jr-delete');
  await page.waitForFunction(()=>document.querySelector('.jr-results')?.textContent.includes('Logged') &&
    !document.querySelector('.jr-results').textContent.includes('Copyright mechanical'));
  assert.match(await page.locator('.jr-results').textContent(),/Logged/);
  assert.doesNotMatch(await page.locator('.jr-results').textContent(),/Copyright mechanical/);
  assert.equal(await page.inputValue('#journal-reflection'),'Private');
  await page.click('#close-journal-btn');
  await page.click(launch);
  await page.click('[data-tab="settings"]');
  await page.check(setting('enabled'));
  await close();
  assert.equal((await ok('get_reading_passages',{title:'Waves'})).text,'');
  await page.click('.book-card');
  await page.waitForFunction(()=>window.__read.sectionFile==='copyright.xhtml');
  assert.notEqual((await ok('get_reading_context')).chapter,'Introduction');
  await page.locator('#toc-list .toc-item').first().evaluate(a=>a.click());
  await page.waitForFunction(()=>window.__read.sectionFile==='intro.xhtml');
  const visible=await ok('get_reading_context',{scope:'page'});
  assert.equal(visible.chapter,'Introduction');
  assert.match(visible.text,/Opening/);
  assert.doesNotMatch(visible.text,/Copyright|mechanical|substackcdn/);
  let part=await ok('get_reading_context',{scope:'chapter'});
  assert.ok(part.truncated && part.nextCursor);
  const cursor=part.nextCursor;
  assert.equal((await call('get_reading_context',{scope:'page',cursor})).isError,true);
  const next=await ok('get_reading_context',{scope:'chapter',cursor});
  assert.equal(next.text,(await ok('get_current_chapter',{cursor})).text);
  let body=part.text;
  while(part.nextCursor){
    part=await ok('get_reading_context',{cursor:part.nextCursor});
    assert.equal(part.offset,body.length);
    body+=part.text;
  }
  assert.equal(body.length,part.totalCharacters);
  assert.equal((body.match(/observations/g)||[]).length,710);
  assert.match(body,/Continuation\s+Final sentence\.$/);
  assert.doesNotMatch(body,/Copyright|Unrelated|substackcdn/);
  await page.waitForFunction(()=>JSON.parse(localStorage['read.library'])[0].progress>0,{},{timeout:10000});
  const live=await ok('get_reading_context');
  assert.equal(live.progressBasis,'live');
  assert.equal(live.progress,live.savedProgress);
  assert.doesNotMatch(await waitForScroll('Sample','Opening'),/mechanical|substackcdn/);
  await page.mouse.move(24,10);
  await page.click('[title="More reading tools"]');
  await page.click('.desk-menu .rc-launch');
  await page.click('[data-tab="settings"]');
  await page.uncheck(setting('chapters'));
  const excerpt=await ok('get_reading_context',{scope:'chapter'});
  assert.equal(excerpt.text.length,24000);
  assert.equal(excerpt.nextCursor,null);
  assert.equal(excerpt.truncated,true);
  await page.check(setting('chapters'));
  assert.equal((await call('get_current_chapter',{cursor})).isError,true);
  await page.uncheck(setting('scroll'));
  assert.equal((await ok('get_reading_passages',{title:'Sample'})).text,'');
  await page.check(setting('scroll'));
  page.once('dialog',d=>d.accept());
  await page.click('[data-clear-scroll]');
  assert.equal((await ok('get_reading_passages',{title:'Sample'})).text,'');
  assert.match((await ok('get_reading_passages')).text,/Logged/);
  await close();
  await page.click('#back-to-library-btn');
  await page.evaluate(bytes=>{
    sessionStorage.pdf=JSON.stringify(bytes);
    localStorage['read.library']=JSON.stringify([{id:'pdf',title:'Sample PDF',format:'pdf',filePath:'sample.pdf',storedRelPath:'books/sample.pdf',addedAt:1,updatedAt:1,progress:0}]);
  },fixture());
  await page.reload();
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.promptText=text}}));
  await page.click('.book-card');
  await page.waitForSelector('.rp-host .textLayer span');
  assert.match((await ok('get_pdf_context')).text,/Evidence/);
  assert.equal((await call('get_pdf_pages',{startPage:1})).isError,true);
  assert.equal((await call('navigate_pdf',{page:2})).isError,true);
  assert.equal((await call('get_pdf_annotations')).isError,true);
  await page.click('[title="More reading tools"]');
  await page.click('.desk-menu .rc-launch');
  await page.click('[data-tab="settings"]');
  for (const k of ['pdfPages','pdfNavigate','pdfNotes']) await page.check(setting(k));
  await close();
  assert.equal((await ok('get_pdf_pages',{startPage:1,endPage:3})).pages.length,3);
  assert.equal((await ok('search_pdf',{query:'Evidence'})).matches.length,5);
  assert.equal((await call('navigate_pdf',{page:6})).isError,true);
  await ok('navigate_pdf',{page:2});
  assert.equal((await ok('get_pdf_chapter')).pages.length,4);
  await ok('navigate_pdf',{page:1});
  await page.locator('.page[data-page-number="1"] .textLayer span').filter({hasText:'Evidence'}).first().dblclick({position:{x:12,y:9}});
  assert.equal((await ok('get_pdf_selection')).text.trim(),'Evidence');
  await page.click('.rp-pop [aria-label="Highlight"]');
  await page.waitForSelector('.rp-Highlight');
  assert.equal((await ok('get_pdf_annotations')).annotations[0].text,'Evidence');
  await waitForScroll('Sample PDF','Evidence');
  const pdfButton=name=>page.locator('.rp-host').getByRole('button',{name,exact:true}).first().click();
  await pdfButton('Area');
  const rect=await page.locator('.page[data-page-number="1"] canvas').first().boundingBox();
  await page.mouse.move(rect.x+150,rect.y+200);
  await page.mouse.down();await page.mouse.move(rect.x+445,rect.y+340,{steps:8});await page.mouse.up();
  await pdfButton('Study figure');
  await page.waitForSelector('.rs-source img');
  await pdfButton('Copy Claude prompt');
  await page.waitForFunction(()=>window.promptText?.includes('get_pdf_figure'));
  const figureArgs={token:await page.evaluate(()=>window.promptText.match(/token ([\w-]+)/)[1])};
  const figureResponse=await call('get_pdf_figure',figureArgs);
  assert.equal(figureResponse.content[0].type,'image');
  assert.equal(figureResponse.content[0].mimeType,'image/png');
  assert.equal((await call('get_pdf_figure',figureArgs)).isError,true);
  await page.evaluate(()=>window.promptText='');
  await pdfButton('Copy Claude prompt');
  await page.waitForFunction(()=>window.promptText?.includes('get_pdf_figure'));
  const unused=await page.evaluate(()=>window.promptText.split('token ')[1].split(' ')[0]);
  await page.click('#back-to-library-btn');
  assert.equal((await call('get_pdf_figure',{token:unused})).isError,true);
  console.log('Read Connect smoke checks passed');
} finally {
  await client.close();
  bridge?.close();
  await unlink(file).catch(()=>{});
  await browser?.close();
  await server.close();
}
