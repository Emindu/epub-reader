import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {unzipSync,strFromU8} from 'fflate';
import {createApp} from './server.mjs';
import {MemoryStore} from './store.mjs';
import {MemoryFiles} from './files.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');
const idFor=(kind,book,key='')=>sha(kind+'|'+book+'|'+key);

async function fixture(t,{allowedUids=null}={}){
  const store=new MemoryStore(),files=new MemoryFiles();
  const server=http.createServer(createApp({store,files,allowedUids,
    verifyToken:async token=>{if(!token.startsWith('dev:'))throw Error('bad token');return token.slice(4);}}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}`;
  files.base=base;
  return {store,files,base};
}

async function api(base,method,path,user,body){
  const response=await fetch(base+path,{method,headers:{Authorization:`Bearer dev:${user}`,'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
}

async function addBook(base,user,key,data,bytes){
  const item={id:idFor('book','*',key),kind:'book',book:'*',key,updatedAt:Date.now(),data};
  assert.equal((await api(base,'POST','/v1/sync',user,{items:[item]})).status,200);
  if(bytes){
    const upload=await api(base,'POST','/v1/files/upload',user,{book:key,contentType:'application/octet-stream'});
    assert.equal(upload.status,200);
    assert.equal((await fetch(upload.body.url,{method:'PUT',body:bytes})).status,200);
  }
  return item;
}

async function pair(base,user,fullAccess=true){
  const result=await api(base,'POST','/v1/kindle',user,{action:'pair',fullAccess});
  assert.equal(result.status,200);
  assert.equal(result.body.scope,fullAccess?'full':'core');
  return result.body.credential;
}

async function device(base,credential,body,path='/v1/kindle/sync'){
  const response=await fetch(base+path,{method:'POST',redirect:'manual',headers:{Authorization:`ReadDevice ${credential}`,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const type=response.headers.get('content-type')||'';
  return {status:response.status,headers:response.headers,body:type.includes('json')?await response.json():Buffer.from(await response.arrayBuffer())};
}

const dayBody={action:'dashboard',day:'2026-01-02',since:Date.parse('2026-01-02T00:00:00Z'),until:Date.parse('2026-01-03T00:00:00Z')};

test('device dashboard/download are account scoped and credentials remain separate from read-only OPDS',async t=>{
  const {base}=await fixture(t);
  const alice=await addBook(base,'alice','sha256:alice',{title:'Alice article',format:'md',sourceUrl:'https://example.com/alice'},Buffer.from('# Alice\n\n![tracker](https://example.com/tracker)'));
  await addBook(base,'bob','sha256:bob',{title:'Bob private',format:'epub'},Buffer.from('BOB'));
  const aliceKey=await pair(base,'alice'),bobKey=await pair(base,'bob');
  await api(base,'POST','/v1/kindle','alice',{action:'send',book:'sha256:alice'});
  const feed=await api(base,'POST','/v1/feed','alice',{});

  assert.equal((await device(base,feed.body.token,{action:'dashboard',...dayBody})).status,401,'OPDS password cannot use device API');
  const opdsWithDevice=await fetch(base+'/opds/',{headers:{Authorization:'Basic '+Buffer.from('read:'+aliceKey).toString('base64')}});
  assert.equal(opdsWithDevice.status,401,'device credential cannot use OPDS');
  assert.equal((await fetch(base+'/opds/',{method:'POST',headers:{Authorization:'Basic '+Buffer.from('read:'+feed.body.token).toString('base64')}})).status,405,'OPDS stays read-only');
  assert.equal((await device(base,aliceKey,{items:[]},'/v1/sync')).status,401,'device credential cannot use general sync');

  const dashboard=await device(base,aliceKey,{action:'dashboard',...dayBody});
  assert.equal(dashboard.status,200);
  assert.equal(dashboard.body.inbox,1);
  assert.deepEqual(dashboard.body.books.map(b=>b.title),['Alice article']);
  assert.doesNotMatch(JSON.stringify(dashboard.body),/Bob private/);
  assert.equal(dashboard.body.books[0].queued,true);
  assert.equal(dashboard.body.books[0].extension,'epub');

  const download=await device(base,aliceKey,{id:alice.id},'/v1/kindle/download');
  assert.equal(download.status,200);
  assert.equal(download.headers.get('location'),null);
  assert.match(download.headers.get('content-type'),/application\/epub\+zip/);
  const zip=unzipSync(new Uint8Array(download.body));
  assert.match(strFromU8(zip['article.xhtml']),/<h1>Alice/);
  assert.match(strFromU8(zip['article.xhtml']),/<p>tracker<\/p>/,'alt text is retained');
  assert.doesNotMatch(strFromU8(zip['article.xhtml']),/https:\/\/example\.com\/tracker/,'external image URL is not fetched or embedded');
  assert.equal((await device(base,bobKey,{id:alice.id},'/v1/kindle/download')).status,404,'another account cannot fetch the book id');
  assert.equal((await device(base,bobKey,{action:'downloaded',id:alice.id})).status,404);
  assert.equal((await device(base,aliceKey,{action:'dashboard',...dayBody})).body.inbox,1,'another account cannot dequeue');
  assert.equal((await device(base,aliceKey,{action:'downloaded',id:alice.id})).status,200);
  assert.equal((await device(base,aliceKey,{action:'dashboard',...dayBody})).body.inbox,0);
});

test('progress revisions reject stale offline writes and allow only an explicit newer backward resolution',async t=>{
  const {base}=await fixture(t);
  const book=await addBook(base,'progress','sha256:progress',{title:'Progress',format:'epub'},Buffer.from('EPUB'));
  const key=await pair(base,'progress');
  assert.equal((await device(base,key,{action:'push',id:book.id,progress:0.4})).status,200,'legacy manual push remains valid');
  const first=await device(base,key,{action:'pull',id:book.id});
  const baseRevision=first.body.updatedAt;
  assert.ok(baseRevision>0);
  const accepted=await device(base,key,{action:'push',id:book.id,progress:0.6,location:'/6',baseUpdatedAt:baseRevision,updatedAt:Date.now()+1000});
  assert.equal(accepted.status,200);
  const second=await device(base,key,{action:'pull',id:book.id});
  assert.equal(second.body.progress,0.6);
  assert.equal(second.body.location,'/6');
  const stale=await device(base,key,{action:'push',id:book.id,progress:0.9,baseUpdatedAt:baseRevision,updatedAt:Date.now()+2000});
  assert.equal(stale.status,409);
  assert.equal((await device(base,key,{action:'pull',id:book.id})).body.progress,0.6,'stale write did not overwrite');
  const backward=await device(base,key,{action:'push',id:book.id,progress:0.2,location:'/2',baseUpdatedAt:second.body.updatedAt,updatedAt:Date.now()+3000});
  assert.equal(backward.status,200,'a current-revision explicit backward choice is accepted');
  assert.equal((await device(base,key,{action:'pull',id:book.id})).body.progress,0.2);
  assert.equal((await device(base,key,{action:'push',id:book.id,progress:2})).status,400);
});

test('highlight edits/deletes use stable owned IDs, revision checks and tombstones',async t=>{
  const {base}=await fixture(t);
  const contentKey='sha256:marks';
  const book=await addBook(base,'marks',contentKey,{title:'Marks',format:'epub'},Buffer.from('EPUB'));
  const key=await pair(base,'marks');
  const ordinaryId=stringId('a');
  const ordinaryKey='koreader:'+ordinaryId;
  const ordinary={id:idFor('highlight',contentKey,ordinaryKey),kind:'highlight',book:contentKey,key:ordinaryKey,updatedAt:100,
    data:{cfi:ordinaryKey,text:'Web mark',chapter:'Web',createdAt:100}};
  assert.equal((await api(base,'POST','/v1/sync','marks',{items:[ordinary]})).status,200);
  const attack={action:'push',id:book.id,highlights:[{markId:ordinaryId,text:'Changed',anchor:'/1',createdAt:100,baseUpdatedAt:100,updatedAt:Date.now()}]};
  assert.equal((await device(base,key,attack)).status,403,'device cannot edit an ordinary Read highlight');
  assert.equal((await device(base,key,{action:'push',id:book.id,highlights:[{markId:ordinaryId,deleted:true,baseUpdatedAt:100,updatedAt:Date.now()}]})).status,403,'device cannot delete an ordinary Read highlight');

  const markId=stringId('b');
  const created=await device(base,key,{action:'push',id:book.id,highlights:[{markId,text:'First',anchor:'/1',createdAt:Date.now()-1000,note:'one',baseUpdatedAt:0,updatedAt:Date.now()}]});
  assert.equal(created.status,200);
  assert.equal(created.body.marks[0].data.source,'koreader');
  const firstRevision=created.body.marks[0].updatedAt;
  const edited=await device(base,key,{action:'push',id:book.id,highlights:[{markId,text:'Second',anchor:'/2',createdAt:Date.now()-1000,note:'two',baseUpdatedAt:firstRevision,updatedAt:Date.now()+1000}]});
  assert.equal(edited.status,200);
  assert.equal(edited.body.marks[0].key,'koreader:'+markId,'edit keeps identity');
  const secondRevision=edited.body.marks[0].updatedAt;
  assert.equal((await device(base,key,{action:'push',id:book.id,highlights:[{markId,text:'Stale',anchor:'/3',createdAt:1,baseUpdatedAt:firstRevision,updatedAt:Date.now()+2000}]})).status,409);
  let pull=await device(base,key,{action:'pull',id:book.id,includeHighlights:true});
  assert.equal(pull.body.highlights.length,1,'ordinary Read mark is not returned');
  assert.equal(pull.body.highlights[0].data.text,'Second');
  assert.equal(pull.body.highlights[0].data.note,'two');
  assert.equal((await device(base,key,{action:'push',id:book.id,highlights:[{markId,deleted:true,baseUpdatedAt:secondRevision,updatedAt:Date.now()+3000}]})).status,200);
  pull=await device(base,key,{action:'pull',id:book.id,includeHighlights:true});
  assert.equal(pull.body.highlights[0].deleted,true,'delete tombstone is pulled');
  const revive=await device(base,key,{action:'push',id:book.id,highlights:[{markId,text:'Revive',anchor:'/4',createdAt:Date.now(),baseUpdatedAt:0,updatedAt:Date.now()+4000}]});
  assert.equal(revive.status,200);
  assert.equal(revive.body.accepted,0);
  assert.equal(revive.body.marks[0].status,'deleted');
  assert.equal((await device(base,key,{action:'pull',id:book.id,includeHighlights:true})).body.highlights[0].deleted,true,'device import cannot revive a deletion');
});

test('dashboard today totals are per account and use journal/highlight data',async t=>{
  const {base}=await fixture(t);
  const contentKey='sha256:today';
  await addBook(base,'today',contentKey,{title:'Today',format:'epub'},Buffer.from('EPUB'));
  await addBook(base,'other','sha256:other',{title:'Other',format:'epub'},Buffer.from('EPUB'));
  const since=dayBody.since;
  const journal={id:idFor('journal','*','2026-01-02|device'),kind:'journal',book:'*',key:'2026-01-02|device',updatedAt:since+1000,
    data:{books:{[contentKey]:{seconds:125}}}};
  const highlightKey='ordinary-cfi';
  const highlight={id:idFor('highlight',contentKey,highlightKey),kind:'highlight',book:contentKey,key:highlightKey,updatedAt:since+1000,
    data:{cfi:highlightKey,text:'Today mark',createdAt:since+2000,chapter:'Web'}};
  assert.equal((await api(base,'POST','/v1/sync','today',{items:[journal,highlight]})).status,200);
  const key=await pair(base,'today'),otherKey=await pair(base,'other');
  const result=await device(base,key,{action:'dashboard',...dayBody});
  assert.equal(result.status,200);
  assert.deepEqual(result.body.today,{seconds:125,highlights:1});
  const other=await device(base,otherKey,{action:'dashboard',...dayBody});
  assert.deepEqual(other.body.today,{seconds:0,highlights:0});
  assert.deepEqual(other.body.books.map(b=>b.title),['Other']);
});

function stringId(character){return character.repeat(64);}
