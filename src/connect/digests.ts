import type {DigestInput,DigestContextInput} from '../../mcp-server/schema.ts';
import {dayKey,type DayReadText,type Journal} from '../journal';
import {cleanImageLinks} from './images';
import {chunk} from './history';
import {scrollDay} from './scroll';

type Reference={bookId:string;title:string;chapter:string;location?:string;estimated:boolean};
type Passage=Reference & {id:string;text:string};
export type Digest=Omit<DigestInput,'contextId'> & {
  id:string;saved:number;refs:Record<string,Reference>;coverage:string;
};

function transaction<T>(write:boolean,execute:(store:IDBObjectStore)=>{readonly result:T}):Promise<T> {
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open('read-journal-digests',1);
    open.onupgradeneeded=()=>open.result.createObjectStore('versions',{keyPath:'id'}).createIndex('date','date');
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result;
      const tx=db.transaction('versions',write?'readwrite':'readonly');
      const request=execute(tx.objectStore('versions'));
      tx.oncomplete=()=>resolve(request.result);
      tx.onabort=()=>reject(tx.error);
      db.close();
    };
  });
}

export async function listDigests(date?:string):Promise<Digest[]> {
  const all=await transaction<Digest[]>(false,s=>s.index('date').getAll(date));
  return all.sort((a,b)=>b.saved-a.saved);
}
export function digestDates() {
  return transaction<string[]>(false,s=>{
    const dates:string[]=[];
    // Read only index keys when painting the calendar.
    const request=s.index('date').openKeyCursor(undefined,'nextunique');
    request.onsuccess=()=>{
      const cursor=request.result;
      if (cursor) {dates.push(String(cursor.key));cursor.continue();}
    };
    return {result:dates};
  });
}
export const digestChanges=new EventTarget();
export async function deleteDigest(id:string) {
  await transaction(true,s=>s.delete(id));
  digestChanges.dispatchEvent(new Event('change'));
}

const sections=['readingSummaries','takeaways','concepts','connections','disagreements'] as const;
export const headings={readingSummaries:'By title',takeaways:'Key takeaways',concepts:'Concepts',
  connections:'Connections',disagreements:'Disagreements',questions:'Questions to explore',nextReading:'What to read next'};
export function digestText(d:Digest) {
  const lines=['Daily digest · '+d.date,d.coverage,d.summary];
  for (const key of sections) {
    const rows=d[key];
    if (!rows?.length) continue;
    lines.push(headings[key],...rows.map(row=>{
      const label=key==='readingSummaries'?d.refs[row.sources[0]].title:'term' in row?row.term:'';
      return (label?label+' — ':'')+row.text+' ['+row.sources.join(', ')+']';
    }));
  }
  for (const key of ['questions','nextReading'] as const) if (d[key]?.length) lines.push(headings[key],...d[key]);
  lines.push('Sources',...Object.entries(d.refs).map(([id,r])=>[id,r.title,r.chapter,r.estimated?'Estimated':'Logged'].filter(Boolean).join(' · ')));
  return lines.join('\n\n');
}

export async function journalPassages(date:string,readText:(day:string)=>DayReadText,includeScroll:boolean) {
  const passages:Passage[]=[];
  const add=(ref:Reference,raw:string)=>{
    const text=cleanImageLinks(raw).trim();
    if (!text) return;
    for (let offset=0;offset<text.length;) {
      const part=chunk(text,offset,4000);
      passages.push({...ref,id:'P'+(passages.length+1),text:part.text});
      offset+=part.text.length;
    }
  };
  for (const [bookId,b] of Object.entries(readText(date))) for (const s of b.sections) {
    const links=(s as typeof s & {desktopLocations?:Record<number,string>}).desktopLocations;
    s.parts.forEach((text,i)=>add({bookId,title:b.title,chapter:s.label,location:links?.[i],estimated:false},text));
  }
  const scroll=includeScroll?await scrollDay(date):null;
  for (const e of scroll?.entries || []) add({bookId:e.bookId,title:e.title,chapter:e.chapter,location:e.location,estimated:true},e.text);
  return {passages,scroll};
}

type Context={date:string;passages:Passage[];coverage:string;through:number;expires:number};
export function digestTools(journal:()=>Journal,readText:(day:string)=>DayReadText) {
  const contexts=new Map<string,Context>();
  let generation=0;
  function reset() {generation++;contexts.clear();}
  function lookup(id:string,date?:string) {
    const ctx=contexts.get(id);
    if (!ctx || ctx.expires<Date.now() || (date && ctx.date!==date))
      throw new Error('Journal context expired or date changed. Start again with get_daily_digest_context.');
    return ctx;
  }
  async function prepare(date:string,includeScroll:boolean) {
    const {passages,scroll}=await journalPassages(date,readText,includeScroll);
    const covered=new Set(passages.map(p=>p.bookId));
    const missing=Object.keys(journal()[date]?.books || {}).filter(id=>!covered.has(id)).length;
    const titles=(n:number)=>n+(n===1?' title':' titles');
    const coverage=[titles(covered.size)+' with passages',missing?titles(missing)+' without passages':'',
      !scroll?'Scrolling excluded':scroll.entries.length?'Includes estimated scrolling':'No scrolling passages',
      scroll?.capped?'Scrolling limit reached':''].filter(Boolean).join(' · ');
    return {date,passages,coverage,through:0,expires:Date.now()+60*60*1000};
  }
  async function context({date,contextId,offset=0}:DigestContextInput,includeScroll:boolean) {
    const version=generation;
    const id=contextId || crypto.randomUUID();
    const ctx=contextId?lookup(id,date):await prepare(date ?? dayKey(),includeScroll);
    if (version!==generation) throw new Error('Permissions changed. Start the digest again.');
    if (offset>ctx.through) throw new Error('Use the previous nextOffset without skipping passages.');
    if (!contextId) {
      contexts.set(id,ctx);
      if (contexts.size>4) contexts.delete(contexts.keys().next().value!);
      window.setTimeout(()=>contexts.delete(id),60*60*1000);
    }
    const sources=[];
    let size=0;
    for (let i=offset;i<ctx.passages.length && sources.length<60;i++) {
      const p=ctx.passages[i];
      size+=p.text.length+p.title.length+p.chapter.length;
      if (sources.length && size>16000) break;
      sources.push({id:p.id,title:p.title,chapter:p.chapter,estimated:p.estimated,text:p.text});
    }
    const end=offset+sources.length;
    ctx.through=Math.max(ctx.through,end);
    return {date:ctx.date,contextId:id,coverage:ctx.coverage,sources,totalSources:ctx.passages.length,
      nextOffset:end<ctx.passages.length?end:null};
  }
  function references(contextId:string,date:string,ids:string[]) {
    const ctx=lookup(contextId,date);
    if (!ctx.passages.length || ctx.through!==ctx.passages.length)
      throw new Error('Retrieve all journal context pages before saving. The day must contain passages.');
    const refs:Digest['refs']={};
    for (const id of new Set(ids)) {
      const p=ctx.passages[Number(id.slice(1))-1];
      if (p?.id!==id) throw new Error('Unknown passage ID '+id);
      const {bookId,title,chapter,location,estimated}=p;
      refs[id]={bookId,title,chapter,location,estimated};
    }
    return {refs,passage:(id:string)=>ctx.passages[Number(id.slice(1))-1].text,valid:()=>contexts.get(contextId)===ctx && ctx.expires>Date.now()};
  }
  async function save(input:DigestInput,allowed:()=>boolean) {
    const {contextId,...body}=input;
    const ctx=lookup(contextId,body.date);
    const {refs}=references(contextId,body.date,sections.flatMap(k=>body[k]?.flatMap(row=>row.sources) || []));
    for (const row of body.readingSummaries) {
      if (row.sources.some(id=>refs[row.sources[0]].bookId!==refs[id].bookId))
        throw new Error('Use a separate summary for each title.');
    }
    const summarized=new Set(body.readingSummaries.map(r=>refs[r.sources[0]].bookId));
    if (ctx.passages.some(p=>!summarized.has(p.bookId))) throw new Error('Include one summary for every title with passages.');
    const existing=await transaction<Digest|undefined>(false,s=>s.get(contextId));
    if (!allowed() || !contexts.has(contextId)) throw new Error('Digest access changed. Try again.');
    if (existing) {
      const {id,saved,coverage,refs:prior,...previous}=existing;
      if (JSON.stringify(previous)!==JSON.stringify(body)) throw new Error('That context was saved. Request fresh context for another version.');
      return {saved:true,id,date:body.date};
    }
    const digest:Digest={...body,id:contextId,saved:Date.now(),refs,coverage:ctx.coverage};
    await transaction(true,s=>s.add(digest));
    digestChanges.dispatchEvent(new Event('change'));
    return {saved:true,id:contextId,date:body.date};
  }
  return {context,save,reset,references};
}
