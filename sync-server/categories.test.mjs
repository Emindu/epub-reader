// Categories through the real server: the web app's sync client and the Kindle's requests.
// Runs on Node >= 23.6 (type stripping), like client.test.mjs.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {createApp} from './server.mjs';
import {MemoryStore} from './store.mjs';
import {MemoryFiles} from './files.mjs';
import {exchange} from './kindle.mjs';
import {Sync as WebSync} from '../web/src/sync.ts';
import {Sync as OldSync} from '../src/sync.ts';

class LS{constructor(){this.m=new Map();}getItem(k){return this.m.get(k)??null;}setItem(k,v){this.m.set(k,String(v));}removeItem(k){this.m.delete(k);}}
globalThis.window={setTimeout,clearTimeout,setInterval:()=>0,addEventListener(){}};
globalThis.document={addEventListener(){},visibilityState:'visible'};
const idFor=(kind,book,key='')=>createHash('sha256').update(kind+'|'+book+'|'+key).digest('hex');
const ML='a'.repeat(32),HISTORY='b'.repeat(32);
let server,base,store,files;
before(async()=>{
  store=new MemoryStore();files=new MemoryFiles();
  server=http.createServer(createApp({store,files,verifyToken:async t=>t.slice(4)}));
  await new Promise(r=>server.listen(0,r));
  base=files.base='http://127.0.0.1:'+server.address().port;
  const real=globalThis.fetch;
  globalThis.fetch=async(url,opts)=>{
    if(!String(url).includes('identitytoolkit'))return real(url,opts);
    const {email}=JSON.parse(opts.body);
    return new Response(JSON.stringify({localId:'u-'+email,email,idToken:'dev:u-'+email,refreshToken:'r',expiresIn:'3600'}));
  };
});
after(()=>server.close());

/** One device. `kinds` is what this version of the app can keep; the rest it drops, as an old one does. */
function device(email,ls=new LS(),items=new Map(),Sync=WebSync,kinds=['book','category','filing']){
  globalThis.localStorage=ls;
  const books=()=>[...items.keys()].filter(n=>n.startsWith('book|*|')).map(n=>n.slice(7));
  const sync=new Sync({serviceUrl:base,apiKey:'k'},{
    books,fileFor:async()=>new Uint8Array([1]),onStatus(){},
    items:()=>[...items].map(([n,data])=>{const [kind,book,...key]=n.split('|');return {kind,book,key:key.join('|'),data:structuredClone(data)};}),
    apply:changes=>{for(const c of changes){const n=`${c.kind}|${c.book}|${c.key}`;if(!kinds.includes(c.kind))continue;if(c.data)items.set(n,structuredClone(c.data));else items.delete(n);}},
  });
  const run=async fn=>{globalThis.localStorage=ls;await fn(sync);assert.equal(sync.status().lastError,'');};
  return {items,ls,signIn:()=>run(s=>s.signIn(email,'pw',false)),sync:()=>run(s=>s.syncNow())};
}
const wait=()=>new Promise(r=>setTimeout(r,5));
const now=Date.now(),day=new Date(now).toISOString().slice(0,10);
const kindle=(uid,body,scope='full')=>exchange(store,files,uid,body,scope);
const board=uid=>kindle(uid,{action:'dashboard',day,since:now-3600000,until:now+3600000});

test('categories go from the web to the Kindle and back, by ticks',async()=>{
  const web=device('a'),uid='u-a';
  for(const n of [1,2])web.items.set('book|*|sha256:'+n,{title:'Guide '+n,author:'',format:'epub',sourceUrl:null,addedAt:n,cover:null});
  web.items.set('category|*|'+ML,{name:'ML'});
  web.items.set('category|*|'+HISTORY,{name:'History'});
  web.items.set('filing|sha256:1|',{categories:[ML]});
  await web.signIn();
  let seen=await board(uid);
  assert.deepEqual(seen.categories,[{id:HISTORY,name:'History',count:0},{id:ML,name:'ML',count:1}]);
  assert.equal(seen.unfiled,1);
  assert.deepEqual(Object.fromEntries(seen.books.map(b=>[b.title,b.categories])),{'Guide 1':[ML],'Guide 2':[]});
  // The Kindle makes a category and files a document in it.
  const made='c'.repeat(32),id=idFor('book','*','sha256:1');
  assert.equal((await kindle(uid,{action:'newCategory',category:made,name:' Market  making '})).accepted,1);
  assert.equal((await kindle(uid,{action:'newCategory',category:made,name:'Again'})).accepted,0,'a repeat changes nothing');
  // Meanwhile the web adds History: the Kindle's older tick must not undo it.
  await wait();
  web.items.set('filing|sha256:1|',{categories:[ML,HISTORY]});
  await web.sync();
  assert.equal((await kindle(uid,{action:'file',id,changes:{[made]:true,[ML]:false}})).accepted,1);
  assert.equal((await kindle(uid,{action:'file',id,changes:{[made]:true,[ML]:false}})).accepted,0);
  await web.sync();
  assert.deepEqual(web.items.get('filing|sha256:1|'),{categories:[HISTORY,made]});
  assert.deepEqual(web.items.get('category|*|'+made),{name:'Market making'});
  // Whole categories.
  assert.deepEqual((await kindle(uid,{action:'category',category:made})).books.map(b=>b.title),['Guide 1']);
  assert.deepEqual((await kindle(uid,{action:'category',category:'none'})).books.map(b=>b.title),['Guide 2']);
  // Removed on the web: gone from the Kindle, its documents stay, and the Kindle can't bring it back.
  await wait();
  web.items.set('category|*|'+made,{name:'Market making',removed:true});
  web.items.set('category|*|'+HISTORY,{name:'History',removed:true});
  await web.sync();
  seen=await board(uid);
  assert.deepEqual(seen.categories.map(c=>c.name),['ML']);
  assert.equal(seen.unfiled,2);assert.equal(seen.books.length,2);
  assert.equal((await kindle(uid,{action:'category',category:made})).status,404);
  assert.equal((await kindle(uid,{action:'newCategory',category:made,name:'Market making'})).accepted,0);
  assert.equal((await board(uid)).categories.length,1);
});

test('requests are checked, and need full pairing',async()=>{
  const uid='u-a',id=idFor('book','*','sha256:1');
  for(const body of [{action:'newCategory',category:'x',name:'A'},{action:'newCategory',category:ML,name:' '},{action:'newCategory',category:'d'.repeat(32),name:'x'.repeat(61)},
    {action:'category',category:'../x'},{action:'file',id,changes:{}},{action:'file',id,changes:[true]},{action:'file',id,changes:{[ML]:'yes'}},{action:'file',id,changes:{bad:true}}])
    assert.equal((await kindle(uid,body)).status,400,JSON.stringify(body));
  assert.equal((await kindle(uid,{action:'file',id:'f'.repeat(64),changes:{[ML]:true}})).status,404);
  for(const action of ['category','newCategory','file'])assert.equal((await kindle(uid,{action,id,category:ML,name:'A',changes:{[ML]:true}},'core')).status,403);
});

test('an app from before categories leaves them alone, and gets them once updated',async()=>{
  const book={title:'Guide',author:'',format:'epub',sourceUrl:null,addedAt:1,cover:null};
  const web=device('b');
  web.items.set('book|*|sha256:9',book);
  web.items.set('category|*|'+ML,{name:'ML'});
  web.items.set('filing|sha256:9|',{categories:[ML]});
  await web.signIn();
  {
    const old=device("b",new LS(),new Map(),OldSync,['book']);
    await old.signIn();await old.sync();await old.sync();
    assert.deepEqual([...old.items.keys()],['book|*|sha256:9']);
    await web.sync();
    assert.deepEqual(web.items.get('filing|sha256:9|'),{categories:[ML]},'the old app deleted nothing');
    const updated=device('b',old.ls,old.items);
    await updated.sync();
    assert.deepEqual(updated.items.get('category|*|'+ML),{name:'ML'});
    assert.deepEqual(updated.items.get('filing|sha256:9|'),{categories:[ML]});
    await web.sync();
    assert.deepEqual(web.items.get('category|*|'+ML),{name:'ML'});
  }
});
