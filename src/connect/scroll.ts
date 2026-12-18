import { dayKey, shiftDay, READ_TEXT_DAY_CAP } from '../journal';

type Snapshot = { bookId:string; title:string; chapter:string; text?:string; location?:string };
export type Entry = Snapshot & { text:string; at?:number };
type Log = { entries:Entry[]; chars:number; capped:boolean };
const sameSection=(a:Snapshot,b:Snapshot)=>a.bookId===b.bookId && a.chapter===b.chapter &&
  (!(a.location?.startsWith('pdf-page-')||b.location?.startsWith('pdf-page-')) || a.location===b.location);

// This log never enters the synced journal, library, or localStorage quota.
function transact(day:string, change?:(store:IDBObjectStore,log:Log)=>void):Promise<Log> {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('read-scroll-passages',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('days');
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const db=request.result;
      const tx=db.transaction('days',change?'readwrite':'readonly');
      const store=tx.objectStore('days');
      const get=store.get(day);
      let log:Log;
      get.onsuccess=()=>{
        log=get.result ?? {entries:[],chars:0,capped:false};
        change?.(store,log);
      };
      tx.oncomplete=()=>resolve(log);
      tx.onabort=()=>reject(tx.error);
      db.close();
    };
  });
}

const preference='read.journal.scrollDays';
export const scrollChanges=new EventTarget();
export function retention() {
  const value=Number(localStorage.getItem(preference) ?? 30);
  return [30,90,365,0].includes(value)?value:30;
}
const cutoff=()=>retention() ? shiftDay(dayKey(),1-retention()) : '';
export async function setRetention(days:number) {
  scrollChanges.dispatchEvent(new Event('purge'));
  localStorage.setItem(preference,String(days));
  await pruneScroll();
}
export async function scrollDates() {
  let keys:string[]=[];
  await transact(dayKey(),store=>{
    const req=store.getAllKeys();
    req.onsuccess=()=>{keys=req.result.map(String).filter(k=>k>=cutoff());};
  });
  return keys;
}
export function removeEntry(day:string,entry:Entry) {
  scrollChanges.dispatchEvent(new Event('purge'));
  return transact(day,(store,log)=>{
    const i=log.entries.findIndex(e=>sameSection(e,entry) && e.text===entry.text);
    if (i<0) return;
    log.entries.splice(i,1);
    log.chars-=entry.text.length;
    log.capped=false;
    if (log.entries.length) store.put(log,day);
    else store.delete(day);
  });
}
export function clearScroll(day?:string) {
  scrollChanges.dispatchEvent(new Event('purge'));
  return transact(day ?? dayKey(),store=>day ? store.delete(day) : store.clear());
}
const pruneScroll=()=>transact(dayKey(),store=>store.delete(IDBKeyRange.upperBound(cutoff(),true)));

export async function scrollDay(day:string):Promise<Log> {
  return day<cutoff() ? {entries:[],chars:0,capped:false} : transact(day);
}

export async function scrollPassages(day:string,title?:string) {
  const log=await scrollDay(day);
  return {capped:log.capped,text:log.entries.filter(e=>!title || e.title===title)
    .map(e=>[e.title,e.chapter,e.location?.startsWith('pdf-page-')?'Page '+e.location.slice(9):'',e.text].filter(Boolean).join('\n')).join('\n\n')};
}

// Find whole-word overlap between successive viewports, in either scroll direction.
function overlap(a:string,b:string) {
  if (a.includes(b)) return b;
  if (b.includes(a)) return a;
  function suffix(left:string,right:string) {
    const head=right.split(' ',1)[0];
    for (let i=left.indexOf(head); i>=0; i=left.indexOf(head,i+1)) {
      if (i && left[i-1]!==' ') continue;
      const tail=left.slice(i);
      if (tail.length>=12 && right.startsWith(tail+' ')) return tail;
    }
    return '';
  }
  return suffix(a,b) || suffix(b,a);
}

function record(day:string,entry:Entry,valid:()=>boolean) {
  return transact(day,(store,log)=>{
    if (!valid() || log.capped) return;
    const same=(e:Entry)=>sameSection(e,entry);
    if (log.entries.some(e=>same(e) && e.text.includes(entry.text))) return;
    const last=log.entries[log.entries.length-1];
    const shared=last && same(last) ? overlap(last.text.slice(-8000),entry.text) : '';
    const append=shared && last.text.endsWith(shared) && entry.text.startsWith(shared);
    const prepend=shared && last.text.startsWith(shared) && entry.text.endsWith(shared);
    const added=entry.text.length-(append || prepend ? shared.length:0);
    if (log.chars+added>READ_TEXT_DAY_CAP) log.capped=true;
    else {
      if (append) last.text+=entry.text.slice(shared.length);
      else if (prepend) {
        last.text=entry.text.slice(0,-shared.length)+last.text;
        last.location=entry.location;
      }
      else log.entries.push(entry);
      log.chars+=added;
    }
    store.put(log,day);
  });
}

export function installScrollCapture(
  position:()=>string|null, read:()=>Promise<Snapshot|null>, failure:()=>void,
) {
  let previous:Entry|undefined;
  let stamp='', epoch=0, busy=false, lastPruned=dayKey();
  let timer:number|undefined;
  function reset() {
    epoch++;
    stamp='';
    previous=undefined;
  }
  function current() {
    if (timer===undefined || document.hidden || !document.hasFocus() ||
        document.querySelector('dialog[open],.modal-backdrop:not([hidden])')) return null;
    return position();
  }
  async function sample() {
    if (busy) return;
    const key=current();
    if (!key) { reset(); return; }
    const day=dayKey();
    if (day!==lastPruned) {
      lastPruned=day;
      void pruneScroll().catch(failure);
    }
    const id=day+'|'+key;
    if (stamp===id && !previous) return;
    busy=true;
    const version=epoch;
    try {
      // Reuse a stationary viewport, measuring the DOM only after movement.
      const page=stamp===id ? previous : await read();
      if (version!==epoch || current()!==key || dayKey()!==day) return;
      if (!page?.text) { reset(); return; }
      const next={bookId:page.bookId,title:page.title,chapter:page.chapter,text:page.text,location:page.location,at:Date.now()};
      const shared=previous && stamp.startsWith(day+'|') && sameSection(previous,next) ? overlap(previous.text,next.text) : '';
      previous=stamp===id ? undefined : next;
      stamp=id;
      if (shared) await record(day,{...next,text:shared},()=>epoch===version).catch(failure);
    } catch {
      // EPUB frames may be transiently unavailable during a page turn.
      reset();
    } finally { busy=false; }
  }
  window.addEventListener('blur',reset);
  document.addEventListener('visibilitychange',reset);
  void pruneScroll().catch(failure);
  return (enabled:boolean)=>{
    reset();
    window.clearInterval(timer);
    timer=enabled ? window.setInterval(sample,1500) : undefined;
  };
}
