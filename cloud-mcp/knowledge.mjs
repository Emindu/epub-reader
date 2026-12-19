import {hybrid,librarySource} from './semantic.mjs';
import {z} from 'zod';
import {digest} from './auth.mjs';

const id=z.string().regex(/^[a-f0-9]{64}$/);
const query=z.string().trim().min(1).max(300);
const page={cursor:id.optional(),mode:z.enum(['auto','classic']).optional()};
export const search=z.strictObject({...page,query:query.optional()});
const batch=80;
const prefix='read:pdf-study:v1:';
const stop=new Set(('of to on as at be by is if an in it no do so we he or my us me up go am re the and you our that this these those they are was were will would should have had has with his her from not for into but when their them then been can may how what which who its she more than also out other only some about such each your all any there here use using one two chapter page book like just over where through very much').split(' '));
const words=text=>(text.normalize('NFKC').toLowerCase().match(/[\p{L}][\p{L}\p{M}\p{N}-]{1,39}/gu)||[]).filter(t=>!stop.has(t));
const str=x=>typeof x==='string'?x:'';
const shorten=x=>str(x).replace(/\s+/gu,' ').trim();
const identity=book=>digest('book|*|'+book);

// Stable references contain the record ID, passage number and a content
// fingerprint. A stale/deleted source cannot be silently replaced by new text.
function* extract(r){
  if(!r||r.deleted||!r.data)return;
  const d=r.data;
  if(r.kind==='readtext'){
    const [date,,...rest]=r.key.split('|');
    const book=rest.slice(0,-1).join('|');
    const books=d.books||{[book]:d};
    for(const [key,entry] of Object.entries(books)){
      if(!key||!Array.isArray(entry?.sections))continue;
      for(const section of entry.sections){
        if(!Array.isArray(section?.parts))continue;
        yield {book:key,title:entry.title,chapter:section.label,date,text:section.parts.map(str).join(' ')};
      }
    }
  }else if(r.kind==='highlight'&&r.book.startsWith(prefix)){
    if(!r.book.startsWith(prefix+'sha256:')||!d.json)return;
    try{
      const m=JSON.parse(d.json);
      yield {book:r.book.slice(prefix.length),chapter:'Page '+m.page,text:[str(m.text),str(m.note)].join(' ')};
    }catch{return;}
  }else if(['highlight','bookmark','vocab'].includes(r.kind)&&r.book!=='*'){
      // Dictionary definitions are reference material, not evidence read from
      // the book. They also introduce unrelated locations and filler topics.
      yield {book:r.book,chapter:r.kind==='vocab'?'Vocabulary':d.chapter,
        text:[d.text,d.note,d.word,d.context].map(str).join(' ')};
  }
}
export function* passages(row){
  let n=0;
  for(const part of extract(row)){
    const text=shorten(part.text);
    for(let i=0;i<text.length;i+=600){
      const piece=text.slice(i,i+640);
      const source=row.id+'.'+String(n++)+'.'+digest(part.book+'\n'+piece).slice(0,20);
      yield {source,book:part.book,title:shorten(part.title).slice(0,140),chapter:shorten(part.chapter).slice(0,120),
        date:part.date,kind:row.kind,text:piece};
    }
  }
}
export const reference=z.string().regex(/^(?:lib\.)?[a-f0-9]{64}\.\d{1,6}\.[a-f0-9]{20}$/);
export async function resolveSource(db,uid,ref){
  if(ref.startsWith('lib.'))return librarySource(db,uid,ref);
  const row=await db.get(uid,ref.split('.')[0]);
  if(!row)return;
  for(const p of passages({...row,id:ref.split('.')[0]}))if(p.source===ref){
    const book=await db.get(uid,identity(p.book));
    if(book?.deleted)return;
    p.title=shorten(book?.data?.title||p.title).slice(0,140)||'Untitled';
    return p;
  }
}
const byScore=(a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]);

// Sparse TF-IDF with one relevance-feedback pass. The second pass can
// retrieve related passages even when none of the query terms occur in them.
// A cache hit still checks both durable versions. A sync change or erasure
// invalidates responses on every Cloud Run instance, even during the TTL.
const searches=new WeakMap();
export async function explore(db,uid,args){
  const {query='',mode,cursor}=args;
  if(!query||cursor||mode==='classic'||!db.revision||!db.semantic?.generation)return compute(db,uid,args);
  let key;
  try{
    const [seq,generation]=await Promise.all([db.revision(uid),db.semantic.generation(uid)]);
    key=digest(JSON.stringify([uid,query,seq,generation]));
  }catch{return compute(db,uid,args);}
  if(!searches.has(db))searches.set(db,new Map());
  const cache=searches.get(db);
  for(const [id,entry] of cache)if(entry.until<=Date.now())cache.delete(id);
  if(cache.has(key))return cache.get(key).result;
  const result=await compute(db,uid,args);
  if(result.mode==='hybrid'){
    if(cache.size>=64)cache.delete(cache.keys().next().value);
    cache.set(key,{result,until:Date.now()+300000});
  }
  return result;
}
async function compute(db,uid,{query='',cursor,mode}){
  const base=await classic(db,uid,{query,cursor});
  if(!db.semantic||cursor||mode==='classic')return base;
  try{return await hybrid(db,uid,query,base);}
  catch{return {...base,mode:'fallback'};}
}
async function classic(db,uid,{query,cursor}){
  const rows=await db.evidence(uid,cursor,batch+1);
  const docs=[],seen=new Set(),titles=new Map(),freq=new Map();
  let skipped=0,processed=0;
  for(const row of rows.slice(0,batch)){
    if(docs.length>=1800)break;
    processed++;
    if(!row.deleted&&row.book.startsWith(prefix)&&row.data?.asset)skipped++;
    for(const p of passages(row)){
      const key=p.book+'\n'+p.text;
      if(seen.has(key))continue;
      seen.add(key);
      const tf=new Map();
      for(const w of words(p.text))tf.set(w,(tf.get(w)||0)+1);
      if(!tf.size)continue;
      docs.push({p,tf});
      if(!titles.has(p.book))titles.set(p.book,identity(p.book));
    }
  }
  const records=await db.titles(uid,[...titles.values()]);
  const books=new Map();
  for(const {p,tf} of docs){
    const record=records.get(titles.get(p.book));
    if(record?.deleted){tf.clear();continue;}
    p.title=shorten(record?.data?.title||p.title).slice(0,140)||'Untitled';
    books.set(p.book,p.title);
    for(const term of tf.keys())freq.set(term,(freq.get(term)||0)+1);
  }
  const weight=t=>1+Math.log((docs.length+1)/(1+freq.get(t)));
  const terms=new Set(words(query).filter(t=>freq.has(t)));
  const expansion=new Map();
  for(const doc of docs){
    let norm=0;
    for(const [t,count] of doc.tf){
      const n=(1+Math.log(count))*weight(t);
      norm+=n*n;doc.tf.set(t,n);
    }
    for(const [t,n] of doc.tf)doc.tf.set(t,n/Math.sqrt(norm));
    doc.direct=[...terms].reduce((a,t)=>a+(doc.tf.get(t)||0),0);
    if(doc.direct)for(const [t,n] of doc.tf){
      if(!terms.has(t)&&freq.get(t)>1)expansion.set(t,(expansion.get(t)||0)+doc.direct*n);
    }
  }
  const neighbors=[...expansion].sort(byScore).slice(0,12);
  const strength=neighbors.reduce((n,[,w])=>n+w,0)||1;
  const candidates=new Map(),ranked=[];
  for(const doc of docs){
    if(!doc.tf.size)continue;
    const matches=neighbors.filter(([t])=>doc.tf.has(t));
    const score=doc.direct+matches.reduce((sum,[t,w])=>sum+w*doc.tf.get(t)/strength,0)*0.45;
    if(query&&score<0.012)continue;
    ranked.push({...doc.p,score,matched:doc.direct?'direct':'related',via:matches.slice(0,3).map(([t])=>t)});
    for(const [term,value] of doc.tf){
      if(freq.get(term)<2)continue;
      if(!candidates.has(term))candidates.set(term,new Map());
      const sources=candidates.get(term),previous=sources.get(doc.p.book);
      if(!previous||previous.value<value)sources.set(doc.p.book,{value,p:doc.p});
    }
  }
  const topics=[...candidates].filter(([,m])=>m.size>1).map(([term,m])=>{
    const evidence=[...m.values()].sort((a,b)=>b.value-a.value);
    return {term,count:m.size,priority:(terms.has(term)?10:0)+evidence.reduce((s,x)=>s+x.value,0),
      sources:evidence.slice(0,5).map(({p})=>({...p,text:p.text.slice(Math.max(0,p.text.toLowerCase().indexOf(term)-65),Math.max(0,p.text.toLowerCase().indexOf(term)-65)+190)}))};
  }).sort((a,b)=>b.priority-a.priority).slice(0,10);
  const hits=ranked.sort((a,b)=>b.score-a.score).slice(0,10);
  return {books:books.size,passages:docs.filter(d=>d.tf.size).length,skippedAttachments:skipped,
    nextCursor:rows.length>processed?rows[processed-1].id:null,hits,topics};
}

export function registerKnowledge(server,db,uid,queue){
  const annotations={readOnlyHint:true,destructiveHint:false,openWorldHint:false,idempotentHint:true};
  function tool(name,description,inputSchema,run){
    server.registerTool(name,{description,inputSchema,annotations},async args=>{
      try{return {content:[{type:'text',text:JSON.stringify(await run(args))}]};}
      catch{return {isError:true,content:[{type:'text',text:'Knowledge unavailable. Check the source, cursor or account and retry.'}]};}
    });
  }
  const paging=' Includes indexed library text (even unread) when opted in. Library hits do not show reading history. mode classic and subsequent cursors search only synced reading evidence. Follow nextCursor for more evidence. Use source IDs for recall cards. Similarity is not proof of a relationship.';
  tool('search_reading_memory','Search across books using semantic and keyword similarity.'+paging,z.strictObject({...page,query}),async args=>{
    const {topics,...result}=await explore(db,uid,args);return result;
  });
  tool('get_knowledge_graph','Discover shared concepts and book connections with supporting excerpts and optional semantic links. Optionally focus on a query.'+paging,search,async args=>{
    const {hits,topics,...rest}=await explore(db,uid,args);
    return {...rest,topics:topics.slice(0,6).map(t=>({...t,sources:t.sources.slice(0,3)}))};
  });
  tool('find_reading_connections','Find other books that share ideas with a topic. Compare the excerpts before drawing conclusions.'+paging,z.strictObject({...page,query}),async args=>{
    const {hits,topics,...rest}=await explore(db,uid,args);
    const unique=new Map();
    for(const hit of hits)if(!unique.has(hit.book))unique.set(hit.book,hit);
    return {...rest,passagesByBook:[...unique.values()].slice(0,6),connections:topics.slice(0,5).map(t=>({term:t.term,sources:t.sources.map(p=>p.source)}))};
  });
  tool('get_review_queue','List due questions from approved recall decks. Answers are withheld by default. Only the reader can grade or remove cards.',
    z.strictObject({includeAnswers:z.boolean().optional(),offset:z.number().int().nonnegative().optional()}),queue);
}
