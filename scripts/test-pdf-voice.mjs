// Real Tiny Voca model, PDF.js, and HTMLAudioElement playback. Only the
// desktop library and Tauri file bridge are replaced with a local fixture.
import {chromium} from 'playwright-core';
import {preview} from 'vite';
import assert from 'node:assert/strict';
import {fixture} from './pdf-fixture.mjs';

const web=process.argv.includes('--web');
const server=await preview({root:web?'web':'.',preview:{host:'127.0.0.1',port:0,strictPort:false}});
const origin='http://127.0.0.1:'+server.httpServer.address().port;
let browser;
try {
  browser=await chromium.launch({channel:process.env.READ_BROWSER||'msedge'});
  const page=await browser.newPage({viewport:{width:1140,height:820}});
  page.setDefaultTimeout(60000);
  page.on('console',m=>{if(m.type()==='error'||m.text().startsWith('Voice:'))console.log(m.text().slice(0,400));});
  const errors=[];
  page.on('pageerror',e=>{console.error(e.message);errors.push(e.message);});
  await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  await page.addInitScript(({bytes,web})=>{
    if(web)localStorage['read.web.pdfJournal']='on';
    localStorage['read.library']=JSON.stringify([{id:'prob',title:'Probability',author:'Test',filePath:'prob.pdf',storedRelPath:'books/prob.pdf',progress:0,addedAt:1,updatedAt:1,format:'pdf'}]);
    localStorage['read.tts']=JSON.stringify({engine:'voca',vocaVoice:'F2',vocaDefaulted:true,rate:0.8});
    if(!web)window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async cmd=>{
      if(cmd==='take_opened_files')return [];
      if(cmd==='plugin:event|listen')return 1;
      if(cmd==='plugin:fs|read_file')return bytes;
      throw Error('Unavailable in test');
    }};
    // Match played PCM to the actual worker responses, including prefetches.
    const rendered=[];
    window.played=[];
    const post=Worker.prototype.postMessage;
    const observed=new WeakSet();
    Worker.prototype.postMessage=function(message,...rest){
      if(message?.type==='synth'&&!observed.has(this)){
        observed.add(this);
        const inputs=new Map();
        this.addEventListener('message',({data})=>{
          if(data.type==='audio'){
            const samples=Int16Array.from(data.audio,s=>Math.max(-1,Math.min(1,s))*(s<0?32768:32767));
            rendered.push({text:inputs.get(data.id),samples});
          }
        });
        this.inputs=inputs;
      }
      if(message?.type==='synth')this.inputs.set(message.id,message.text);
      return post.call(this,message,...rest);
    };
    const play=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(...args){
      if(this.src.startsWith('blob:')){
        const wav=fetch(this.src).then(r=>r.arrayBuffer());
        this.addEventListener('playing',async()=>{
          const pcm=new Int16Array(await wav,44);
          const match=rendered.find(r=>r.samples.length===pcm.length&&pcm.every((n,i)=>r.samples[i]===n));
          const text=match?.text;
          console.log('Voice: '+text+' / '+this.duration.toFixed(2)+'s');
          window.played.push({audio:this,text,audible:pcm.some(n=>Math.abs(n)>500)});
        },{once:true});
      }
      return play.apply(this,args);
    };
  },{bytes:fixture(),web});
  await page.goto(origin);
  if(web)await page.evaluate(bytes=>new Promise((resolve,reject)=>{
    const db=indexedDB.open('read-web',1);
    db.onupgradeneeded=()=>db.result.createObjectStore('blobs');
    db.onsuccess=()=>{
      const tx=db.result.transaction('blobs','readwrite');
      tx.objectStore('blobs').put(new Uint8Array(bytes),'books/prob.pdf');
      tx.oncomplete=()=>{db.result.close();resolve();};
      tx.onabort=()=>reject(tx.error);
    };
  }),fixture());
  await page.click('.book-card');
  if(web){
    await page.waitForSelector('.rp-host',{timeout:9000});
    const word=page.locator('.page[data-page-number="1"] .textLayer span').filter({hasText:'Evidence'}).first();
    await word.dblclick({position:{x:12,y:8}});
    await page.getByRole('button',{name:'Highlight',exact:true}).click();
    await page.waitForSelector('.rp-Highlight');
    await page.waitForTimeout(3300);
    await page.click('#back-to-library-btn');
    assert.match(await page.evaluate(()=>localStorage['read.journal.text']),/Evidence/);
    await page.click('.book-card');
    await page.waitForSelector('.rp-Highlight');
    await page.getByRole('button',{name:'Research',exact:true}).click();
    await page.locator('.rx-sheet canvas').nth(1).waitFor();
    await page.getByRole('button',{name:'Recognize page'}).click();
    await page.locator('.rs-paper article').getByText(/probability/i).first().waitFor();
    await page.getByRole('button',{name:'Research',exact:true}).click();
    await page.getByRole('button',{name:'Clear OCR'}).click();
    await page.getByRole('button',{name:'Original page',exact:true}).click();
  }
  const firstPage=page.locator('.page[data-page-number="1"] .textLayer span');
  const target=firstPage.filter({hasText:'Evidence'}).first();
  await target.waitFor();
  const expectAudio=async(index,pattern)=>{
    await page.waitForFunction(i=>window.played[i]?.audio.currentTime>0.08,index);
    const result=await page.evaluate(i=>{
      const {text,audible,audio}=window.played[i];
      return {text,audible,live:!audio.paused&&!audio.ended,
        quiet:window.played.slice(0,i).every(p=>p.audio.paused||p.audio.ended)};
    },index);
    assert.match(result.text,pattern);
    assert.ok(result.audible&&result.live&&result.quiet,JSON.stringify(result));
  };
  await page.click('#tts-btn');
  await expectAudio(0,/chapter\s+1/i);
  await target.click({position:{x:12,y:8}});
  await expectAudio(1,/^Evidence changes our predictions/);
  await page.waitForFunction(()=>{
    const line=[...document.querySelectorAll('.page[data-page-number="1"] .textLayer span')].find(el=>el.textContent.includes('Evidence'));
    const mark=document.querySelector('.page .rp-narration i')?.getBoundingClientRect();
    return mark&&Math.abs(mark.top-line.getBoundingClientRect().top)<10;
  });
  await expectAudio(2,/^A short introduction/);
  await firstPage.filter({hasText:'Patterns'}).first().click({position:{x:14,y:16}});
  await expectAudio(3,/^Patterns and probability/);
  await expectAudio(4,/^Evidence changes our predictions/);
  await page.click('#tts-toggle');
  await page.getByRole('button',{name:'Reflow',exact:true}).click();
  const line=page.locator('.rs-paper p').filter({hasText:'Bayesian'}).first();
  await line.scrollIntoViewIfNeeded();
  const point=await line.evaluate(el=>{
    const node=el.firstChild;
    const pos=node.data.indexOf('Bayesian');
    const range=document.createRange();
    range.setStart(node,pos);range.setEnd(node,pos+8);
    const r=range.getBoundingClientRect();
    return [r.left+r.width/2,r.top+r.height/2];
  });
  const before=await page.evaluate(()=>localStorage['read.pdf.listen.prob']);
  await page.mouse.click(...point);
  await page.waitForFunction(old=>localStorage['read.pdf.listen.prob']!==old,before);
  await page.waitForSelector('.rs-paper .rp-narration i');
  assert.ok(await page.evaluate(()=>window.played.length===5 && window.played.at(-1).audio.paused));
  await page.click('#tts-toggle');
  await expectAudio(5,/^Bayesian reasoning/);
  await expectAudio(6,/chapter\s+2/i);
  assert.equal(await page.locator('.rp-bar input').first().inputValue(),'2');
  await page.click('#tts-close');
  if(web){
    await page.getByRole('button',{name:'Original page',exact:true}).click();
    await page.click('#back-to-library-btn');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage['read.library'])[0].lastCfi),'pdf-page-2');
    await page.click('.book-card');
    await page.waitForFunction(()=>document.querySelector('.rp-bar input')?.value==='2');
    await page.getByRole('button',{name:'PDF settings',exact:true}).click();
    await page.getByRole('button',{name:'Open in original viewer',exact:true}).click();
    await page.waitForSelector('.pdf-native-iframe');
    assert.match(await page.getAttribute('.pdf-native-iframe','src'),/#page=2/);
  }
  assert.deepEqual(errors,[]);
  console.log('Tiny Voca PDF playback, forward and backward jumps, highlight, paused Reflow seek and page turn passed.');
} finally {await browser?.close();await server.close();}
