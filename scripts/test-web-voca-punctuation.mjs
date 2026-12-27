import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const base=process.env.VOCA_TEST_URL||'http://localhost:8080';
const browser=await chromium.launch({channel:'msedge',args:['--autoplay-policy=no-user-gesture-required']});
try {
 const page=await browser.newPage({serviceWorkers:'block'});
 await page.addInitScript(()=>{
  localStorage['read.tts']=JSON.stringify({engine:'voca',vocaVoice:'F2',vocaDefaulted:true,rate:1});
  localStorage['read.voca.narration']='Original';
  window.vocaRuns=[];window.calls={};window.played=[];
  const post=Worker.prototype.postMessage;
  Worker.prototype.postMessage=function(data,...args){if(data.type==='synth')window.calls[data.id]=data.text;return post.call(this,data,...args)};
  const NativeWorker=Worker;
  window.Worker=class extends NativeWorker {constructor(...args){super(...args);this.addEventListener('message',({data})=>{
   if(data.type==='audio')window.vocaRuns.push({text:window.calls[data.id],duration:data.audio.length/data.sampleRate});
   if(data.type==='error')window.vocaError=data.message;
  })}};
  const play=HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play=async function(){const result=await play.call(this);window.played.push(this.duration);return result};
 });
 const sentence='Listen, “is this clear?” asked Maya; then she paused—briefly…';
 const article=`<article><h1>Garden guide</h1>${Array.from({length:8},()=>`<p>${sentence}</p>`).join('')}</article>`;
 await page.route('**/api/article?*',route=>route.fulfill({contentType:'text/html',body:article}));
 await page.goto(base+'/share#url=https%3A%2F%2Fexample.com%2Fgarden',{waitUntil:'domcontentloaded'});
 await page.waitForSelector('#article-actions');
 await page.locator('#article-listen').click();
 await page.waitForFunction(s=>window.vocaRuns.some(run=>run.text===s),sentence,{timeout:120000});
 await page.waitForFunction(()=>window.played.length>=4,{timeout:60000});
 const result=await page.evaluate(s=>{
  const run=window.vocaRuns.find(item=>item.text===s);
  const played=window.played.find(duration=>duration-run.duration>0.2&&duration-run.duration<1);
  return {modelDuration:run.duration,playedDuration:played,addedPause:played?played-run.duration:null,error:window.vocaError};
 },sentence);
 assert.equal(result.error,undefined,'Tiny Voca worker should not report an error');
 assert.ok(result.playedDuration,'played audio should contain the punctuation-aware pauses');
 assert.ok(result.addedPause>0.1,'question, clause and ellipsis pauses should lengthen the actual audio');
 console.log(`Actual Tiny Voca audio added ${result.addedPause.toFixed(2)} seconds of punctuation-aware pauses`);
} finally { await browser.close(); }
