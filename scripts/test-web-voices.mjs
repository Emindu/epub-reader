// The built Tiny Voca worker speaks English and Sinhala from the packed files,
// and still does with the network gone once the voices are on the device. The
// app itself also starts offline, with the PDF and EPUB libraries at hand.
//   npm run build (in web/), then: node scripts/test-web-voices.mjs [folder for WAV files]
import assert from 'node:assert/strict';
import {readdirSync,writeFileSync} from 'node:fs';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {staticServer} from '../web/server/static.mjs';

const dist=fileURLToPath(new URL('../web/dist',import.meta.url));
const asset=start=>'/assets/'+readdirSync(dist+'/assets').find(f=>f.startsWith(start)&&/\.js(\.br)?$/.test(f)).replace(/\.br$/,'');
const workerUrl=asset('voca.worker-'),libraries=['pdfjs-','epub-','text-'].map(asset);
const serve=staticServer(dist);
const server=http.createServer((req,res)=>{serve(req,res).catch(()=>{res.statusCode=500;res.end();});});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({channel:process.env.READ_BROWSER||'msedge',args:['--autoplay-policy=no-user-gesture-required']});
try{
  const context=await browser.newContext(),page=await context.newPage();
  page.setDefaultTimeout(60000);
  await page.goto(origin);
  await page.evaluate(()=>navigator.serviceWorker.ready);
  await page.reload();
  const speak=(lang,text,voice)=>page.evaluate(async({workerUrl,lang,text,voice})=>{
    const w=new Worker(workerUrl,{type:'module'});
    const m=await new Promise((ok,no)=>{w.onmessage=e=>e.data.type==='audio'?ok(e.data):e.data.type==='error'&&no(Error(e.data.message));w.onerror=e=>no(Error(e.message));
      w.postMessage({type:'init',id:1,base:location.origin+'/voca/',lang});w.postMessage({type:'synth',id:2,text,voice,speed:1,lang});});
    w.terminate();
    const pcm=Int16Array.from(m.audio,s=>Math.max(-1,Math.min(1,s))*32767),h=new DataView(new ArrayBuffer(44));
    const tag=(o,s)=>[...s].forEach((c,i)=>h.setUint8(o+i,c.charCodeAt(0)));
    tag(0,'RIFF');h.setUint32(4,36+pcm.byteLength,true);tag(8,'WAVEfmt ');h.setUint32(16,16,true);h.setUint16(20,1,true);h.setUint16(22,1,true);
    h.setUint32(24,m.sampleRate,true);h.setUint32(28,m.sampleRate*2,true);h.setUint16(32,2,true);h.setUint16(34,16,true);tag(36,'data');h.setUint32(40,pcm.byteLength,true);
    const wav=new Blob([h,pcm],{type:'audio/wav'}),audio=new Audio(URL.createObjectURL(wav));
    await audio.play();await new Promise(r=>{audio.onended=r;});
    const bytes=new Uint8Array(await wav.arrayBuffer());let b='';for(const x of bytes)b+=String.fromCharCode(x);
    return {seconds:audio.currentTime,loud:pcm.filter(n=>Math.abs(n)>500).length/pcm.length,words:m.spoken.length,wav:btoa(b)};
  },{workerUrl,lang,text,voice});
  const lines=[['en','Reading time is quiet time.',0],['si','මම පොතක් කියවනවා. අද කාලගුණය හොඳයි.',1],['si','මම පොතක් කියවනවා. අද කාලගුණය හොඳයි.',0]];
  const check=async where=>{for(const [lang,text,voice] of lines){
    const r=await speak(lang,text,voice);
    assert.ok(r.seconds>1&&r.seconds<12&&r.loud>0.1&&r.words>3,`${where} ${lang}: `+JSON.stringify({...r,wav:0}));
    console.log(`${where}: ${lang} voice ${voice} played ${r.seconds.toFixed(1)}s`);
    if(process.argv[2])writeFileSync(`${process.argv[2]}/${where}-${lang}-${voice}.wav`,Buffer.from(r.wav,'base64'));
  }};
  await check('online');
  await page.waitForTimeout(1500);
  server.close();server.closeAllConnections();          // nothing can be downloaded any more
  await assert.rejects(fetch(origin));
  await page.reload();
  await page.locator('#library, .library, main').first().waitFor();
  for(const url of libraries)assert.ok(await page.evaluate(async u=>(await fetch(u)).ok,url),url+' is not available offline');
  await check('offline');
  console.log('English and Sinhala voices passed, online and offline');
}finally{await browser.close();server.close();}
