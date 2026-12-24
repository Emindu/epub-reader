import {measure} from './usage.mjs';
import {gzipSync,gunzipSync} from 'node:zlib';
import {initializeApp} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {getFirestore,FieldPath} from 'firebase-admin/firestore';
import {getStorage} from 'firebase-admin/storage';
import {createApp} from './app.mjs';
import {digest} from './auth.mjs';

const {ISSUER,ALLOWED_UIDS,GRANTS_BUCKET,BOOKS_BUCKET,FIREBASE_API_KEY,PORT}=process.env;
if(!ISSUER||new URL(ISSUER).origin!==ISSUER||!ISSUER.startsWith('https://')||
   !GRANTS_BUCKET||!BOOKS_BUCKET||GRANTS_BUCKET===BOOKS_BUCKET||!FIREBASE_API_KEY)throw Error('Missing service configuration');
const allowed=new Set((ALLOWED_UIDS||'').split(',').map(x=>x.trim()).filter(Boolean));
if(!allowed.size)throw Error('Missing account allowlist');
const firebase=initializeApp();
const store=getFirestore();
const items=uid=>store.collection('users').doc(uid).collection('items');
const bucket=getStorage().bucket(GRANTS_BUCKET);
const books=getStorage().bucket(BOOKS_BUCKET);
function reviewBucket(){
  const name=process.env.REVIEWS_BUCKET;
  if(!name||name===BOOKS_BUCKET||name===GRANTS_BUCKET)throw Error('Configure a private reviews bucket');
  return getStorage().bucket(name);
}
const reviews={
  async read(uid){
    const file=reviewBucket().file(digest(uid)+'.json');
    let meta;
    try{[meta]=await file.getMetadata();}
    catch(e){if(e.code===404)return {generation:0,cards:[]};throw e;}
    const [data]=await reviewBucket().file(file.name,{generation:meta.generation}).download();
    return {generation:meta.generation,cards:JSON.parse(data.toString()).cards};
  },
  async write(uid,generation,cards){
    await reviewBucket().file(digest(uid)+'.json').save(JSON.stringify({cards}),{
      resumable:false,preconditionOpts:{ifGenerationMatch:generation}});
  }
};
const name=process.env.SEMANTIC_BUCKET;
const indexBucket=name&&![GRANTS_BUCKET,BOOKS_BUCKET,process.env.REVIEWS_BUCKET].includes(name)?getStorage().bucket(name):null;
const indexFile=uid=>indexBucket.file('minilm-v1/'+digest(uid)+'.gz');
const db={
  semantic:indexBucket&&{
    async generation(uid){
      try{return (await indexFile(uid).getMetadata())[0].generation;}
      catch(e){if(e.code===404)return 0;throw e;}
    },
    probe:()=>indexBucket.file('health/probe').exists(),
    async read(uid){
      const file=indexFile(uid);
      let meta;
      try{[meta]=await file.getMetadata();}
      catch(e){if(e.code===404)return {generation:0};throw e;}
      const [bytes]=await indexBucket.file(file.name,{generation:meta.generation}).download();
      return {generation:meta.generation,index:JSON.parse(gunzipSync(bytes,{maxOutputLength:192*1024*1024}).toString())};
    },
    async write(uid,generation,index){
      const data=gzipSync(JSON.stringify(index),{level:1});
      await indexFile(uid).save(data,{resumable:false,preconditionOpts:{ifGenerationMatch:generation}});
    },
    async erase(uid,generation){
      await indexFile(uid).delete({ifGenerationMatch:generation,ignoreNotFound:true});
    }
  },
  async revision(uid){
    return (await store.collection('users').doc(uid).get()).get('seq')??0;
  },
  async changes(uid,since){
    const rows=await items(uid).where('seq','>',since).orderBy('seq')
      .select('kind','updatedAt','deleted','seq').limit(1001).get();
    return rows.docs.map(d=>({...d.data(),id:d.id}));
  },
  async catalog(uid){
    const result=await items(uid).where('kind','in',['book','highlight','bookmark','vocab','readtext'])
      .select('kind','updatedAt','deleted').limit(10000).get();
    return result.docs.map(d=>({...d.data(),id:d.id}));
  },
  async file(uid,key){
    const file=books.file('users/'+uid+'/books/'+digest(key));
    const [meta]=await file.getMetadata();
    if(Number(meta.size)>64*1024*1024)throw Error('Book too large');
    return (await books.file(file.name,{generation:meta.generation}).download())[0];
  },
  async evidence(uid,cursor,count){
    let query=items(uid).where('kind','in',['readtext','highlight','bookmark','vocab']).orderBy(FieldPath.documentId());
    if(cursor)query=query.startAfter(cursor);
    return (await query.limit(count).get()).docs.map(d=>({...d.data(),id:d.id}));
  },
  async titles(uid,ids){
    const titles=new Map();
    for(let i=0;i<ids.length;i+=100){
      const docs=await store.getAll(...ids.slice(i,i+100).map(id=>items(uid).doc(id)),{fieldMask:['deleted','data.title','updatedAt']});
      for(const d of docs)titles.set(d.id,d.data());
    }
    return titles;
  },
  async get(uid,id){return (await items(uid).doc(id).get()).data();},
  async list(uid,filter,cursor,count){
    const collection=items(uid);
    let query;
    if(filter.day){
      query=collection.where('key','>=',filter.day).where('key','<',(filter.through||filter.day)+'~').orderBy('key');
    }else if(filter.kind)query=collection.where('kind','==',filter.kind);
    else query=collection.where('book','==',filter.book);
    query=query.orderBy(FieldPath.documentId());
    if(cursor){
      const after=await collection.doc(cursor).get();
      if(!after.exists)throw Error('Invalid cursor');
      query=query.startAfter(after);
    }
    return (await query.limit(count).get()).docs.map(d=>d.data());
  },
  async asset(uid,key){
    const file=books.file('users/'+uid+'/books/'+digest(key));
    const [meta]=await file.getMetadata();
    if(Number(meta.size)>16*1024*1024)throw Error('Attachment too large');
    const [bytes]=await books.file(file.name,{generation:meta.generation}).download();
    return bytes;
  }
};
// Random opaque tokens are never stored. A successful delete is required
// to redeem a code or rotate a refresh token across Cloud Run instances.
const grants={
  async list(prefix){
    const [files]=await bucket.getFiles({prefix,maxResults:12,autoPaginate:false});
    return files.map(f=>f.name);
  },
  async put(key,data){
    await bucket.file(key).save(JSON.stringify(data),{resumable:false,preconditionOpts:{ifGenerationMatch:0}});
  },
  async get(key){
    try{return JSON.parse((await bucket.file(key).download())[0].toString());}
    catch(err){if(err.code!==404)throw err;}
  },
  async remove(key){
    try{await bucket.file(key).delete();return true;}
    catch(err){if(err.code!==404)throw err;return false;}
  }
};
createApp({issuer:ISSUER,apiKey:FIREBASE_API_KEY,allowed,db,grants,reviews,
  usage:process.env.USAGE_PROJECT?async()=>measure(process.env.USAGE_PROJECT,
    (await firebase.options.credential.getAccessToken()).access_token):undefined,
  verify:token=>getAuth().verifyIdToken(token)}).listen(Number(PORT)||8080);
