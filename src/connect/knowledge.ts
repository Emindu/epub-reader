import {conceptKey,type KnowledgeInput} from '../../mcp-server/schema.ts';
import type {Digest} from './digests';

export type KnowledgeMap=KnowledgeInput & {saved:number;refs:Digest['refs'];hashes:Record<string,string>;notes:Record<string,string>};
export const knowledgeChanges=new EventTarget();

// Store a fingerprint instead of retaining another copy of the original passage.
export async function fingerprint(text:string) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function access<T>(write:boolean,run:(store:IDBObjectStore,done:(value:T)=>void,fail:(reason:string)=>void)=>void) {
  return new Promise<T>((resolve,reject)=>{
    const open=indexedDB.open('read-journal-knowledge',2);
    open.onupgradeneeded=()=>{
      const store=open.result.objectStoreNames.contains('maps')?open.transaction!.objectStore('maps'):
        open.result.createObjectStore('maps',{keyPath:'contextId'});
      store.createIndex('date','date');
    };
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result;
      const tx=db.transaction('maps',write?'readwrite':'readonly');
      let value:T;
      tx.oncomplete=()=>resolve(value);
      tx.onabort=()=>reject(tx.error);
      run(tx.objectStore('maps'),result=>{value=result;},reason=>{reject(new Error(reason));tx.abort();});
      db.close();
    };
  });
}
export function knowledgeDates() {
  return access<string[]>(false,(store,done)=>{
    const dates:string[]=[];
    const query=store.index('date').openKeyCursor(null,'nextunique');
    query.onsuccess=()=>{
      const cursor=query.result;
      if (!cursor) return done(dates);
      dates.push(String(cursor.key));
      cursor.continue();
    };
  });
}
export function listKnowledge() {
  return access<KnowledgeMap[]>(false,(store,done)=>{
    const query=store.getAll();
    query.onsuccess=()=>done(query.result.sort((a:KnowledgeMap,b:KnowledgeMap)=>b.date.localeCompare(a.date)||b.saved-a.saved));
  });
}
export async function saveKnowledge(input:KnowledgeInput,refs:Digest['refs'],passage:(id:string)=>string,allowed:()=>boolean) {
  const hashes=Object.fromEntries(await Promise.all(Object.keys(refs).map(async id=>[id,await fingerprint(passage(id))])));
  const added=await access<boolean>(true,(store,done,fail)=>{
    const query=store.get(input.contextId);
    query.onsuccess=()=>{
      if (!allowed()) return fail('Journal access changed. Retrieve fresh context.');
      const existing:KnowledgeMap=query.result;
      if (existing) {
        if (existing.title!==input.title || JSON.stringify(existing.concepts)!==JSON.stringify(input.concepts)
            || JSON.stringify(existing.links)!==JSON.stringify(input.links))
          return fail('Request a fresh context to create a separate map.');
        return done(false);
      }
      store.add({...input,refs,hashes,saved:Date.now(),notes:{}});
      done(true);
    };
  });
  if (added) knowledgeChanges.dispatchEvent(new Event('change'));
  return {saved:true,id:input.contextId,date:input.date,concepts:input.concepts.length};
}

export async function editKnowledge(map:KnowledgeMap,note?:{id:string;text:string}) {
  await access<void>(true,(store,done,fail)=>{
    const query=store.get(map.contextId);
    query.onsuccess=()=>{
      const current:KnowledgeMap=query.result;
      if (!current || current.saved!==map.saved) return fail('Map no longer available.');
      if (note) {
        current.notes={...current.notes,[note.id]:note.text};
        store.put(current);
      } else store.delete(map.contextId);
      done();
    };
  });
  if (note) map.notes={...map.notes,[note.id]:note.text};
  else knowledgeChanges.dispatchEvent(new Event('change'));
}

type Occurrence={map:KnowledgeMap;concept:KnowledgeInput['concepts'][number]};
type Vertex={label:string;entries:Occurrence[];books:Set<string>;edges:{other:string;relation:string;outgoing:boolean;date:string;cross:boolean}[]};
export function graph(maps:KnowledgeMap[]) {
  const vertices=new Map<string,Vertex>();
  for (const map of maps) {
    const keys=new Map<string,string>();
    const titles=new Map<string,string[]>();
    for (const concept of map.concepts) {
      const key=conceptKey(concept.label);
      keys.set(concept.id,key);
      titles.set(key,concept.sources.map(id=>map.refs[id].bookId));
      const v:Vertex=vertices.get(key) ?? {label:concept.label,entries:[],books:new Set(),edges:[]};
      v.entries.push({map,concept});
      for (const id of concept.sources) v.books.add(map.refs[id].bookId);
      vertices.set(key,v);
    }
    for (const link of map.links) {
      const from=keys.get(link.from)!,to=keys.get(link.to)!;
      const cross=new Set([...titles.get(from)!,...titles.get(to)!]).size>1;
      vertices.get(from)!.edges.push({other:to,relation:link.relation,outgoing:true,date:map.date,cross});
      vertices.get(to)!.edges.push({other:from,relation:link.relation,outgoing:false,date:map.date,cross});
    }
  }
  return vertices;
}
