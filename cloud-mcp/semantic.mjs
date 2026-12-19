import {digest} from './auth.mjs';
import {embed,unit,dot,pack} from './encoder.mjs';

const limit=30000;
const bookId=key=>digest('book|*|'+key);
const fresh=(row,record)=>row&&!row.deleted&&row.updatedAt===record.version;
const count=index=>Object.values(index.records).reduce((n,r)=>n+r.parts.length,0);
function status(index){
  if(!index)return {enabled:false};
  const records=Object.values(index.records);
  return {enabled:true,passages:count(index),books:records.filter(r=>r.kind==='book'&&r.parts.length).length,
    remaining:index.todo.length+(index.more?1:0),skipped:records.filter(r=>r.skipped).length,
    links:index.links.length,limited:index.limited,updated:index.updated};
}
export async function indexStatus(db,uid){
  if(!db.semantic)return {enabled:false,available:false};
  const {index}=await db.semantic.read(uid);
  return {available:true,...status(index),sourceRecords:index?Object.keys(index.records).length:0};
}
export async function document(db,uid,book,{cursor=0,query}={}){
  const {index}=await db.semantic.read(uid);
  if(!index)return {indexed:false,enabled:false,passages:[],nextCursor:null};
  const found=[];
  for(const [id,record] of Object.entries(index.records)){
    if(record.kind!=='book')continue;
    const row=await db.get(uid,id);
    if(!fresh(row,record)||row.key!==book)continue;
    for(let n=0;n<record.parts.length;n++){
      const p=record.parts[n];
      if(query&&!p.text.toLocaleLowerCase().includes(query.toLocaleLowerCase()))continue;
      found.push({chapter:p.chapter,source:p.source,text:p.text});
    }
    break;
  }
  const passages=found.slice(cursor,cursor+12);
  return {indexed:true,enabled:true,total:found.length,passages,
    nextCursor:cursor+passages.length<found.length?cursor+passages.length:null};
}

// Connect each book to its nearest earlier neighbor. Keep representative
// references, not generated assertions about what the books say.
function graph(index){
  const nodes=[],links=[];
  for(const [id,r] of Object.entries(index.records)){
    if(!r.parts.length||r.kind!=='book')continue;
    if(nodes.length>=1000){index.limited=true;break;}
    if(!r.center){
      const sum=new Float32Array(384);
      for(const p of r.parts){
        const vec=unit(p.vector);
        for(let k=0;k<sum.length;k++)sum[k]+=vec[k];
      }
      r.center=pack(sum);
      const center=unit(r.center);
      let best=-1;
      r.parts.forEach((p,i)=>{
        const score=dot(center,unit(p.vector));
        if(score>best){r.anchor=i;best=score;}
      });
    }
    const vector=unit(r.center);
    let nearest,score=0.32;
    for(const other of nodes){
      const similarity=dot(vector,other.vector);
      if(similarity>score){score=similarity;nearest=other.id;}
    }
    if(nearest)links.push({a:id,b:nearest,score});
    nodes.push({id,vector});
  }
  index.links=links.sort((a,b)=>b.score-a.score);
}

const searchable=new Set(['book','highlight','bookmark','vocab','readtext']);
// Existing snapshots bootstrap once. Capture the sync sequence BEFORE the
// initial catalog so a concurrent write can only be replayed, never missed.
export async function scan(db,uid,index){
  const incremental=db.changes&&Number.isSafeInteger(index.since);
  let rows;
  if(incremental){
    rows=await db.changes(uid,index.since);
    index.more=rows.length>1000;
    rows=rows.slice(0,1000);
    if(rows.length)index.since=rows.at(-1).seq;
  }else{
    if(db.revision)index.since=await db.revision(uid);
    rows=await db.catalog(uid);
    index.limited=rows.length>=10000;
  }
  const changed=new Map(rows.map(r=>[r.id,r]));
  const retry=[];
  let removed=false;
  for(const [id,r] of Object.entries(index.records)){
    const row=changed.get(id);
    const expired=r.skipped&&Date.now()-r.failedAt>3600000;
    if(expired||((row||!incremental)&&(!fresh(row,r)||!searchable.has(row.kind)))){
      delete index.records[id];removed=true;
      if(expired&&!row&&incremental)retry.push(id);
    }
  }
  const todo=rows.filter(r=>searchable.has(r.kind)&&!r.deleted&&!index.records[r.id]).sort((a,b)=>
    Number(a.kind==='book')-Number(b.kind==='book')||b.updatedAt-a.updatedAt).map(r=>r.id);
  const slots=Math.max(0,10000-Object.keys(index.records).length);
  if(todo.length+retry.length>slots)index.limited=true;
  index.todo=[...retry,...todo].slice(0,slots);
  if(removed)graph(index);
  return !incremental||rows.length>0||removed;
}
async function batch(db,uid,index,passages){
  let capacity=Math.min(96,limit-count(index));
  const next=[];
  for(let n=0;n<16&&capacity>0&&index.todo.length;n++){
    const id=index.todo[0];
    let r=index.records[id];
    if(!r){
      const row=await db.get(uid,id);
      if(!row||row.deleted){index.todo.shift();continue;}
      r=index.records[id]={version:row.updatedAt,kind:row.kind,parts:[]};
      if(row.kind==='book'){
        const {extract}=await import('./extract.mjs');
        try{
          const chunks=await extract(await db.file(uid,row.key),row.data.format);
          r.pending=chunks.map((p,i)=>({...p,book:row.key,kind:'library',
            source:'lib.'+id+'.'+i+'.'+digest(row.key+'\n'+p.chapter+'\n'+p.text).slice(0,20)}));
        }catch{r.skipped=true;r.failedAt=Date.now();r.pending=[];}
      }else r.pending=[...passages({...row,id})];
    }
    const group=r.pending.splice(0,capacity);
    capacity-=group.length;
    r.parts.push(...group);next.push(...group);
    if(!r.pending.length){delete r.pending;index.todo.shift();}
    if(r.kind==='book')break;
  }
  const vectors=await embed(next.map(p=>p.text));
  next.forEach((p,i)=>{p.vector=vectors[i];});
  if(index.todo.length&&count(index)>=limit){
    index.limited=true;
    delete index.records[index.todo[0]]?.pending;
    index.todo=[];
  }
  if(!index.todo.length)graph(index);
}

// Only Firebase-authenticated reader requests can opt in, advance or erase.
// Conditional writes keep a late indexing request from undoing a deletion.
export function semanticRoutes(app,{db},passages){
  app.post('/live/semantic',async(req,res)=>{
    const {action}=req.body||{},uid=req.uid;
    if(!['enable','disable','scan','step','status'].includes(action))return res.sendStatus(400);
    if(!db.semantic)return res.json({enabled:false,unavailable:true});
    const {generation,index}=await db.semantic.read(uid);
    if(action==='status'||(!index&&action!=='enable'))return res.json(status(index));
    try{
      if(action==='disable'){
        await db.semantic.erase(uid,generation);
        return res.json({enabled:false});
      }
      const state=index||{records:{},links:[],todo:[]};
      if(action==='step'){
        if(state.todo.length)await batch(db,uid,state,passages);
        else if(state.more)await scan(db,uid,state);
        else return res.json(status(state));
      }else if(!state.todo.length){
        if(action==='scan'&&Date.now()-state.scanned<60000)return res.json(status(state));
        if(!await scan(db,uid,state))return res.json(status(state));
        state.scanned=Date.now();
      }else return res.json(status(state));
      state.updated=Date.now();
      await db.semantic.write(uid,generation,state);
      res.json(status(state));
    }catch(e){
      if([409,412].includes(e.code))return res.sendStatus(409);
      throw e;
    }
  });
}

function visible(p,title){
  const {vector,...data}=p;
  return {...data,title:(title||p.title||'Untitled').slice(0,140)};
}
export async function librarySource(db,uid,ref){
  const [,id,position]=ref.split('.');
  const {index}=await db.semantic.read(uid);
  const r=index?.records[id],p=r?.parts[Number(position)];
  if(!p||p.source!==ref)return;
  const row=await db.get(uid,id);
  if(fresh(row,r))return visible(p,row.data.title);
}

const tokens=s=>new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]);
export async function hybrid(db,uid,query,base){
  const {index}=await db.semantic.read(uid);
  if(!index)return base;
  const info=status(index);
  if(!info.passages)return {...base,index:info};
  const keywords=tokens(query);
  const q=query?unit((await embed([query]))[0]):null;
  const ranked=[];
  if(q)for(const [id,r] of Object.entries(index.records)){
    for(const p of r.parts){
      const terms=tokens(p.text);
      let matches=0;
      for(const term of keywords)if(terms.has(term))matches++;
      const similarity=dot(q,unit(p.vector));
      if(similarity<0.26&&!matches)continue;
      ranked.push({id,p,score:0.78*similarity+0.22*matches/(keywords.size||1)});
    }
  }
  ranked.sort((a,b)=>b.score-a.score);
  const candidates=ranked.slice(0,48);
  const ids=new Set(candidates.flatMap(x=>[x.id,bookId(x.p.book)]));
  const links=index.links.slice(0,12);
  for(const {a,b} of links){ids.add(a);ids.add(b);}
  const live=await db.titles(uid,[...ids]);
  function valid(id,p){
    const record=index.records[id],book=live.get(bookId(p.book));
    if(!fresh(live.get(id),record)||book?.deleted)return;
    return visible(p,book?.data?.title);
  }
  const hits=[],seen=new Set(),distinct=new Map();
  for(const {id,p,score} of candidates){
    const hit=valid(id,p);
    if(!hit||seen.has(p.source))continue;
    const result={...hit,score,matched:'hybrid'};
    if(!distinct.has(p.book))distinct.set(p.book,result);
    if(hits.length<8){hits.push(result);seen.add(p.source);}
  }
  const topics=[];
  if(query&&distinct.size>1)topics.push({term:query.slice(0,80),count:distinct.size,sources:[...distinct.values()].slice(0,5)});
  if(!query)for(const {a,b,score} of links){
    const pair=[a,b].map(id=>{
      const r=index.records[id];
      return r&&valid(id,r.parts[r.anchor]);
    });
    if(pair.every(Boolean))topics.push({term:'Similarity '+Math.round(score*100)+'%',score,count:2,sources:pair});
  }
  const combined=[...hits,...base.hits.filter(p=>!seen.has(p.source))].slice(0,10);
  for(const hit of distinct.values()){
    if(combined.some(p=>p.book===hit.book))continue;
    if(combined.length<10)combined.push(hit);
    else{
      const i=combined.findLastIndex(p=>combined.find(h=>h.book===p.book)!==p);
      if(i>=0)combined[i]=hit;
    }
  }
  return {...base,index:info,mode:'hybrid',hits:combined,topics:[...topics.slice(0,6),...base.topics].slice(0,10)};
}
