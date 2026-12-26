import {test} from 'node:test';
import assert from 'node:assert/strict';
import {unzipSync,strFromU8} from 'fflate';
import {parseDocument} from 'htmlparser2';
import {dailyEdition,cleanNewsChoices,readablePart} from './daily.mjs';
import {deviceDownload,manageKindle} from './kindle.mjs';
import {DEFAULT_FEEDS,parseFeed} from './news-feeds.mjs';
import {makePaper} from './paper.mjs';
import {MemoryStore} from './store.mjs';
import {MemoryFiles} from './files.mjs';
import {DEFAULT_FEEDS as APP_FEEDS} from '../src/news.ts';
import {makePaper as appPaper} from '../web/src/paper.ts';

const now=Date.now(),HOUR=3600000;
const dayOf=t=>new Date(t).toISOString().slice(0,10);
const day=dayOf(now);
const words=(n,seed)=>Array.from({length:n},(_,i)=>`${seed}${i%37}`).join(' ');
const TOPICS=['Harbour crane arrives','Rice harvest doubles','Railway strike ends','Tea auction record','Museum reopens doors','Cricket coach resigns','Solar farm approved','Fuel queue returns'];
const feedXml=(feed,n=6)=>`<?xml version="1.0"?><rss xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>${feed.name}</title>`+
  Array.from({length:n},(_,i)=>`<item><title>${TOPICS[i]} ${feed.id}z${i} ${feed.id}a${i} ${feed.id}b${i} ${feed.id}c${i} &amp; on</title><link>https://${feed.id}.test/${i}</link><pubDate>${new Date(now-(i+1)*HOUR).toUTCString()}</pubDate>`+
    `<dc:creator>Writer ${i}</dc:creator><description><![CDATA[<p>${words(20,feed.id)}</p> The post X appeared first on Y.]]></description>`+
    (['prageng','myreading','a'].includes(feed.id)?`<content:encoded><![CDATA[<p onclick="x()">${words(300,'full')}</p><script>bad()</script><img src="https://t.test/a.png"/>]]></content:encoded>`:'')+'</item>').join('')+'</channel></rss>';
const pageHtml=url=>`<html><head><title>T</title><script>bad()</script></head><body><nav><a href="/">Home</a></nav><article><h1>Head</h1>${Array.from({length:6},(_,i)=>`<p>${words(60,'page')}, para ${i} of <a href="/rel">${url}</a>.</p>`).join('')}</article></body></html>`;

function web({down=()=>false}={}){
  const asked=[];
  const comment=(id,extra={})=>({id,by:'user'+id,type:'comment',text:`Comment ${id} says <i>this</i> &amp; that. ${words(20,'c')}<p>Second part <a href="https:&#x2F;&#x2F;x.test&#x2F;">link</a>`,...extra});
  const items={};
  const hits=Array.from({length:14},(_,i)=>{
    const id=1000+i;
    items[id]={id,type:'story',by:'op',kids:Array.from({length:14},(_,k)=>id*100+k),...(i===13?{text:'Ask text here<p>more'}:{})};
    for(let k=0;k<14;k++){
      const cid=id*100+k;
      items[cid]=comment(cid,k===0?{text:'Thanks!'}:k===1?{dead:true}:{kids:[cid*10]});
      items[cid*10]=comment(cid*10,k===3?{deleted:true}:{});
    }
    return {objectID:String(id),title:`Thread ${i} <b>`,points:100+i,num_comments:40,url:i===13?undefined:`https://site${i}.test/a`};
  });
  const get=async url=>{
    asked.push(url);
    if(down(url))return null;
    if(url.startsWith('https://hn.algolia.com/'))return {text:JSON.stringify({hits}),url};
    const item=/firebaseio\.com\/v0\/item\/(\d+)\.json$/.exec(url);
    if(item)return {text:JSON.stringify(items[item[1]]??null),url};
    const feed=DEFAULT_FEEDS.find(f=>f.url===url)||(url==='https://mine.test/feed'&&{id:'mine',name:'Mine'});
    return {text:feed?feedXml(feed):pageHtml(url),url};
  };
  return {get,asked};
}
const setup=()=>({store:new MemoryStore(),files:new MemoryFiles()});
const bytes=async r=>{if(r.body)return r.body;const c=[];for await(const x of r.stream)c.push(x);return Buffer.concat(c);};
const open=async r=>Object.fromEntries(Object.entries(unzipSync(new Uint8Array(await bytes(r)))).map(([k,v])=>[k,strFromU8(v)]));

test('sources and picking rules match the web app',()=>{
  assert.deepEqual(DEFAULT_FEEDS,APP_FEEDS);
  const items=DEFAULT_FEEDS.flatMap(f=>parseFeed(feedXml(f),f,now));
  for(const used of [new Set(),new Set(items.slice(0,40).map(i=>i.id))]){
    const mine=makePaper({items,feeds:DEFAULT_FEEDS,used,now});
    assert.equal(mine.stories.length,7);
    assert.deepEqual(mine,appPaper({items,feeds:DEFAULT_FEEDS,used,now}));
  }
});

test('feeds: RSS with CDATA, Atom links and rubbish',()=>{
  const [first]=parseFeed(feedXml({id:'a',name:'A'}),{id:'a'},now);
  assert.equal(first.title,'Harbour crane arrives az0 aa0 ab0 ac0 & on');
  assert.equal(first.author,'Writer 0');
  assert.ok(first.summary&&!/appeared first|</.test(first.summary));
  assert.ok(first.html.includes('full1'));
  const [atom]=parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><entry><title type="html">A &amp;lt;b&amp;gt;x&amp;lt;/b&amp;gt;</title><link rel="self" href="https://s.test/"/><link href="https://a.test/1"/><updated>2026-12-25T10:00:00Z</updated><summary>S</summary></entry></feed>',{id:'b'},now);
  assert.deepEqual([atom.link,atom.published,atom.summary],['https://a.test/1',Date.parse('2026-12-25T10:00:00Z'),'S']);
  assert.throws(()=>parseFeed('<html><body>no</body></html>',{id:'c'}));
});

test('the paper is one e-book with full stories, a long read and an end',async()=>{
  const {store,files}=setup(),{get,asked}=web();
  const made=await dailyEdition(store,files,'u',{edition:'paper',day},{now,get});
  assert.equal(made.status,200);
  const book=await open(made),parts=Object.keys(book).filter(n=>/part-\d+/.test(n));
  assert.equal(parts.length,1+8+1+1);
  for(const n of Object.keys(book).filter(n=>/xhtml|opf|ncx|xml$/.test(n))){
    assert.doesNotThrow(()=>parseDocument(book[n],{xmlMode:true}));
    assert.ok(!/<script|onclick|<img|undefined|NaN/.test(book[n]),n);
  }
  const front=book['OEBPS/part-0.xhtml'];
  assert.match(front,/The Daily Read/);assert.match(front,/8 stories and one long read, about \d+ minutes/);
  assert.equal((front.match(/href="part-\d+\.xhtml"/g)||[]).length,9);
  assert.match(book['OEBPS/part-10.xhtml'],/The end/);
  const all=parts.map(n=>book[n]).join('');
  assert.ok(all.includes('page1'),'a feed with a summary only is filled in from the page');
  assert.ok(!all.includes('Home'),'site menus are left out');
  assert.match(all,/href="https:\/\/[a-z]+\.test\/rel"/);
  assert.ok(!asked.some(u=>/elakiri|trends\.google/.test(u)));
  // Asking again gives the kept copy without the network.
  const count=asked.length,again=await dailyEdition(store,files,'u',{edition:'paper',day},{now,get});
  assert.equal(asked.length,count);
  assert.deepEqual(await bytes(again),await bytes(made));
  assert.equal(again.size,made.body.length);
  // Tomorrow's paper repeats nothing.
  const before=new Set((await store.kindle('u')).daily.paper[0].ids);
  await dailyEdition(store,files,'u',{edition:'paper',day:dayOf(now+86400000)},{now,get});
  const state=(await store.kindle('u')).daily.paper;
  assert.equal(state.length,2);
  assert.ok(state[0].ids.length&&state[0].ids.every(id=>!before.has(id)));
});

test('a story that cannot be fetched keeps its summary and says so',async()=>{
  const {store,files}=setup(),{get}=web({down:u=>/\.test\/\d$/.test(u)});
  const book=await open(await dailyEdition(store,files,'u',{edition:'paper',day},{now,get}));
  const all=Object.values(book).join('');
  assert.match(all,/Only this summary could be fetched/);
  assert.match(book['OEBPS/part-0.xhtml'],/summary only/);
});

test('threads: five most voted, ranked comments, first reply, and an end',async()=>{
  const {store,files}=setup(),{get,asked}=web();
  const book=await open(await dailyEdition(store,files,'u',{edition:'threads',day},{now,get}));
  assert.equal(Object.keys(book).filter(n=>/part-\d+/.test(n)).length,7);
  const first=book['OEBPS/part-1.xhtml'],second=book['OEBPS/part-2.xhtml'];
  assert.match(first,/Thread 13 &lt;b&gt;/);assert.match(first,/Ask text here/);
  assert.match(second,/How the article opens/);
  assert.equal((second.match(/class="comment"/g)||[]).length,6);
  assert.equal((second.match(/class="reply"/g)||[]).length,5,'a deleted reply is left out');
  assert.ok(!/Thanks!|user101200<|user101201</.test(second),'short and dead comments are skipped');
  assert.ok(second.indexOf('user101202<')<second.indexOf('user101204<'));
  assert.match(second,/<a href="https:\/\/x\.test\/">/);
  assert.match(book['OEBPS/part-6.xhtml'],/no more to scroll/);
  const query=decodeURIComponent(asked[0]);
  assert.ok(query.includes(`created_at_i>${Math.floor((now-86400000)/1000)},num_comments>=10`));
  await dailyEdition(store,files,'u',{edition:'threads',day:dayOf(now+86400000)},{now,get});
  const [b,a]=(await store.kindle('u')).daily.threads;
  assert.ok(b.ids.every(id=>!a.ids.includes(id)));
});

test('failures are explained, not kept, and can be retried',async()=>{
  const {store,files}=setup();
  for(const edition of ['paper','threads']){
    const failed=await dailyEdition(store,files,'u',{edition,day},{now,get:async()=>null});
    assert.equal(failed.status,503);assert.match(failed.error,/Try again/);
    assert.equal((await dailyEdition(store,files,'u',{edition,day},{now,get:web().get})).status,200);
  }
  for(const body of [{edition:'x',day},{edition:'constructor',day},{edition:'paper'},{edition:'paper',day:'../x'}])
    assert.equal((await dailyEdition(store,files,'u',body)).status,400);
  assert.equal((await dailyEdition(store,files,'u',{edition:'paper',day:'2020-01-01'})).status,404);
});

test('two weeks are kept',async()=>{
  const {store,files}=setup(),{get}=web();
  const old=Array.from({length:14},(_,i)=>({day:dayOf(now-(i+1)*86400000),ids:['x'+i]}));
  await store.kindle('u',s=>({...s,daily:{paper:old}}));
  const last='daily:paper:'+old[13].day;
  await files.write('u',last,Buffer.from('x'),'t');
  await dailyEdition(store,files,'u',{edition:'paper',day},{now,get});
  assert.equal((await store.kindle('u')).daily.paper.length,14);
  assert.equal(await files.exists('u',last),false);
});

test('the paper uses the sources chosen in Read, and choices outlive the pairing',async()=>{
  const {store,files}=setup(),{get,asked}=web();
  const custom=[{id:'mine',name:'Mine',url:'https://mine.test/feed',topic:'x'}];
  const off=DEFAULT_FEEDS.map(f=>f.id).filter(id=>id!=='island');
  assert.deepEqual(await manageKindle(store,files,'u',{action:'news',off,custom}),{saved:true});
  await manageKindle(store,files,'u',{action:'pair',fullAccess:true});
  await manageKindle(store,files,'u',{action:'revoke'});
  assert.equal((await dailyEdition(store,files,'u',{edition:'paper',day},{now,get})).status,200);
  assert.deepEqual(asked.slice(0,2).sort(),['https://island.lk/feed/','https://mine.test/feed']);
  for(const bad of [{},{off:'x',custom:[]},{off:[],custom:[{id:'a',name:'A',url:'http://169.254.169.254/'}]},{off:[],custom:[{id:'a',name:'A',url:'file:///etc/passwd'}]}])
    assert.ok((await manageKindle(store,files,'u',{action:'news',...bad})).error);
  assert.equal(cleanNewsChoices({off:[],custom:[{id:'a',name:'A',url:'http://localhost/'}]}),null);
});

test('only a full pairing can fetch an edition',async()=>{
  const {store,files}=setup();
  await files.write('u','daily:paper:'+day,Buffer.from('epub'),'t');
  await store.kindle('u',s=>({...s,daily:{paper:[{day,ids:[]}]}}));
  assert.equal((await deviceDownload(store,files,'u',{edition:'paper',day},'core')).status,403);
  const ok=await deviceDownload(store,files,'u',{edition:'paper',day},'full');
  assert.deepEqual([ok.status,ok.contentType,ok.size],[200,'application/epub+zip',4]);
  assert.equal((await deviceDownload(store,files,'other',{edition:'nope',day},'full')).status,400);
});

test('leftovers go, long stories are shortened, paid previews are labelled',async()=>{
  const para=(n,s)=>`<p>${words(n,s)}</p>`;
  const page=body=>`<html><body><article>${body}</article></body></html>`;
  const tidy=readablePart(page(`<h2>My Title</h2>${para(80,'a')}${para(80,'b')}<p>Views: 30</p><p>The post My Title appeared first on Site.</p><p><a href="/f">PDF</a></p><p>The PDF explains it.</p>`),'https://a.test/',{title:'My Title'});
  assert.ok(!/My Title|Views|appeared first|>PDF</.test(tidy.html),tidy.html);
  assert.match(tidy.html,/The PDF explains it/);
  assert.equal(tidy.shortened,false);
  const long=page(Array.from({length:40},(_,i)=>para(100,'w'+i+'q')).join(''));
  const cut=readablePart(long,'https://a.test/',{maxWords:1800});
  assert.ok(cut.shortened&&cut.text.includes('w17q')&&!cut.text.includes('w18q'));
  assert.equal(readablePart(long,'https://a.test/').shortened,false);
  assert.equal(readablePart(long,'https://a.test/',{maxWords:3950}).shortened,false,'nothing worth cutting');

  const {store,files}=setup(),site=web();
  const get=async url=>/\.test\/\d$/.test(url)?{url,text:url.endsWith('/0')?long:page(`<p>${words(70,'free')}</p><p>Subscribe to keep reading. Enter your email.</p>`)}:site.get(url);
  const all=Object.values(await open(await dailyEdition(store,files,'u',{edition:'paper',day},{now,get}))).join('');
  assert.match(all,/Shortened here\. The rest is at <a href/);
  assert.ok(!all.includes('Enter your email'));
});

test('a thread about a post on X shows the post',async()=>{
  const {store,files}=setup(),site=web();
  const get=async url=>{
    if(url==='https://api.fxtwitter.com/status/77')return {url,text:JSON.stringify({tweet:{text:'The post itself <3'}})};
    const got=await site.get(url);
    return url.startsWith('https://hn.')?{...got,text:got.text.replace('https://site12.test/a','https://x.com/someone/status/77')}:got;
  };
  const book=await open(await dailyEdition(store,files,'u',{edition:'threads',day},{now,get}));
  assert.match(book['OEBPS/part-2.xhtml'],/<h2>The post<\/h2><p>The post itself &lt;3<\/p>/);
});

test('a page with nothing to read gives nothing',()=>{
  assert.equal(readablePart('<html><body></body></html>','https://a.test/'),null);
});
