import {test} from 'node:test';
import assert from 'node:assert/strict';
import {unzipSync,strFromU8} from 'fflate';
import {parseDocument} from 'htmlparser2';
import {dailyEdition,techForWeb,cleanNewsChoices,readablePart,pageDate,isTechnical} from './daily.mjs';
import {deviceDownload,manageKindle} from './kindle.mjs';
import {DEFAULT_FEEDS,parseFeed} from './news-feeds.mjs';
import {TECH_FEEDS} from './tech-feeds.mjs';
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
    assert.deepEqual(makePaper({items,feeds:DEFAULT_FEEDS,used,now,count:5}),appPaper({items,feeds:DEFAULT_FEEDS,used,now,count:5}));
    for(const [keep,keepLead] of [[[mine.stories[1],mine.stories[4]],false],[[mine.lead,mine.stories[2]],true]])
      assert.deepEqual(makePaper({items,feeds:DEFAULT_FEEDS,used,now,keep,keepLead}),appPaper({items,feeds:DEFAULT_FEEDS,used,now,keep,keepLead}));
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

test('three papers a day: shorter, no story twice, the long read in the evening',async()=>{
  const {store,files}=setup(),{get,asked}=web(),seen=new Set(),sizes={};
  for(const part of ['morning','afternoon','evening']){
    const made=await dailyEdition(store,files,'u',{edition:'paper',day,part},{now,get});
    assert.equal(made.status,200);
    const book=await open(made),parts=Object.keys(book).filter(n=>/part-\d+/.test(n));
    sizes[part]=parts.length-2;
    assert.match(book['OEBPS/part-0.xhtml'],new RegExp('· '+part,'i'));
    assert.match(book['OEBPS/content.opf'],new RegExp('The Daily Read, '+part,'i'));
    assert.match(book['OEBPS/part-'+(parts.length-1)+'.xhtml'],new RegExp('this '+part+'’s paper'));
    assert.equal(/one long read/.test(book['OEBPS/part-0.xhtml']),part==='evening');
    const [{ids}]=(await store.kindle('u')).daily.paper;
    for(const id of ids){assert.ok(!seen.has(id),id);seen.add(id);}
  }
  assert.deepEqual(sizes,{morning:6,afternoon:5,evening:6});
  const state=(await store.kindle('u')).daily.paper;
  assert.deepEqual(state.map(e=>e.part),['evening','afternoon','morning']);
  const count=asked.length;
  assert.ok((await dailyEdition(store,files,'u',{edition:'paper',day,part:'morning'},{now,get})).stream);
  assert.equal(asked.length,count,'an earlier paper of the day is kept');
  for(const bad of [{edition:'paper',day,part:'night'},{edition:'paper',day,part:'toString'},{edition:'threads',day,part:'morning'}])
    assert.equal((await dailyEdition(store,files,'u',bad,{now,get})).status,400);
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
  assert.equal(Object.keys(book).filter(n=>/part-\d+/.test(n)).length,12);
  const first=book['OEBPS/part-1.xhtml'],article=book['OEBPS/part-3.xhtml'],second=book['OEBPS/part-4.xhtml'];
  assert.match(first,/Thread 13 &lt;b&gt;/);assert.match(first,/Ask text here/);
  assert.ok(article.includes('para 0 of')&&article.includes('para 5 of')&&!article.includes('…'),'the whole article is there');
  assert.match(article,/href="part-4\.xhtml">Go to the best comments/);
  assert.match(book['OEBPS/part-0.xhtml'],/href="part-9\.xhtml"/);
  assert.equal((second.match(/class="comment"/g)||[]).length,6);
  assert.equal((second.match(/class="reply"/g)||[]).length,5,'a deleted reply is left out');
  assert.ok(!/Thanks!|user101200<|user101201</.test(second),'short and dead comments are skipped');
  assert.ok(second.indexOf('user101202<')<second.indexOf('user101204<'));
  assert.match(second,/<a href="https:\/\/x\.test\/">/);
  assert.match(book['OEBPS/part-11.xhtml'],/no more to scroll/);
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

test('threads kept from before the full text are made again, with the same threads',async()=>{
  const {store,files}=setup(),{get}=web({down:u=>u==='https://site12.test/a'});
  await files.write('u','daily:threads:'+day,Buffer.from('old'),'t');
  await store.kindle('u',s=>({...s,daily:{threads:[{day,ids:['1013','1012']}]}}));
  const book=await open(await dailyEdition(store,files,'u',{edition:'threads',day},{now,get}));
  assert.match(book['OEBPS/part-1.xhtml'],/Thread 13/);
  assert.match(book['OEBPS/part-3.xhtml'],/The article could not be fetched\. It is at <a href="https:\/\/site12\.test\/a"/);
  const kept=(await store.kindle('u')).daily.threads;
  assert.equal(kept.length,1);
  assert.equal((await files.read('u','daily:threads:'+day)).size>100,true);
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
    if(url==='https://api.fxtwitter.com/status/77')return {url,text:JSON.stringify({tweet:{text:'The post itself <3\n\nIts second line',article:{content:{blocks:[{text:'Long part'},null]}},quote:{text:'Quoted',author:{name:'Q'}}}})};
    const got=await site.get(url);
    return url.startsWith('https://hn.')?{...got,text:got.text.replace('https://site12.test/a','https://x.com/someone/status/77')}:got;
  };
  const book=await open(await dailyEdition(store,files,'u',{edition:'threads',day},{now,get}));
  assert.match(book['OEBPS/part-3.xhtml'],/<p>The post itself &lt;3<\/p><p>Its second line<\/p><p>Long part<\/p><blockquote>.*Quoted/);
});

test('tech paper: whole pieces with pictures, spread over areas, shared with no other edition',async()=>{
  const {store,files}=setup(),asked=[];
  const png=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.alloc(900)]);
  const piece=(n,extra='')=>`<html><body><article><h1>Head</h1>${Array.from({length:n/100},(_,i)=>`<p>${words(100,'deep')} para${i}.</p>`).join('')}<figure><img src="/d.png" alt="Diagram"/></figure><img src="https://t.test/gone.png" alt="Lost"/><figure><pre>let x = 1 &lt; 2;</pre></figure>${extra}</article></body></html>`;
  const get=async url=>{
    asked.push(url);
    const feed=TECH_FEEDS.find(f=>f.url===url);
    if(feed)return {url,text:feedXml(feed,3).replace(/Harbour crane arrives (?=willison)/,'Weekly links ').replace(/<link>[^<]*\/2</,'<link>https://site12.test/a<')};
    if(/ronacher/.test(url))return {url,text:piece(300)};
    if(/evans/.test(url))return {url,text:piece(9000)};
    if(/prageng/.test(url))return {url,text:piece(1000,'<p>This post is for paid subscribers</p>')};
    return {url,text:piece(1200)};
  };
  const getImage=async url=>url.endsWith('/d.png')?{bytes:png,type:{ext:'png',mime:'image/png'}}:null;
  await store.kindle('u',s=>({...s,daily:{threads:[{day,v:2,ids:['1'],links:['http://www.site12.test/a/?x=1']}],paper:[{day,ids:['https://aheadai.test/0']}]}}));
  const made=await dailyEdition(store,files,'u',{edition:'tech',day},{now,get,getImage});
  assert.equal(made.status,200,made.error);
  const raw=unzipSync(new Uint8Array(made.body)),book=Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,strFromU8(v)]));
  assert.equal(Object.keys(book).filter(n=>/part-\d+/.test(n)).length,6);
  assert.equal(Object.keys(raw).filter(n=>/images\/p\d-1\.png$/.test(n)).length,4);
  assert.match(book['OEBPS/content.opf'],/href="images\/p1-1\.png" media-type="image\/png"/);
  const one=book['OEBPS/part-1.xhtml'];
  assert.ok(one.includes('para0.')&&one.includes('para11.')&&!one.includes('Shortened'),'nothing is cut');
  assert.match(one,/<img src="images\/p1-1\.png" alt="Diagram"\/>/);
  assert.match(one,/\[Picture: Lost\]/);assert.match(one,/<pre>let x = 1 &lt; 2;<\/pre>/);
  assert.match(book['OEBPS/part-0.xhtml'],/4 long pieces, about \d+ minutes/);
  assert.match(book['OEBPS/part-5.xhtml'],/today’s tech paper/);
  for(const n of Object.keys(book).filter(n=>/xhtml|opf|ncx/.test(n)))assert.ok(!/undefined|NaN|"@|<script/.test(book[n]),n);
  const [{ids}]=(await store.kindle('u')).daily.tech;
  assert.equal(new Set(ids.map(i=>new URL(i).hostname)).size,4,'one piece from each source');
  const area=id=>TECH_FEEDS.find(f=>id.includes('//'+f.id+'.')).category;
  for(const a of new Set(ids.map(area)))assert.ok(ids.filter(i=>area(i)===a).length<=2);
  assert.ok(!ids.some(i=>/site12|aheadai\.test\/0|willison\.test\/0|ronacher|evans|prageng/.test(i)),ids.join());
  // The next day has other pieces, and the news paper leaves out what the tech paper had.
  await dailyEdition(store,files,'u',{edition:'tech',day:dayOf(now+86400000)},{now,get,getImage});
  const [next]=(await store.kindle('u')).daily.tech;
  assert.ok(next.ids.every(i=>!ids.includes(i)));
  const {get:news}=web(),all=DEFAULT_FEEDS.filter(f=>f.category==='Tech & AI').flatMap(f=>[0,1,2,3,4].map(i=>`https://${f.id}.test/${i}`));
  await store.kindle('u',s=>({...s,daily:{tech:[{day,ids:all}]}}));
  await dailyEdition(store,files,'u',{edition:'paper',day,part:'morning'},{now,get:news});
  const [paper]=(await store.kindle('u')).daily.paper;
  assert.ok(paper.ids.length===6&&!paper.ids.some(i=>all.includes(i)));
  assert.equal((await dailyEdition(new MemoryStore(),files,'v',{edition:'tech',day},{now,get:async()=>null,getImage})).status,503);
});

test('tech paper: votes lift an older piece, and the web app gets the same paper',async()=>{
  const {store,files}=setup();
  const text=`<html><body><article>${Array.from({length:12},(_,i)=>`<p>${words(100,'deep')} para${i}.</p>`).join('')}<img src="/d.png" alt="Diagram"/></article></body></html>`;
  let made=0;
  const get=async url=>{
    if(url.startsWith('https://hn.algolia.com/'))
      return {url,text:JSON.stringify({hits:[{title:'x',url:'http://www.ronacher.test/2/?ref=x',points:400,created_at_i:Math.floor(now/1000)-3*86400},{points:9}]})};
    const feed=TECH_FEEDS.find(f=>f.url===url);
    if(feed){made++;return {url,text:feedXml(feed,3)};}
    return {url,text};
  };
  const getImage=async()=>null,deps={now,get,getImage};
  const paper=await manageTech();
  assert.equal(paper.pieces.length,4);
  const voted=paper.pieces.find(p=>p.section==='Software engineering');
  assert.deepEqual([voted.link,voted.votes],['https://ronacher.test/2',400]);
  assert.match(voted.html,/<img src="https:\/\/ronacher\.test\/d\.png" alt="Diagram"\/>/);
  assert.ok(voted.html.includes('para11.')&&voted.minutes>0&&voted.summary);
  assert.deepEqual(paper.days,[day]);
  const count=made,[again,book]=await Promise.all([manageTech(),dailyEdition(store,files,'u',{edition:'tech',day},deps)]);
  assert.deepEqual(again,paper);assert.equal(made,count,'made once for both');
  assert.match((await open(book))['OEBPS/part-0.xhtml'],/400 votes on Hacker News/);
  assert.ok((await techForWeb(store,files,'u',{day:'2020-01-01'},deps)).error);
  function manageTech(){return techForWeb(store,files,'u',{day},deps);}
});

// The tech paper with made-up sources: `feeds` maps a source to [title, published, page date, page text].
const DAY=86400000,at=Date.parse('2026-12-27T02:50:00Z'),today='2026-12-27';
const CODE='The compiler parses source code into bytes and a cache keeps the kernel memory fast while threads query the database over a protocol with low latency on the cpu. ';
const techPage=(date,text=CODE)=>`<html><head>${date?`<meta property="article:published_time" content="${new Date(date).toISOString()}"/>`:''}</head><body><article>${Array.from({length:12},(_,i)=>`<p>${text.repeat(4)} para${i}.</p>`).join('')}</article></body></html>`;
function techWeb(feeds,hits=[],pages={}){
  const asked=[];
  const get=async url=>{
    asked.push(url);
    if(url.startsWith('https://hn.algolia.com/'))return hits?{url,text:JSON.stringify({hits})}:null;
    const feed=TECH_FEEDS.find(f=>f.url===url);
    if(feed)return {url,text:`<rss><channel><title>x</title><item><title>Old one</title><link>https://old.test/${feed.id}</link><pubDate>${new Date(at-9*DAY).toUTCString()}</pubDate></item>${(feeds[feed.id]||[]).map(([title,published],n)=>`<item><title>${title}</title><link>https://${feed.id}.test/${n}</link><pubDate>${new Date(published).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`};
    if(pages[url])return {url,text:pages[url]};
    const [,id,n]=/\/\/(\w+)\.test\/(\d)/.exec(url)||[],[,published,date=published]=feeds[id]?.[n]||[];
    return {url,text:techPage(date)};
  };
  return {asked,deps:{now:at,get,getImage:async()=>null}};
}
const hit=(title,url,points,hoursAgo=5,num_comments=3)=>({title,url,points,num_comments,created_at_i:Math.floor((at-hoursAgo*HOUR)/1000)});
const tech=async(deps,{store,files}=setup())=>({store,files,...await techForWeb(store,files,'u',{day:today},deps)});
const titles=r=>(r.pieces||[]).map(p=>p.title).sort();

test('tech paper: only the last 24 hours, where a date without a time lasts to the end of that day',async()=>{
  const {deps}=techWeb({
    willison:[['Too old',at-24*HOUR-60000]],lilianweng:[['Just in time',at-24*HOUR+60000]],
    bair:[['Yesterday, no time',Date.parse('2026-12-26T00:00:00Z')]],quanta:[['Day before, no time',Date.parse('2026-12-25T00:00:00Z')]],
    github:[['Today, no time',Date.parse('2026-12-27T00:00:00Z')]],evans:[['From tomorrow',at+HOUR]],
    fly:[['Presentation: a talk',at-HOUR]],cloudflare:[['Sent again',at-HOUR,at-4*DAY]],
  });
  const got=await tech(deps);
  assert.deepEqual(titles(got),['Just in time','Today, no time','Yesterday, no time']);
  assert.equal(got.quiet,true);
  assert.equal(got.pieces.find(p=>p.title.startsWith('Yesterday')).published,Date.parse('2026-12-26T00:00:00Z'));
});

test('tech paper: a quiet day says so, and a day with nothing keeps nothing',async()=>{
  const one=techWeb({fly:[['Only one',at-HOUR*4]]}),kept=setup();
  assert.equal((await tech(one.deps,kept)).quiet,true);
  const book=await open(await dailyEdition(kept.store,kept.files,'u',{edition:'tech',day:today},one.deps)),front=book['OEBPS/part-0.xhtml'];
  assert.match(front,/A quiet day: only 1 good long piece came out in the last 24 hours\./);
  assert.match(front,/1 long piece, about/);assert.match(front,/Fly\.io, 26 December, \d+ minutes/);
  assert.match(book['OEBPS/part-1.xhtml'],/Fly\.io · 26 December · \d+ minutes/);
  const four=techWeb(Object.fromEntries(['fly','bair','github','willison'].map(id=>[id,[['Piece '+id,at-HOUR]]])));
  const full=await tech(four.deps);
  assert.equal(full.pieces.length,4);assert.ok(!('quiet' in full));
  assert.ok(!/quiet day/.test((await open(await dailyEdition(full.store,full.files,'u',{edition:'tech',day:today},four.deps)))['OEBPS/part-0.xhtml']));
  const none=await tech(techWeb({}).deps);
  assert.equal(none.error,'No good long tech pieces came out in the last 24 hours. Try again later today.');
  assert.equal((await none.store.kindle('u')).daily?.tech,undefined);
  assert.equal(await none.files.exists('u','daily:tech:'+today),false);
  assert.equal((await tech(techWeb({fly:[['Only one',at-HOUR]]}).deps,none)).pieces.length,1,'and can be made later');
});

test('tech paper: a popular article needs its own fresh date and a technical subject',async()=>{
  const politics='The minister said the government would ask voters about the new law and its cost to families in the spring. ';
  const top=[1,2,3,4,5].map(n=>hit('Top '+n,'https://top'+n+'.test/a',900-n,5,50));
  const hits=[...top,hit('Written long ago','https://aged.test/a',300),hit('No date','https://undated.test/a',290),hit('A new law','https://law.test/a',280),
    hit('Compiler news','https://good.test/a',120),hit('Second compiler','https://second.test/a',110),hit('Kernel (2019)','https://year.test/a',100),
    hit('Few votes','https://few.test/a',30),hit('Posted before','https://before.test/a',200,30),hit('A video','https://www.youtube.com/watch?v=1',250),
    hit('From a source','https://fly.test/0',150)];
  const pages={'https://aged.test/a':techPage(at-5*DAY),'https://undated.test/a':techPage(0),'https://law.test/a':techPage(at-HOUR,politics.repeat(2)),
    'https://good.test/a':techPage(at-3*HOUR),'https://second.test/a':techPage(at-2*HOUR),'https://year.test/a':techPage(at-HOUR),'https://few.test/a':techPage(at-HOUR),'https://before.test/a':techPage(at-HOUR)};
  for(const h of top)pages[h.url]=techPage(at-HOUR);
  const feeds={fly:[['Source piece',at-HOUR]],bair:[['Second source piece',at-HOUR]]};
  const {deps,asked}=techWeb(feeds,hits,pages),got=await tech(deps);
  assert.deepEqual(titles(got),['Compiler news','Second source piece','Source piece'],'one from Hacker News');
  const popular=got.pieces.find(p=>p.title==='Compiler news');
  assert.deepEqual([popular.section,popular.source,popular.votes,popular.published],['Popular on Hacker News','good.test',120,at-3*HOUR]);
  assert.equal(got.pieces.find(p=>p.title==='Source piece').votes,150);
  assert.equal(got.pieces.at(-1),popular,'it comes last');
  assert.ok(!asked.some(u=>/top\d|few|before|year|youtube/.test(u)));
  assert.equal(asked.filter(u=>u.includes('algolia')).length,1);
  // With one source piece, more come from Hacker News, but only up to three.
  assert.deepEqual(titles(await tech(techWeb({fly:feeds.fly},hits,pages).deps)),['Compiler news','Second compiler','Source piece']);
  assert.deepEqual(titles(await tech(techWeb(feeds,null).deps)),['Second source piece','Source piece'],'made without Hacker News');
});

test('tech paper: extra sources wait behind the others',async()=>{
  const got=await tech(techWeb({apnic:[['Extra',at-HOUR]],fly:[['Main',at-20*HOUR]],bair:[['R',at-HOUR]],github:[['S',at-HOUR]],willison:[['A',at-HOUR]]}).deps);
  assert.deepEqual(titles(got),['A','Main','R','S']);
});

test('tech paper: today’s copy from an older version is made again for both, earlier ones stay',async()=>{
  const {store,files}=setup(),{deps}=techWeb({fly:[['New piece',at-HOUR]]}),old=[{title:'Old piece'}];
  for(const d of [today,'2026-12-20']){
    await files.write('u','daily:tech:'+d,Buffer.from('old'),'t');
    await files.write('u','daily:tech:'+d+':web',Buffer.from(JSON.stringify(old)),'application/json');
  }
  await store.kindle('u',s=>({...s,daily:{tech:[{day:today,ids:['https://fly.test/0']},{day:'2026-12-20',ids:['https://y.test/1']}]}}));
  const got=await techForWeb(store,files,'u',{day:today},deps);
  assert.deepEqual(titles(got),['New piece']);
  assert.deepEqual(got.days,[today,'2026-12-20']);
  assert.equal((await store.kindle('u')).daily.tech[0].v,2);
  const before=await techForWeb(store,files,'u',{day:'2026-12-20'},deps);
  assert.deepEqual(before.pieces,old);assert.ok(!before.quiet);
  assert.equal((await bytes(await dailyEdition(store,files,'u',{edition:'tech',day:'2026-12-20'},deps))).toString(),'old');
});

// Refreshing the tech paper.
const MINUTE=60000,links=(r,...names)=>r.pieces.filter(p=>names.includes(p.title)).map(p=>p.link);
const refresh=(kept,deps,read=[],more={})=>techForWeb(kept.store,kept.files,'u',{day:today,refresh:true,read,...more},deps);
const later=(feeds,after=HOUR,...rest)=>{const w=techWeb(feeds,...rest);return {...w,deps:{...w.deps,now:at+after}};};
const FOUR={fly:[['Fly',at-HOUR]],bair:[['Bair',at-HOUR]],github:[['Github',at-HOUR]],willison:[['Willison',at-HOUR]]};
const NEWER={cloudflare:[['New system',at+30*MINUTE]],lilianweng:[['New AI',at+30*MINUTE]],quanta:[['New research',at+30*MINUTE]],ronacher:[['New code',at+30*MINUTE]]};
const stored=async kept=>({entry:(await kept.store.kindle('u')).daily.tech[0],files:[...kept.files.files.keys()].sort(),daily:JSON.stringify((await kept.store.kindle('u')).daily)});
const epub=async(kept,deps)=>{const book=await open(await dailyEdition(kept.store,kept.files,'u',{edition:'tech',day:today},deps));return Object.fromEntries(Object.entries(book).filter(([k])=>k.endsWith('xhtml')));};

test('refresh: pieces that were read stay as they are, others give way, and the Kindle gets the same paper',async()=>{
  const kept=setup(),first=await tech(techWeb(FOUR).deps,kept),before=await epub(kept,techWeb({}).deps);
  assert.equal(first.madeAt,at);
  const {deps}=later({...FOUR,...NEWER}),got=await refresh(kept,deps,links(first,'Bair'));
  assert.equal(got.error,undefined);assert.equal(got.pieces.length,4);assert.equal(got.madeAt,at+HOUR);assert.equal(got.message,undefined);
  assert.deepEqual(got.pieces.find(p=>p.title==='Bair'),first.pieces.find(p=>p.title==='Bair'));
  assert.ok(titles(got).filter(t=>t.startsWith('New')).length>=1);
  const book=await epub(kept,techWeb({}).deps),front=book['OEBPS/part-0.xhtml'];
  for(const p of got.pieces)assert.ok(front.includes(p.title),p.title);
  assert.equal(Object.keys(book).length,Object.keys(before).length);
  const chapter=b=>Object.values(b).find(x=>x.includes('<title>Bair</title>')&&x.includes('para11'));
  assert.equal(chapter(book),chapter(before),'a kept piece is the same in the e-book');
  const now=await stored(kept);
  assert.equal(now.files.length,2,'the replaced files are gone');
  assert.deepEqual(now.entry.ids,got.pieces.map(p=>p.link));
  // Asked again as usual, by this browser and by one with the older copy.
  assert.deepEqual((await tech(techWeb({}).deps,kept)).pieces,got.pieces);
  const check=have=>techForWeb(kept.store,kept.files,'u',{day:today,have},techWeb({}).deps);
  assert.deepEqual(await check(got.madeAt),{day:today,madeAt:got.madeAt,same:true});
  assert.deepEqual((await check(first.madeAt)).pieces,got.pieces);
});

test('refresh: only a piece that was read may be older than 24 hours',async()=>{
  const old={fly:[['Read and old',at-23*HOUR]],bair:[['Unread and old',at-23*HOUR]],github:[['Still fresh',at-HOUR]]};
  const kept=setup(),first=await tech(techWeb(old).deps,kept);
  assert.equal(first.pieces.length,3);
  const got=await refresh(kept,later({...old,cloudflare:[['New',at+HOUR]],quanta:[['Too old to be new',at-23*HOUR]]},2*HOUR).deps,links(first,'Read and old'));
  assert.deepEqual(titles(got),['New','Read and old','Still fresh']);
  // A link that is not in the paper brings nothing in.
  const other=setup();await tech(techWeb(old).deps,other);
  assert.ok(!titles(await refresh(other,later({...old,cloudflare:[['New',at+HOUR]]},2*HOUR).deps,['https://quanta.test/0'])).includes('Too old to be new'));
});

test('refresh: nothing newer, or a source that has gone quiet, keeps the paper whole',async()=>{
  const old={...FOUR,bair:[['Bair',at-23*HOUR]]},kept=setup(),first=await tech(techWeb(old).deps,kept),before=await stored(kept);
  const got=await refresh(kept,later({},2*HOUR).deps,links(first,'Fly'));
  assert.equal(got.message,'Nothing newer yet.');
  assert.deepEqual([got.pieces,got.madeAt],[first.pieces,at]);
  assert.deepEqual((await stored(kept)).files,before.files);
  // One new piece, while no source lists the old ones any more: they still count, and are not fetched again.
  const quiet=setup();await tech(techWeb(FOUR).deps,quiet);
  const {deps,asked}=later({cloudflare:[['New',at+HOUR]]},2*HOUR),more=await refresh(quiet,deps);
  assert.equal(more.pieces.length,4);assert.ok(titles(more).includes('New'));
  assert.ok(!asked.some(u=>/(fly|bair|github|willison)\.test/.test(u)));
});

test('refresh: at most once in 15 minutes for each account, and two at once count as one',async()=>{
  const kept=setup();await tech(techWeb(FOUR).deps,kept);
  const one=later({...FOUR,...NEWER}),two=later({...FOUR,...NEWER});
  const [a,b]=await Promise.all([refresh(kept,one.deps),refresh(kept,two.deps)]);
  assert.equal(a.message,undefined);assert.equal(b.message,'Refreshed a few minutes ago. You can refresh again in 15 minutes.');
  assert.deepEqual(b.pieces,a.pieces);assert.equal(two.asked.length,0);
  assert.match((await refresh(kept,later({},HOUR+14*MINUTE+30000).deps)).message,/again in 1 minute\.$/);
  const after=later({},HOUR+15*MINUTE);
  assert.equal((await refresh(kept,after.deps)).message,'Nothing newer yet.');assert.ok(after.asked.length);
  assert.match((await refresh(kept,later({},HOUR+20*MINUTE).deps)).message,/^Refreshed a few/,'a refresh that found nothing counts');
  const other={store:kept.store,files:kept.files};
  await techForWeb(other.store,other.files,'v',{day:today},techWeb(FOUR).deps);
  assert.equal((await techForWeb(other.store,other.files,'v',{day:today,refresh:true,read:[]},later({}).deps)).message,'Nothing newer yet.');
});

test('refresh: a failure of any kind leaves the old paper as it was and can be tried again',async()=>{
  const kept=setup(),first=await tech(techWeb(FOUR).deps,kept),before=await stored(kept);
  const good=later({...FOUR,...NEWER}).deps,write=kept.files.write.bind(kept.files),quietly=console.error;
  const same=async()=>{const s=await stored(kept);assert.equal(s.daily,before.daily);const got=await tech(techWeb({}).deps,kept);assert.deepEqual([got.pieces,got.madeAt],[first.pieces,at]);assert.ok((await epub(kept,good))['OEBPS/part-0.xhtml']);};
  assert.match((await refresh(kept,{...good,get:async()=>null})).error,/Too few tech sources answered/);await same();
  console.error=()=>{};
  try{
    for(const fails of [/^application\/epub/,/json$/]){
      kept.files.write=async(uid,key,bytes,type)=>{if(fails.test(type))throw Error('disk');return write(uid,key,bytes,type);};
      assert.match((await refresh(kept,good)).error,/went wrong/);await same();
    }
  }finally{kept.files.write=write;console.error=quietly;}
  assert.ok((await refresh(kept,good)).pieces.some(p=>p.title.startsWith('New')),'no waiting after a failure');
});

test('refresh: all read, no paper yet, an earlier day, and bad input',async()=>{
  const kept=setup(),first=await tech(techWeb(FOUR).deps,kept),all=first.pieces.map(p=>p.link),{deps,asked}=later(NEWER);
  const done=await refresh(kept,deps,all);
  assert.match(done.message,/^You have read all/);assert.deepEqual(done.pieces,first.pieces);assert.equal(asked.length,0);
  for(const bad of [{read:undefined},{read:'x'},{read:[1]},{read:Array(21).fill('https://a.test/')},{read:['x'.repeat(2001)]},{refresh:'yes'},{refresh:false},{day:'soon'},{day:'2020-01-01'}])
    assert.ok((await refresh(kept,deps,[],bad)).error,JSON.stringify(bad).slice(0,60));
  assert.equal(asked.length,0);
  assert.equal((await refresh(setup(),deps)).pieces.length,4,'made if there is none');
  await techForWeb(kept.store,kept.files,'u',{day:'2026-12-28'},later(NEWER,20*HOUR).deps);
  assert.match((await refresh(kept,later(NEWER,21*HOUR).deps)).error,/Only the newest/);
});

test('refresh: the three news papers are not touched, and refreshed files go with their day',async()=>{
  const kept=setup(),{get}=web();
  for(const part of ['morning','afternoon','evening'])assert.equal((await dailyEdition(kept.store,kept.files,'u',{edition:'paper',day:today,part},{now:at,get})).status,200);
  const files=new Map(kept.files.files),list=JSON.stringify((await kept.store.kindle('u')).daily.paper);
  await tech(techWeb(FOUR).deps,kept);assert.equal((await refresh(kept,later({...FOUR,...NEWER}).deps)).madeAt,at+HOUR);
  assert.equal(JSON.stringify((await kept.store.kindle('u')).daily.paper),list);
  for(const [name,f] of files)assert.ok(kept.files.files.get(name).body.equals(f.body));
  assert.equal(kept.files.files.size,3+2);
  await kept.store.kindle('u',s=>({...s,daily:{...s.daily,tech:[...s.daily.tech,...Array.from({length:13},(_,i)=>({day:'2027-01-'+(i+10),v:2,ids:[]}))]}}));
  const next=await techForWeb(kept.store,kept.files,'u',{day:'2026-12-28'},later({evans:[['Next day',at+19*HOUR]]},20*HOUR).deps);
  assert.deepEqual(titles(next),['Next day']);assert.ok(!next.days.includes(today));
  assert.equal(kept.files.files.size,3+2,'the day that went took its files along');
});

test('a page’s own date and subject are read',()=>{
  const time=Date.parse('2026-12-26T10:00:00Z');
  for(const html of ['<meta content="2026-12-26T10:00:00Z" property="article:published_time">','<script type="application/ld+json">{"datePublished": "2026-12-26T10:00:00Z"}</script>','<p>By A <time class="x" datetime="2026-12-26T10:00:00Z">today</time>'])
    assert.equal(pageDate(html),time,html);
  assert.equal(pageDate('<time datetime="soon">x</time><p>2026-12-26</p>'),0);
  assert.equal(isTechnical({text:CODE.repeat(10),raw:''}),true);
  assert.equal(isTechnical({text:'The model and the server were in the news. '.repeat(50),raw:'<pre>x</pre><pre>y</pre>'}),false);
});

test('separators, empty paragraphs and "View post on X" with an arrow go; code and tables stay',()=>{
  const p=`<p>${words(80,'a')}</p>`;
  const {html}=readablePart(`<html><body><article>${p}<p>View post on X ↗</p><p>~ ~ ~</p><div>* * *</div><p>—–—</p><p> &nbsp;</p><p><br/></p><pre><span>--</span> x</pre><table><tr><td><p>--</p></td><td>1</td></tr></table><p>- one</p>${p}</article></body></html>`,'https://a.test/',{});
  assert.ok(!/View post|~|\*|—|<p>(?:\s|<br\/>)*<\/p>/.test(html),html);
  assert.match(html,/<pre><span>--<\/span> x<\/pre>/);assert.match(html,/<td><p>--<\/p><\/td>/);assert.match(html,/- one/);
});

test('pictures in a "media" wrapper or loaded late are kept, cards and menus are not',()=>{
  const p=Array.from({length:4},()=>`<p>${words(80,'a')}</p>`).join('');
  const card=n=>`<div class="media"><a href="/${n}"><img src="/card${n}.png"/><h3>Other ${n}</h3></a></div>`;
  const html=`<html><body><nav><div class="media"><img src="/menu.png"/></div></nav><article>${p}<div class="media"><div class="media-item"><picture><img src="/a.png" alt="A"/></picture></div></div>${p}<div class="media"><img src="data:image/gif;base64,AAAA" data-src="/late.png" alt="B"/></div>${p}<div class="media"><img srcset="/s.png 400w, /l.png 800w" alt="C"/></div>${p}<div class="media author"><div><img src="/face.png"/></div><div>By Someone</div></div><div class="related media">${card(1)}${card(2)}${card(3)}</div></article></body></html>`;
  const got=readablePart(html,'https://a.test/',{pictures:true}).raw;
  for(const name of ['a','late','l'])assert.ok(got.includes(`src="https://a.test/${name}.png"`)||got.includes(`src="/${name}.png"`),name+got.replace(/<p>.*?<\/p>/g,''));
  assert.ok(!/menu|face|card/.test(got));
  assert.ok(!/<img/.test(readablePart(html,'https://a.test/',{}).html),'other papers still have no pictures');
});

test('tech paper: pictures left out of a feed come from the page, areas repeat only when needed, short summaries are replaced',async()=>{
  const png={bytes:Buffer.alloc(900),type:{ext:'png',mime:'image/png'}},getImage=async()=>png;
  const paras=(n,s)=>Array.from({length:n},(_,i)=>`<p>${words(100,s)} para${i}.</p>`).join('');
  const run=async down=>{
    const {store,files}=setup();
    const get=async url=>{
      const feed=TECH_FEEDS.find(f=>f.url===url);
      if(!feed){
        const id=new URL(url).hostname.split('.')[0];
        if(down.includes(TECH_FEEDS.find(f=>f.id===id).category))return null;
        return {url,text:`<html><body><article>${paras(id==='aheadai'?9:12,'page')}<p><img src="/d.png" alt="Diagram"/></p></article></body></html>`};
      }
      const only=['aheadai','cloudflare','bair','github'].includes(feed.id)||down.length;
      const item=(title,n)=>`<item><title>${title}</title><link>https://${feed.id}.test/${n}</link><pubDate>${new Date(now-n*HOUR).toUTCString()}</pubDate><description>General Science</description><content:encoded><![CDATA[${down.length?'':paras(12,'feed')}]]></content:encoded></item>`;
      return {url,text:`<rss xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>x</title>${item('Fragments: December 21',1)}${item('Databases in 2026',2)}${item('Join our compiler team',3)}${only?item('Deep piece '+feed.id,4):''}</channel></rss>`};
    };
    const made=await dailyEdition(store,files,'u',{edition:'tech',day},{now,get,getImage});
    assert.equal(made.status,200,made.error);
    const [{ids}]=(await store.kindle('u')).daily.tech;
    return {book:await open(made),ids,areas:ids.map(id=>TECH_FEEDS.find(f=>id.includes('//'+f.id+'.')).category)};
  };
  const {book,ids,areas}=await run([]);
  assert.ok(ids.every(i=>i.endsWith('/4')),'adverts and round-ups are skipped: '+ids);
  assert.equal(new Set(areas).size,4);
  const part=id=>book[`OEBPS/part-${ids.findIndex(i=>i.includes(id))+1}.xhtml`];
  assert.match(part('cloudflare'),/page1.*<img src="images/);
  assert.ok(part('aheadai').includes('feed1')&&!part('aheadai').includes('page1'),'a page that lost text is not used');
  assert.ok(!/General Science/.test(book['OEBPS/part-0.xhtml']));assert.match(book['OEBPS/part-0.xhtml'],/page0 page1/);
  const few=(await run(['Research','Software engineering'])).areas;
  assert.deepEqual(few.sort(),['AI','AI','Systems','Systems']);
});

test('a link around only a picture goes, its picture and other links stay; summaries keep words apart',()=>{
  const p=`<p>${words(80,'a')} <a href="/b">more</a></p>`.repeat(4);
  const {raw}=readablePart(`<html><body><article>${p}<figure><a href="/big.png"><div><img src="/a.png" alt="A"/></div></a></figure>${p}</article></body></html>`,'https://a.test/',{pictures:true});
  assert.match(raw,/<img[^>]+a\.png/);assert.match(raw,/href="[^"]*\/b"/);assert.ok(!raw.includes('big.png'),raw);
  const [item]=parseFeed('<rss><channel><item><title>T</title><link>https://a.test/1</link><description><![CDATA[<p>Hello folks,</p><p>We <b>pre</b>viously</p>]]></description></item></channel></rss>',DEFAULT_FEEDS[0],now);
  assert.equal(item.summary,'Hello folks, We previously');
});

test('a page with nothing to read gives nothing',()=>{
  assert.equal(readablePart('<html><body></body></html>','https://a.test/'),null);
});
