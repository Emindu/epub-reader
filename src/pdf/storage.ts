// Shared by the viewer and background sync. Never substitute an empty
// snapshot on errors: the sync protocol would treat it as a mass deletion.
export function markStore<T>(mode:IDBTransactionMode,run:(store:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('read-pdf-annotations',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('marks',{keyPath:'id'}).createIndex('book','book');
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const db=req.result;
      let tx:IDBTransaction|undefined;
      try{
        tx=db.transaction('marks',mode);
        const result=run(tx.objectStore('marks'));
        tx.oncomplete=()=>resolve(result.result);
        tx.onabort=()=>reject(tx?.error||Error('PDF storage unavailable'));
      }catch(err){tx?.abort();reject(err);}
      finally{db.close();}
    };
  });
}
