import {explore,resolveSource} from './knowledge.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {createApp} from './app.mjs';
import {digest} from './auth.mjs';

const issuer='https://read.example',resource=issuer+'/mcp',uid='reader';
const verifier='a'.repeat(64);
const params={response_type:'code',client_id:'read-claude',redirect_uri:'https://claude.ai/api/mcp/auth_callback',
  state:'safe',code_challenge_method:'S256',resource,scope:'read:library',
  code_challenge:createHash('sha256').update(verifier).digest('base64url')};
const book='sha256:'+'a'.repeat(64),pdf='read:pdf-study:v1:',id='33100b7e-33c2-42aa-89de-c4374fc67f04';
const day='2026-12-18';
const bytes=Buffer.from(JSON.stringify({kind:'Drawing',page:2,points:[[0,1],[1,0]]}));
const rows=[];
function add(kind,book,key,data){
  rows.push({id:digest([kind,book,key].join('|')),kind,book,key,data});
}
add('book','*',book,{title:'Probability',cover:'excluded'});
add('progress',book,'',{progress:0.5});
add('journal','*',day+'|desktop',{books:{[book]:{seconds:15}},webActivity:[{book,reading:12000,listening:3000,idle:5000,runs:[{mode:'reading',start:1,end:12001}]}]});
add('reflection','*',day,{reflection:'today'});
add('readtext','*',day+'|desktop|'+book+'|0',{title:'Probability',sections:[{label:'Intro',parts:['a'.repeat(13000)]}]});
add('highlight',book,'page',{text:'topic'});
add('highlight',pdf+book,id,{asset:pdf+'asset:sha256:'+digest(bytes)});
add('highlight',pdf+'collections','group:example',{name:'Research'});
add('book','*','deleted',{title:'removed'});
rows.at(-1).deleted=true;
const evidenceRows=['Bayesian probability updates beliefs','Evidence changes probability'].map((text,i)=>({
  id:digest('mark'+i),kind:'highlight',book:'book'+i,data:{text}
}));
const memory={
  async evidence(){return evidenceRows;},
  async titles(){return new Map(evidenceRows.map((r,i)=>[digest('book|*|'+r.book),{data:{title:'Methods '+i}}]));},
  async get(user,key){return evidenceRows.find(r=>r.id===key)||(await this.titles()).get(key);}
};
let savedCards=[];
const reviews={
  async read(user){assert.equal(user,uid);return {generation:1,cards:structuredClone(savedCards)};},
  async write(user,generation,cards){assert.equal(user,uid);assert.equal(generation,1);savedCards=cards;}
};
const db={
  ...memory,
  async get(user,id){assert.equal(user,uid);return rows.find(r=>r.id===id)||memory.get(user,id);},
  async list(user,f,cursor,count){
    assert.equal(user,uid);
    const all=rows.filter(r=>f.day?r.key>=f.day&&r.key<(f.through||f.day)+'~':f.kind?r.kind===f.kind:r.book===f.book);
    const start=cursor?all.findIndex(r=>r.id===cursor)+1:0;
    return all.slice(start,start+count);
  },
  async asset(user){assert.equal(user,uid);return bytes;}
};

test('authorization, PKCE, client isolation, read-only and draft tools and revocation',async t=>{
  const map=new Map();
  const grants={list:p=>[...map.keys()].filter(k=>k.startsWith(p)),get:k=>map.get(k),put:(k,v)=>map.set(k,v),remove:k=>map.delete(k)};
  let reports=0;
  const app=createApp({usage:async()=>({reports:++reports}),issuer,liveTimeout:1400,apiKey:'fake',allowed:new Set([uid]),db,grants,reviews,
    verify:async token=>({uid:token,auth_time:Date.now()/1000})});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const post=(path,data,token='reader')=>fetch(base+path,{method:'POST',
    headers:{origin:issuer,'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(data)});
  assert.equal((await post('/mcp',{})).status,401);
  assert.equal((await post('/register',{redirect_uris:['https://evil.example']})).status,400);
  assert.equal((await post('/register',{redirect_uris:['https://chatgpt.com/connector_platform_oauth_redirect']})).status,201);
  assert.equal((await post('/consent',params,'another-account')).status,403);
  assert.equal((await post('/consent',{...params,resource:'https://evil.example'})).status,400);
  assert.equal((await post('/consent',{...params,code_challenge_method:'plain'})).status,400);
  const page=await fetch(base+'/authorize?'+new URLSearchParams({...params,state:'</script><script>alert(1)</script>'}));
  assert.equal(page.status,200);
  assert.ok(!(await page.text()).includes('<script>alert'));
  const dest=new URL((await (await post('/consent',params)).json()).redirect);
  assert.equal(dest.searchParams.get('iss'),issuer);
  const exchange={grant_type:'authorization_code',code:dest.searchParams.get('code'),code_verifier:verifier,
    client_id:params.client_id,redirect_uri:params.redirect_uri,resource};
  for(const bad of [{code_verifier:'b'.repeat(64)},{client_id:'read-chatgpt'},{resource:'https://other.example'}]){
    assert.equal((await post('/token',{...exchange,...bad})).status,400);
  }
  const responses=await Promise.all([post('/token',exchange),post('/token',exchange)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,400]);
  const {access_token,refresh_token}=await responses.find(r=>r.ok).json();
  const client=new Client({name:'read-test',version:'1.0'});
  await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{
    requestInit:{headers:{Authorization:'Bearer '+access_token}}
  }));
  t.after(()=>client.close());
  const {tools}=await client.listTools();
  assert.equal(tools.length,27);
  assert.equal(tools.filter(t=>t.annotations.readOnlyHint).length,20);
  const call=async(name,args={})=>{
    const r=await client.callTool({name,arguments:args});
    assert.ok(!r.isError,JSON.stringify(r.content));
    return JSON.parse(r.content[0].text);
  };
  const library=await call('list_library');
  assert.deepEqual(library.items,[{book,title:'Probability',progress:0.5}]);
  assert.equal((await call('get_daily_journal',{day})).items.length,2);
  assert.equal((await call('get_reading_timeline',{day})).items[0].books[0].intervals[0].mode,'reading');
  const stats=(await call('get_journal_insights',{from:'2026-12-15',to:day})).items;
  assert.equal(stats.length,1);
  assert.equal(stats[0].journalSeconds,15);
  assert.deepEqual(stats[0].webMs,{reading:12000,listening:3000,idle:5000});
  assert.ok((await client.callTool({name:'get_journal_insights',arguments:{from:'2026-01-01',to:day}})).isError);
  const part=await call('get_reading_passages',{day});
  const next=await call('get_reading_passages',{day,offset:part.nextOffset});
  assert.equal(JSON.parse(part.items[0].jsonFragment+next.items[0].jsonFragment).sections[0].parts[0].length,13000);
  assert.equal((await call('get_book_notes',{book})).items[0].data.text,'topic');
  assert.equal((await call('get_research_collections')).items[0].name,'Research');
  assert.equal((await call('list_pdf_annotations',{book})).items[0].points,2);
  assert.equal((await call('get_pdf_annotation',{book,id})).page,2);
  const live=(path,body,token=uid,origin='https://read-web-82386277894.asia-south1.run.app')=>
    fetch(base+'/live/'+path,{method:'POST',headers:{origin,authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await live('usage',{},access_token)).status,401);
  assert.equal((await live('usage',{},'other')).status,401);
  for(let n=0;n<2;n++)assert.equal((await (await live('usage',{})).json()).reports,1);
  const inbox=async(action,id)=>(await live('inbox',{action,id})).json();
  const draft={title:'Learn statistics',markdown:'# Start here'};
  const send=()=>client.callTool({name:'send_document',arguments:draft});
  assert.equal((await send()).isError,true);
  assert.equal((await live('inbox',{action:'enable'},access_token)).status,401);
  assert.equal((await live('inbox',{action:'enable'},'other')).status,401);
  assert.equal((await inbox('enable')).enabled,true);
  assert.ok(!(await send()).isError);
  assert.ok(!(await send()).isError);
  assert.equal((await inbox('list')).drafts.length,1);
  assert.equal((await client.callTool({name:'create_mind_map',arguments:{title:'Bad',nodes:[
    {id:'a',label:'Root'},{id:'b',parent:'b',label:'Cycle'}]}})).isError,true);
  for(const [name,args] of [
    ['create_mind_map',{title:'Map',nodes:[{id:'r',label:'Root'},{id:'a',parent:'r',label:'Child'}]}],
    ['create_reading_plan',{title:'Plan',goal:'Learn',steps:[{task:'Read',minutes:30,date:day}]}],
    ['create_annotation',{title:'Book',location:'pdf-page-1',note:'Look here'}],
    ['create_study_note',{title:'Review',note:'Probability'}]
  ])assert.ok(!(await client.callTool({name,arguments:args})).isError);
  const pendingDrafts=(await inbox('disable')).drafts;
  assert.equal(pendingDrafts.length,5);
  assert.equal((await send()).isError,true);
  assert.equal((await inbox('remove',pendingDrafts[0].id)).drafts.length,4);
  for(const [key,obj] of map)if(key.includes('/drafts/'))obj.expires=1;
  assert.deepEqual((await inbox('list')).drafts,[]);
  const query={query:'Bayesian'};
  const {hits}=await call('search_reading_memory',query);
  assert.deepEqual(hits.map(h=>h.matched),['direct','related']);
  assert.equal((await call('get_knowledge_graph')).topics[0].term,'probability');
  assert.equal((await call('find_reading_connections',query)).passagesByBook.length,2);
  const deck=source=>client.callTool({name:'create_recall_deck',arguments:{
    title:'Recall',cards:[{question:'What changes?',answer:'Beliefs',source}]
  }});
  assert.ok((await deck(hits[0].source)).isError);
  await inbox('enable');
  assert.ok((await deck(digest('foreign')+hits[0].source.slice(64))).isError);
  assert.ok(!(await deck(hits[0].source)).isError);
  const [proposal]=(await inbox('disable')).drafts;
  const accept={action:'accept',id:proposal.id,markId:proposal.markId};
  assert.equal((await live('knowledge',accept,access_token)).status,401);
  assert.equal((await call('get_review_queue')).total,0);
  for(let i=0;i<2;i++)assert.equal((await live('knowledge',accept)).status,200);
  const ready=await call('get_review_queue');
  assert.equal(ready.total,1);
  assert.ok(!ready.cards[0].answer);
  assert.equal((await call('get_review_queue',{includeAnswers:true})).cards[0].citation.title,'Methods 0');
  const grade={action:'grade',id:ready.cards[0].id,attempts:0,rating:'Good'};
  assert.equal((await live('knowledge',grade)).status,200);
  assert.equal((await live('knowledge',grade)).status,409);
  assert.equal((await call('get_review_queue')).due,0);
  assert.equal((await live('knowledge',{action:'remove',id:grade.id})).status,200);
  assert.equal((await call('get_review_queue')).total,0);
  await inbox('remove',proposal.id);
  const poll=async device=>(await (await live('poll',{device})).json()).requests;
  const pending=async device=>{
    for(let i=0;i<30;i++){
      const [request]=await poll(device);
      if(request)return request;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.fail('missing live request');
  };
  assert.equal((await live('poll',{device:'desktop'},access_token)).status,401);
  assert.equal((await live('poll',{device:'desktop'},uid,'https://other.example')).status,403);
  assert.equal((await live('poll',{device:'desktop'},'other')).status,401);
  for(const device of ['desktop','web']){
    const answer=call('get_reading_context',{scope:'page',device});
    const request=await pending(device);
    assert.equal(request.scope,'page');
    const other=device==='web'?'desktop':'web';
    assert.deepEqual(await poll(other),[]);
    const payload={id:request.id,device,context:{title:'Live Book',author:'Reader',format:'pdf',chapter:'One',location:'pdf-page-2',progress:25,text:'private passage',page:2}};
    assert.equal((await live('reply',{...payload,device:other})).status,410);
    assert.equal((await live('reply',payload)).status,204);
    assert.ok(!JSON.stringify([...map.values()]).includes('private passage'));
    assert.equal((await live('reply',payload)).status,410);
    const received=await answer;
    assert.equal(received.context.text,'private passage');
    assert.equal(received.device,device);
    assert.deepEqual(await poll(device),[]);
  }
  const image=client.callTool({name:'get_pdf_figure',arguments:{token:id}});
  const request=await pending('web');
  assert.equal(request.figureHash,digest(id));
  assert.equal((await live('reply',{id:request.id,device:'web',image:'YWJj',mimeType:'image/png'})).status,204);
  assert.equal((await image).content[0].data,'YWJj');
  const offline=await client.callTool({name:'get_reading_context',arguments:{}});
  assert.equal(offline.isError,true);
  assert.ok(![...map.keys()].some(k=>k.startsWith('live/')||k.startsWith('response/')));
  const rotate={grant_type:'refresh_token',refresh_token,client_id:params.client_id};
  assert.equal((await post('/token',rotate)).status,200);
  assert.equal((await post('/token',rotate)).status,400);
  await post('/revoke',{token:access_token});
  assert.equal((await post('/mcp',{},access_token)).status,401);
});

test('synced passages, attachment limits, deleted books, continuation and stale citations',async()=>{
  const captured=rows.find(r=>r.kind==='readtext');
  const fixture=[
    {...captured,data:{sections:[{label:'Policy',parts:['AI changes markets.']}]}},
    {id:digest('removed'),kind:'bookmark',book:'deleted',data:{text:'AI secrets'}},
    ...Array(79).fill(rows.find(r=>r.data?.asset))
  ];
  const sourceDb={
    evidence:async()=>fixture,titles:async()=>new Map(rows.map(r=>[r.id,r])),
    get:async(user,id)=>fixture.find(r=>r.id===id)||db.get(user,id)
  };
  const result=await explore(sourceDb,uid,{query:'AI'});
  assert.equal(result.nextCursor,fixture[79].id);
  assert.equal(result.skippedAttachments,78);
  assert.equal(result.hits.length,1);
  const hit=result.hits[0];
  assert.equal(hit.title,'Probability');
  assert.equal((await resolveSource(sourceDb,uid,hit.source)).chapter,'Policy');
  fixture[0].data.sections[0].parts=['changed'];
  assert.equal(await resolveSource(sourceDb,uid,hit.source),undefined);
});
