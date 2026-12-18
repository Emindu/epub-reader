export const modes={read:'Reading',listen:'Listening',focus:'Focus'};
export type Mode=keyof typeof modes;
export type Position={bookId:string;title:string;chapter:string;location:string;progress:number};
export type Session=Position & {id:string;day:string;mode:Mode;start:number;end:number;seconds:number;
  startProgress:number;startLocation:string;chapters:string[]};

let database:Promise<IDBDatabase>|undefined;
function open() {
  if (!database) database=new Promise<IDBDatabase>((resolve,reject)=>{
    const req=indexedDB.open('read-desktop-sessions',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('sessions',{keyPath:'id'}).createIndex('day','day');
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
  return database;
}
async function save(session:Session) {
  const db=await open();
  return new Promise<void>((resolve,reject)=>{
    const tx=db.transaction('sessions','readwrite');
    tx.objectStore('sessions').put(session);
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(tx.error);
  });
}
export async function sessions(day?:string) {
  const db=await open();
  return new Promise<Session[]>((resolve,reject)=>{
    const req=db.transaction('sessions').objectStore('sessions').index('day').getAll(day);
    req.onsuccess=()=>resolve(req.result.sort((a:Session,b:Session)=>a.start-b.start));
    req.onerror=()=>reject(req.error);
  });
}

export function tracker(notify:(s:string)=>void) {
  let active:Session|undefined;
  let start:Position|undefined;
  let warned=false;
  function boundary(position?:Position) {
    active=undefined;
    start=position;
  }
  function tick(day:string,position:Position,mode:Mode,ms:number,end:number) {
    if (ms<=0) return;
    if (!active || active.day!==day || active.mode!==mode || active.bookId!==position.bookId || end-active.end>16000) {
      const initial=start?.bookId===position.bookId?start:position;
      active={...position,id:crypto.randomUUID(),day,mode,start:end-ms,end,seconds:0,
        startProgress:initial.progress,startLocation:initial.location,chapters:[]};
      start=undefined;
    }
    if (position.chapter && !active.chapters.includes(position.chapter)) active.chapters.push(position.chapter);
    active={...active,...position,end,seconds:active.seconds+ms/1000};
    void save(active).catch(()=>{
      if (!warned) notify('Session storage unavailable. Daily totals are still recorded.');
      warned=true;
    });
  }
  return {tick,boundary};
}
