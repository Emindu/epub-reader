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
initializeApp();
const store=getFirestore();
const items=uid=>store.collection('users').doc(uid).collection('items');
const bucket=getStorage().bucket(GRANTS_BUCKET);
const books=getStorage().bucket(BOOKS_BUCKET);
const db={
  async get(uid,id){return (await items(uid).doc(id).get()).data();},
  async list(uid,filter,cursor,count){
    const collection=items(uid);
    let query;
    if(filter.day){
      query=collection.where('key','>=',filter.day).where('key','<',filter.day+'~').orderBy('key');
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
createApp({issuer:ISSUER,apiKey:FIREBASE_API_KEY,allowed,db,grants,
  verify:token=>getAuth().verifyIdToken(token)}).listen(Number(PORT)||8080);
