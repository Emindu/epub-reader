import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'msedge',args:['--autoplay-policy=no-user-gesture-required']});
try{
 const page=await browser.newPage({serviceWorkers:'block'});
 await page.addInitScript(()=>{
  localStorage['read.tts']=JSON.stringify({engine:'voca',vocaVoice:'F2',vocaDefaulted:true,rate:1});
  window.vocaRuns=[]; window.plays=[]; window.calls={}; const nativePost=Worker.prototype.postMessage; Worker.prototype.postMessage=function(data,...args){if(data.type==='synth')window.calls[data.id]=data.voice;return nativePost.call(this,data,...args);};
  const NativeWorker=Worker;
  window.Worker=class extends NativeWorker {
    constructor(...args){ super(...args);this.addEventListener('message',({data})=>{
      if(data.type==='audio'&&data.spoken)window.vocaRuns.push({voice:window.calls[data.id],starts:data.spoken.map(x=>x[0]),duration:data.audio.length/data.sampleRate});
    });}
  };
  const oldPlay=HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play=async function(){
   await oldPlay.call(this);
   const run=window.vocaRuns.findLast(r=>Math.abs(r.duration-this.duration)<0.002);
   const record={run,samples:[]};window.plays.push(record);
   let last='';
   const tick=()=>{
    if(this.paused||this.ended)return;
    const mark=document.querySelector('[data-focus-word]');
    if(mark?.style.opacity==='1'&&mark.style.transform!==last){last=mark.style.transform;record.samples.push(this.currentTime);}
    requestAnimationFrame(tick);
   };
   requestAnimationFrame(tick);
  };
 });
 await page.route('**/api/article?*',r=>r.fulfill({contentType:'text/html',body:'<article><h1>Garden guide</h1>'+('<p>Birds return to the garden every spring; they build nests in the trees. They search for food among the flowers.</p>').repeat(24)+'</article>'}));
 for(const voice of ['F2','M2','sf1','sm3']){
   await page.goto(process.env.VOCA_TEST_URL+'/listen/example.com/garden',{waitUntil:'domcontentloaded'});
   await page.waitForSelector('#article-actions');
   await page.locator('#article-listen').click();
   const selector=page.locator('#tts-voice');
   await selector.locator('option[value=sm3]').waitFor({state:'attached'});
   await selector.selectOption(voice);
   await page.waitForFunction(v=>v==='sf1'||v==='sm3'?localStorage.getItem('read.voca.storyVoice')===v:localStorage.getItem('read.voca.storyVoice')===''&&JSON.parse(localStorage['read.tts']).vocaVoice===v,voice,{timeout:155000});
   await page.evaluate(()=>{window.plays=[];});
   const speaker={F2:0,M2:1,sf1:4,sm3:5}[voice];
   await page.waitForFunction(speaker=>window.plays.some(p=>p.run?.voice===speaker&&p.run.starts.length>=10&&p.samples.length>=10),speaker,{timeout:90000});
   const check=await page.evaluate(speaker=>{
    const p=window.plays.find(p=>p.run?.starts.length>=5&&p.samples.length>=5);
    const distances=p.samples.slice(1).map(t=>Math.min(...p.run.starts.map(s=>Math.abs(s-t))));
    return {samples:distances.length,matching:distances.filter(n=>n<=.075).length,max:Math.max(...distances)};
   },speaker);
   console.log(voice,JSON.stringify(check));
   assert.ok(check.matching>=8,'Highlight changes should follow model word starts');
   await page.locator('#tts-close').evaluate(e=>e.click());
 }
}finally{await browser.close()}
