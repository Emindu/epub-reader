import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {unzipSync,strFromU8} from 'fflate';
import {exchange,deviceDownload,manageKindle} from './kindle.mjs';
import {articleEpub} from './article-epub.mjs';
import {MemoryStore} from './store.mjs';
import {mergeJournals} from '../src/journal.ts';

const idFor=(kind,book,key='')=>createHash('sha256').update(kind+'|'+book+'|'+key).digest('hex');
const PNG=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.alloc(40)]);
const key='sha256:book';
async function fixture(){
  const store=new MemoryStore();
  const book={id:idFor('book','*',key),kind:'book',book:'*',key,updatedAt:1,data:{title:'Story',author:'A',format:'md',sourceUrl:'https://example.com/s'}};
  await store.push('u',[book]);
  return {store,book,call:(body,scope='full')=>exchange(store,null,'u',{id:book.id,...body},scope)};
}

test('finished marks are explicit, reversible, revision checked and kept by ordinary pushes',async()=>{
  const {store,call}=await fixture();
  const finishedAt=async()=>(await store.item('u',idFor('progress',key))).data.finishedAt;
  const t=Date.now();
  assert.equal((await call({action:'push',progress:1,finished:true,baseUpdatedAt:0,updatedAt:t})).status,200);
  assert.equal(await finishedAt(),t);
  assert.equal((await call({action:'pull'})).finishedAt,t);
  assert.equal((await call({action:'push',progress:0.5,baseUpdatedAt:t,updatedAt:t+1})).status,200);
  assert.equal(await finishedAt(),t);
  assert.equal((await call({action:'push',progress:0.5,finished:false,baseUpdatedAt:t,updatedAt:t+2})).status,409);
  assert.equal((await call({action:'push',progress:0.5,finished:false,baseUpdatedAt:t+1,updatedAt:t+2})).status,200);
  assert.equal(await finishedAt(),null);
  assert.equal((await call({action:'push',progress:0.5,finished:'yes'})).status,400);
  assert.equal((await call({action:'push',progress:0.5,finished:true},'core')).status,403);
});

test('reading time is a running total per device and day that adds to other devices in the journal',async()=>{
  const {store,call}=await fixture();
  const day=new Date().toISOString().slice(0,10),noon=Date.parse(day+'T12:00:00Z');
  const body={action:'reading',device:'a'.repeat(16),day,seconds:120,firstAt:noon,lastAt:noon+120000,startProgress:0.1,endProgress:0.2};
  assert.equal((await call(body)).accepted,1);
  assert.equal((await call(body)).accepted,0,'a repeated send does not count twice');
  assert.equal((await call({...body,seconds:300,endProgress:0.4})).accepted,1);
  assert.equal((await call({...body,seconds:50,device:'b'.repeat(16)})).accepted,1);
  const rows=await store.recentKind('u','journal',0);
  assert.equal(rows.length,2);
  const web={[day]:{reflection:'',books:{local:{id:'local',title:'Story',author:'A',format:'md',seconds:60,firstAt:noon-9,lastAt:noon-5,startProgress:0,endProgress:0.1,sections:['One']}}}};
  const merged=mergeJournals(web,rows.map(r=>[r.key.slice(0,10),r.data]),()=>key,()=>'local');
  assert.deepEqual(Object.keys(merged[day].books),['local']);
  assert.equal(merged[day].books.local.seconds,410);
  const since=Date.parse(day+'T00:00:00Z');
  const files={exists:async()=>true};
  const board=await exchange(store,files,'u',{action:'dashboard',day,since,until:since+86400000},'full');
  assert.equal(board.today.seconds,350);
  for(const bad of [{day:'2020-01-01'},{day:'x'},{device:'../x'},{seconds:0},{seconds:90000},{lastAt:noon-1},{firstAt:1},{endProgress:2}])
    assert.equal((await call({...body,...bad})).status,400,JSON.stringify(bad));
  assert.equal((await call(body,'core')).status,403);
});

test('article pictures are packed on request, with alt text for failures and the same structure',async()=>{
  const book={id:'b',updatedAt:1,data:{title:'T'}};
  const text='# Hi\n\nOne ![A "cat"](https://e.test/a.png) two\n\n![gone](https://e.test/x.png)\n\n[![again](https://e.test/a.png)](https://e.test/)\n\n![in](data:image/png;base64,'+PNG.toString('base64')+')';
  const asked=[];
  const fetchImage=async src=>{asked.push(src);return src.endsWith('a.png')?{bytes:PNG,type:{ext:'png',mime:'image/png'}}:null;};
  const open=async options=>unzipSync(new Uint8Array(await articleEpub(book,Readable.from([Buffer.from(text)]),options)));
  const plain=await open({fetchImage});
  assert.deepEqual(asked,[]);
  assert.ok(!Object.keys(plain).some(n=>n.startsWith('images/')));
  const full=await open({images:true,fetchImage}),html=strFromU8(full['article.xhtml']);
  assert.equal(asked.length,2,'a repeated picture is fetched once');
  assert.match(html,/<img src="images\/img-\d\.png" alt="A &quot;cat&quot;"\/>/);
  assert.match(html,/<p>gone<\/p>/);
  assert.doesNotMatch(html,/<img src="(?:https?|data):/);
  const names=Object.keys(full).filter(n=>n.startsWith('images/'));
  assert.equal(names.length,2);
  assert.deepEqual(Buffer.from(full[names[0]]),PNG);
  for(const name of names)assert.ok(strFromU8(full['book.opf']).includes('href="'+name+'" media-type="image/png"'));
  const shape=z=>strFromU8(z['article.xhtml']).match(/<\/?(?:p|h1|a)\b/g).join();
  assert.equal(shape(full),shape(plain));
  const started=Date.now();
  const slow=await open({images:true,imageMs:50,fetchImage:()=>new Promise(()=>{})});
  assert.ok(Date.now()-started<2000);
  assert.match(strFromU8(slow['article.xhtml']),/<p>gone<\/p>/);
});

test('the download route passes the picture choice through',async()=>{
  const {store,book}=await fixture();
  const markdown='![in](data:image/png;base64,'+PNG.toString('base64')+')';
  const files={read:async()=>({stream:Readable.from([Buffer.from(markdown)])})};
  for(const images of [true,false]){
    const result=await deviceDownload(store,files,'u',{id:book.id,images},'full');
    assert.equal(result.status,200);
    assert.equal(Object.keys(unzipSync(new Uint8Array(result.body))).includes('images/img-1.png'),images);
  }
});

test('KOReader receives a formatted lesson EPUB with answers and static live-figure fallback',async()=>{
  const html='<!doctype html><html><head><title>Linear maps</title></head><body><h1>Linear maps</h1><p>Lesson text</p>'+
    '<details><summary>Try this</summary><p>Answer text</p></details><ul class="choices"><li data-correct>Right</li><li>Wrong</li></ul>'+
    '<figure class="live"><p>The still diagram</p><script>interactive()</script></figure></body></html>';
  const key='sha256:'+createHash('sha256').update(html).digest('hex');
  const book={id:idFor('book','*',key),kind:'book',book:'*',key,updatedAt:2,
    data:{title:'Linear maps',author:'Geometry Letter',format:'html',addedAt:1}};
  const store=new MemoryStore();
  await store.push('u',[book]);
  const files={
    read:async(uid,requested)=>requested===key?{stream:Readable.from([Buffer.from(html)]),size:Buffer.byteLength(html)}:null,
    exists:async(uid,requested)=>requested===key,
  };
  const downloaded=await deviceDownload(store,files,'u',{id:book.id},'full');
  assert.equal(downloaded.status,200);
  assert.equal(downloaded.contentType,'application/epub+zip');
  assert.match(downloaded.filename,/\.epub$/);
  const parts=unzipSync(new Uint8Array(downloaded.body));
  const xhtml=strFromU8(parts['OEBPS/text.xhtml']);
  assert.match(xhtml,/class="answers"/);
  assert.match(xhtml,/Answer text/);
  assert.match(xhtml,/A is right\./);
  assert.match(xhtml,/The still diagram/);
  assert.match(xhtml,/Open the lesson in Read on the web/);
  assert.doesNotMatch(xhtml,/<script/);
  assert.match(strFromU8(parts['OEBPS/style.css']),/\.answers/);
  const day=new Date().toISOString().slice(0,10),since=Date.parse(day+'T00:00:00Z');
  const dashboard=await exchange(store,files,'u',{action:'dashboard',day,since,until:since+86400000},'full');
  assert.equal(dashboard.books.find(row=>row.id===book.id)?.extension,'epub');
});

test('an app saving back the Kindle position keeps its revision and exact location',async()=>{
  const {store,call}=await fixture();
  const id=idFor('progress',key),t=Date.now();
  await call({action:'push',progress:0.4,location:'/4',baseUpdatedAt:0,updatedAt:t});
  const {lastCfi,progress,finishedAt}=(await store.item('u',id)).data;
  const push=data=>store.push('u',[{id,kind:'progress',book:key,key:'',updatedAt:t+50,data}]);
  const seq=(await store.pull('u',0,10)).cursor;
  assert.deepEqual((await push({lastCfi,progress,finishedAt})).results,[{id,status:'ok'}]);
  assert.equal((await store.pull('u',0,10)).cursor,seq);
  const pulled=await call({action:'pull'});
  assert.equal(pulled.updatedAt,t);
  assert.equal(pulled.location,'/4');
  assert.equal((await call({action:'push',progress:0.5,baseUpdatedAt:t,updatedAt:t+1})).status,200);
  await push({lastCfi:'scroll-0.7000',progress:0.7,finishedAt:null});
  assert.equal((await call({action:'pull'})).progress,0.7,'a real move is stored');
});

test('a Kindle clock running behind does not cause a conflict',async()=>{
  const {store,call}=await fixture();
  const ahead=Date.now()+60000;
  await store.push('u',[{id:idFor('progress',key),kind:'progress',book:key,key:'',updatedAt:ahead,data:{lastCfi:null,progress:0.2,finishedAt:null}}]);
  const sent=await call({action:'push',progress:0.3,baseUpdatedAt:ahead,updatedAt:Date.now()-60000});
  assert.equal(sent.status,200);
  assert.equal(sent.updatedAt,ahead+1);
  assert.equal((await call({action:'push',progress:0.4,baseUpdatedAt:sent.updatedAt,updatedAt:Date.now()-50000})).status,200);
});

test('the Kindle page shows the last report, its book, inbox and reading time',async()=>{
  const {store,book,call}=await fixture();
  const day=new Date().toISOString().slice(0,10),noon=Date.parse(day+'T12:00:00Z');
  const overview=()=>manageKindle(store,null,'u',{action:'status',day});
  assert.deepEqual(await overview(),{paired:false,scope:'core',expiresAt:null,status:null,book:null,inbox:{count:0,titles:[]},reading:null});
  const device='a'.repeat(16),status={device,battery:72,charging:true,charged:false,freeBytes:2e9,totalBytes:6e9,model:'KindleBasic3',
    version:'v2026.10',book:book.id,page:4,pages:20,downloads:3,blocked:0,extra:'x'};
  await call({action:'status',status});
  assert.equal((await overview()).status,null,'an unpaired account keeps no status');
  const pair=await manageKindle(store,null,'u',{action:'pair',fullAccess:true});
  assert.equal((await call({action:'status',status},'core')).status,403);
  assert.equal((await overview()).status,null);
  await store.kindle('u',s=>({...s,queue:[book.id]}));
  await call({action:'push',progress:0.2,status});
  await call({action:'reading',device,day,seconds:120,firstAt:noon,lastAt:noon+120000,startProgress:0.1,endProgress:0.2});
  const view=await overview();
  assert.ok(Math.abs(view.status.at-Date.now())<5000);
  assert.equal(view.expiresAt,pair.expiresAt);
  assert.deepEqual({...view.status,at:0},{at:0,battery:72,charging:true,charged:false,freeBytes:2e9,totalBytes:6e9,model:'KindleBasic3',
    version:'v2026.10',page:4,pages:20,downloads:3,blocked:0});
  assert.deepEqual(view.book,{key,title:'Story',author:'A',progress:0.2,finished:false});
  assert.deepEqual(view.inbox,{count:1,titles:['Story']});
  assert.deepEqual(view.reading,{today:120,week:120});
  assert.ok((await manageKindle(store,null,'u',{action:'status',day:'x'})).error);
  // Bad values are dropped and never fail the sync they came with; pairing and queue survive.
  assert.equal((await call({action:'pull',status:{battery:900,model:7,book:'x',device:'../x',page:-1}})).progress,0.2);
  const bad=await overview();
  assert.deepEqual([bad.status.battery,bad.status.model,bad.status.page,bad.book,bad.reading,bad.inbox.count],[null,null,null,null,null,1]);
  await call({action:'pull',status:null});
  store.kindle=((kindle)=>async(uid,patch)=>{if(patch)throw new Error('busy');return kindle.call(store,uid);})(store.kindle);
  assert.equal((await call({action:'pull',status})).progress,0.2,'a failed save does not fail the sync');
  delete store.kindle;
  await manageKindle(store,null,'u',{action:'revoke'});
  assert.equal((await overview()).status,null);
});
