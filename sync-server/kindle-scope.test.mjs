import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {createApp} from './server.mjs';
import {MemoryStore} from './store.mjs';
import {MemoryFiles} from './files.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');
const idFor=(kind,book,key='')=>sha(kind+'|'+book+'|'+key);
const stringId=character=>character.repeat(64);
const dayBody={action:'dashboard',day:'2026-01-02',since:Date.parse('2026-01-02T00:00:00Z'),until:Date.parse('2026-01-03T00:00:00Z')};

async function fixture(t){
  const store=new MemoryStore(),files=new MemoryFiles();
  const server=http.createServer(createApp({store,files,verifyToken:async token=>{
    if(!token.startsWith('dev:'))throw Error('bad token');
    return token.slice(4);
  }}));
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

async function pair(base,user,fullAccess){
  const result=await api(base,'POST','/v1/kindle',user,{action:'pair',fullAccess});
  assert.equal(result.status,200);
  assert.equal(result.body.scope,fullAccess?'full':'core');
  return result.body.credential;
}

async function device(base,credential,body,path='/v1/kindle/sync'){
  const response=await fetch(base+path,{method:'POST',redirect:'manual',headers:{Authorization:`ReadDevice ${credential}`,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const type=response.headers.get('content-type')||'';
  return {status:response.status,body:type.includes('json')?await response.json():Buffer.from(await response.arrayBuffer())};
}

test('legacy missing-scope credentials keep core sync but cannot use full device features',async t=>{
  const {store,base}=await fixture(t);
  const book=await addBook(base,'legacy','sha256:legacy',{title:'Legacy',format:'epub'},Buffer.from('EPUB'));
  const oldKey=await pair(base,'legacy',false);
  await store.kindle('legacy',state=>{const next={...state};delete next.scope;return next;});

  assert.equal((await device(base,oldKey,{action:'dashboard',...dayBody})).status,403);
  assert.equal((await device(base,oldKey,{id:book.id},'/v1/kindle/download')).status,403);
  assert.equal((await device(base,oldKey,{action:'downloaded',id:book.id})).status,403);
  assert.equal((await device(base,oldKey,{action:'pull',id:book.id,includeHighlights:true})).status,403);
  assert.equal((await device(base,oldKey,{action:'push',id:book.id,highlights:[{markId:stringId('d'),deleted:true}]})).status,403);

  const pulled=await device(base,oldKey,{action:'pull',id:book.id});
  assert.equal(pulled.status,200);
  assert.deepEqual(Object.keys(pulled.body).sort(),['page','progress']);
  assert.equal((await device(base,oldKey,{action:'push',id:book.id,progress:0.25,page:2})).status,200);
  const imported=await device(base,oldKey,{action:'push',id:book.id,highlights:[{text:'Original import',anchor:'/1',createdAt:Date.now()-1000}]});
  assert.equal(imported.status,200);
  assert.equal(imported.body.accepted,1);
  const rows=await store.forBook('legacy','sha256:legacy',5000,true);
  const saved=rows.find(row=>row.kind==='highlight');
  assert.ok(saved?.key.startsWith('koreader:'));
  assert.equal(saved.data.text,'Original import');

  const attemptedEdit=await device(base,oldKey,{action:'push',id:book.id,highlights:[{markId:saved.key.slice(9),text:'Changed through old key',anchor:'/1',createdAt:saved.data.createdAt,baseUpdatedAt:saved.updatedAt,updatedAt:Date.now()+1000}]});
  assert.equal(attemptedEdit.status,200,'core treats this as a new content-derived legacy import, not a stable-ID edit');
  assert.equal((await store.item('legacy',saved.id)).data.text,'Original import');

  const fullKey=await pair(base,'legacy',true);
  assert.notEqual(fullKey,oldKey);
  assert.equal((await device(base,oldKey,{action:'pull',id:book.id})).status,401,'re-pairing replaces the old credential');
  assert.equal((await device(base,fullKey,{action:'push',id:book.id,highlights:[{markId:stringId('d'),deleted:'false'}]})).status,400,'deletion flags must be boolean');
  assert.equal((await device(base,fullKey,{action:'dashboard',...dayBody})).status,200);
  assert.equal((await device(base,fullKey,{action:'pull',id:book.id,includeHighlights:true})).status,200);
  assert.equal((await device(base,fullKey,{id:book.id},'/v1/kindle/download')).status,200);
  assert.equal((await device(base,fullKey,{action:'downloaded',id:book.id})).status,200);
});

test('recurring dashboard reads are bounded and never fall back to whole-library scans',async t=>{
  const {store,files,base}=await fixture(t);
  for(let index=0;index<105;index++){
    await addBook(base,'bounded','sha256:bounded-'+index,{title:'Book '+index,format:'epub'},Buffer.from('EPUB'));
  }
  const key=await pair(base,'bounded',true);
  let forbidden=0,existsCalls=0,maxPositionKeys=0;
  for(const name of ['listBooks','positions','recentKind']){
    const original=store[name].bind(store);
    store[name]=async(...args)=>{forbidden++;return original(...args);};
  }
  const names=files.names.bind(files);
  files.names=async(...args)=>{forbidden++;return names(...args);};
  const exists=files.exists.bind(files);
  files.exists=async(...args)=>{existsCalls++;return exists(...args);};
  const positions=store.positionsForBooks.bind(store);
  store.positionsForBooks=async(uid,keys)=>{maxPositionKeys=Math.max(maxPositionKeys,keys.length);return positions(uid,keys);};

  for(let attempt=0;attempt<2;attempt++){
    const result=await device(base,key,{action:'dashboard',...dayBody});
    assert.equal(result.status,200);
    assert.equal(result.body.books.length,100);
    assert.equal(result.body.libraryLimited,true);
  }
  assert.equal(forbidden,0,'dashboard does not call listBooks, positions, recentKind or files.names');
  assert.equal(existsCalls,200,'at most 100 existence checks per dashboard request');
  assert.ok(maxPositionKeys<=100);
});
