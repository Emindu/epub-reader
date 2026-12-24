import { randomBytes } from 'node:crypto';
import {hashToken} from './opds.mjs';

const idFor=(kind,book,key='')=>hashToken(kind+'|'+book+'|'+key);
const active=(row,kind)=>row?.kind===kind&&!row.deleted;

export async function manageKindle(store,files,uid,body){
  if(body?.action==='pair'){
    const token=randomBytes(32).toString('base64url');
    const expiresAt=Date.now()+90*86400000;
    await store.kindle(uid,s=>({...s,hash:hashToken(token),expiresAt}));
    return {credential:Buffer.from(uid).toString('base64url')+'.'+token,expiresAt};
  }
  if(body?.action==='revoke'){
    await store.kindle(uid,s=>({queue:s.queue||[]}));
    return {revoked:true};
  }
  if(body?.action==='send'&&typeof body.book==='string'&&body.book.length<=600){
    const id=idFor('book','*',body.book);
    const row=await store.item(uid,id);
    if(!active(row,'book')||!await files.exists(uid,body.book))return {error:'Wait for the book file to finish syncing, then retry.'};
    await store.kindle(uid,s=>({...s,queue:[id,...(s.queue||[]).filter(x=>x!==id)].slice(0,100)}));
    return {queued:true};
  }
  return {error:'Unknown Kindle action'};
}

// Separate credentials: OPDS passwords cannot update a library.
export async function deviceUser(store,authorization,allowed){
  const match=/^ReadDevice ([\w-]{1,180})\.([\w-]{43})$/.exec(authorization);
  if(!match)return;
  const uid=Buffer.from(match[1],'base64url').toString();
  if(!uid||uid.includes('/')||uid==='.'||uid==='..'||(allowed&&!allowed.has(uid)))return;
  const s=await store.kindle(uid);
  if(s.expiresAt>Date.now()&&hashToken(match[2])===s.hash)return uid;
}

export async function exchange(store,uid,body){
  if(!/^[a-f0-9]{64}$/.test(body?.id||'')||typeof body.id!=='string')return {error:'Invalid book'};
  const row=await store.item(uid,body.id);
  if(!active(row,'book'))return {error:'Book not found'};
  const book=row.key;
  const id=idFor('progress',book);
  const current=await store.item(uid,id);
  const previous=active(current,'progress')?current.data:null;
  if(body.action==='pull')return {progress:previous?.progress??null,page:Number(previous?.lastCfi?.match?.(/^pdf-page-(\d+)$/)?.[1])||null};
  if(body.action!=='push')return {error:'Invalid action'};
  const now=Date.now(),items=[];
  if(body.progress!==undefined){
    const progress=body.progress;
    if(!Number.isFinite(progress)||progress<0||progress>1)return {error:'Invalid progress'};
    let lastCfi=null;
    if(row.data.format==='pdf'){
      if(!Number.isInteger(body.page)||body.page<1||body.page>1000000)return {error:'Invalid page'};
      lastCfi='pdf-page-'+body.page;
    }else if(row.data.format!=='epub')lastCfi='scroll-'+progress.toFixed(4);
    items.push({id,kind:'progress',key:'',book,updatedAt:now,data:{lastCfi,progress,finishedAt:previous?.finishedAt??null}});
  }
  if(body.highlights!==undefined){
    if(!Array.isArray(body.highlights)||body.highlights.length>50)return {error:'Invalid highlights'};
    const seen=new Set();
    for(const h of body.highlights){
      if(!h||typeof h.text!=='string'||!h.text.trim()||h.text.length>12000||
        !Number.isSafeInteger(h.createdAt)||h.createdAt<1||h.createdAt>now+86400000||
        typeof h.anchor!=='string'||h.anchor.length>1024)return {error:'Invalid highlight'};
      const key='koreader:'+hashToken(JSON.stringify([h.anchor,h.createdAt,h.text]));
      if(seen.has(key))continue;
      seen.add(key);
      const note=typeof h.note==='string'?h.note.slice(0,4000):'';
      const chapter='KOReader'+(typeof h.chapter==='string'&&h.chapter?' · '+h.chapter.slice(0,250):'');
      // Use the annotation time, not transfer time. Re-imports cannot revive a deleted highlight.
      items.push({id:idFor('highlight',book,key),kind:'highlight',book,key,updatedAt:Math.min(h.createdAt,now),
        data:{cfi:key,text:h.text,color:'yellow',chapter,createdAt:h.createdAt,note}});
    }
  }
  if(!items.length)return {error:'Nothing to sync'};
  const {results}=await store.push(uid,items);
  if(results.some(r=>r.id===id&&r.status!=='ok'))return {error:'A newer position exists. Check device clocks and retry.'};
  return {accepted:results.filter(r=>r.status==='ok').length};
}
