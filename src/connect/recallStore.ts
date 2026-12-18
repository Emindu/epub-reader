import type {RecallInput} from '../../mcp-server/schema.ts';
import type {Digest} from './digests';
import {updateProgress,type Progress,type Rating} from './review';

export type Deck=RecallInput & {
  saved:number;
  refs:Digest['refs'];
  progress:Progress[];
};
export const deckChanges=new EventTarget();

function transaction<T>(write:boolean,run:(store:IDBObjectStore,done:(result:T)=>void,fail:(message:string)=>void)=>void):Promise<T> {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('read-journal-recall',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('decks',{keyPath:'contextId'});
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const db=request.result;
      const tx=db.transaction('decks',write?'readwrite':'readonly');
      let value:T;
      tx.oncomplete=()=>resolve(value);
      tx.onabort=()=>reject(tx.error);
      const fail=(message:string)=>{reject(new Error(message));tx.abort();};
      run(tx.objectStore('decks'),result=>{value=result;},fail);
      db.close();
    };
  });
}

export function listDecks() {
  return transaction<Deck[]>(false,(store,done)=>{
    const request=store.getAll();
    request.onsuccess=()=>done(request.result.sort((a:Deck,b:Deck)=>b.saved-a.saved));
  });
}

export async function saveDeck(input:RecallInput,refs:Digest['refs'],allowed:()=>boolean) {
  const created=await transaction<boolean>(true,(store,done,fail)=>{
    const request=store.get(input.contextId);
    request.onsuccess=()=>{
      if (!allowed()) return fail('Recall access changed. Retrieve the journal context again.');
      const existing:Deck|undefined=request.result;
      if (existing) {
        if (existing.title!==input.title || JSON.stringify(existing.cards)!==JSON.stringify(input.cards))
          return fail('A deck already uses this context. Request fresh context to create another deck.');
        return done(false);
      }
      const saved=Date.now();
      const deck:Deck={...input,refs,saved,progress:input.cards.map(()=>({step:0,due:saved,reviews:[]}))};
      store.add(deck);
      done(true);
    };
  });
  if (created) deckChanges.dispatchEvent(new Event('change'));
  return {saved:true,id:input.contextId,date:input.date,cards:input.cards.length};
}

export function grade(deck:Deck,index:number,rating:Rating) {
  return transaction<Progress>(true,(store,done,fail)=>{
    const request=store.get(deck.contextId);
    request.onsuccess=()=>{
      const latest:Deck|undefined=request.result;
      const now=Date.now();
      if (!latest || latest.saved!==deck.saved || latest.progress[index].due>now ||
          latest.progress[index].reviews.length!==deck.progress[index].reviews.length)
        return fail('This card changed. Reopen Recall to refresh.');
      const progress=updateProgress(latest.progress[index],rating,now);
      latest.progress[index]=progress;
      store.put(latest);
      done(progress);
    };
  });
}

export async function deleteDeck(id:string) {
  await transaction<void>(true,(store,done)=>{
    store.delete(id);
    done();
  });
  deckChanges.dispatchEvent(new Event('change'));
}
