import { randomBytes } from 'node:crypto';
import {hashToken,fileStem,disposition} from './opds.mjs';
import {articleEpub} from './article-epub.mjs';
import {fetchPublicImage,imageType} from './epub.mjs';
import {documentToEpub,MADE_INTO_EPUB} from './lesson-epub.mjs';
import {dailyEdition,techForWeb,cleanNewsChoices} from './daily.mjs';

const ID_RE=/^[a-f0-9]{64}$/;
const MARK_RE=/^[a-f0-9]{64}$/;
const idFor=(kind,book,key='')=>hashToken(kind+'|'+book+'|'+key);
const active=(row,kind)=>row?.kind===kind&&!row.deleted;
const article=d=>!!d.sourceUrl&&['md','txt'].includes(d.format);
const TYPES={epub:['epub','application/epub+zip'],pdf:['pdf','application/pdf'],txt:['txt','text/plain'],md:['md','text/markdown'],html:['html','text/html']};
const DAY_RE=/^\d{4}-\d{2}-\d{2}$/;
const CATEGORY_RE=/^[a-f0-9]{16,64}$/;
const MAX_CATEGORIES=200;
const fullRequired=feature=>({status:403,error:`Full pairing is required for ${feature}. Re-pair with full access enabled.`});

export async function manageKindle(store,files,uid,body){
  if(body?.action==='pair'){
    const token=randomBytes(32).toString('base64url');
    const expiresAt=Date.now()+90*86400000;
    const scope=body?.fullAccess===true?'full':'core';
    await store.kindle(uid,s=>({...s,hash:hashToken(token),expiresAt,scope}));
    return {credential:Buffer.from(uid).toString('base64url')+'.'+token,expiresAt,scope};
  }
  if(body?.action==='revoke'){
    // The news choices and past editions belong to the account, not to the pairing.
    await store.kindle(uid,s=>({queue:s.queue||[],...(s.news&&{news:s.news}),...(s.daily&&{daily:s.daily})}));
    return {revoked:true};
  }
  if(body?.action==='send'&&typeof body.book==='string'&&body.book.length<=600){
    const id=idFor('book','*',body.book);
    const row=await store.item(uid,id);
    if(!active(row,'book')||!await files.exists(uid,body.book))return {error:'Wait for the book file to finish syncing, then retry.'};
    await store.kindle(uid,s=>({...s,queue:[id,...(s.queue||[]).filter(x=>x!==id)].slice(0,100)}));
    return {queued:true};
  }
  if(body?.action==='news'){
    const news=cleanNewsChoices(body);
    if(!news)return {error:'Invalid news sources'};
    await store.kindle(uid,s=>({...s,news}));
    return {saved:true};
  }
  if(body?.action==='tech')return techForWeb(store,files,uid,body);
  if(body?.action==='status')return kindleOverview(store,uid,body);
  return {error:'Unknown Kindle action'};
}

// What the device last said about itself, kept beside its pairing record. Every field
// is optional: KOReader cannot report all of them on every device.
function cleanStatus(raw){
  const s=raw&&typeof raw==='object'?raw:{};
  const whole=(value,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(value)&&value>=0&&value<=max?value:null;
  const text=value=>typeof value==='string'&&value?value.slice(0,60):null;
  return {
    battery:whole(s.battery,100),charging:s.charging===true,charged:s.charged===true,
    freeBytes:whole(s.freeBytes),totalBytes:whole(s.totalBytes),
    model:text(s.model),version:text(s.version),
    book:typeof s.book==='string'&&ID_RE.test(s.book)?s.book:null,page:whole(s.page),pages:whole(s.pages),
    downloads:whole(s.downloads),blocked:whole(s.blocked),
    device:typeof s.device==='string'&&/^[a-f0-9]{16}$/.test(s.device)?s.device:null,
  };
}

// Status is a courtesy beside the real request, so it never fails one.
async function recordStatus(store,uid,raw){
  const status={...cleanStatus(raw),at:Date.now()};
  // A pairing revoked in the meantime must stay empty.
  try{await store.kindle(uid,s=>s.hash?{...s,status}:s);}
  catch(err){console.error('kindle status not saved',err?.code||'store_error');}
}

// The Kindle page in the web app. Reads single records only, never the whole library.
async function kindleOverview(store,uid,body){
  const day=typeof body.day==='string'&&DAY_RE.test(body.day)?Date.parse(body.day+'T00:00:00Z'):NaN;
  if(!Number.isFinite(day))return {error:'Invalid day'};
  const state=await store.kindle(uid),status=state.status||null,queue=Array.isArray(state.queue)?state.queue:[];
  const days=Array.from({length:7},(_,n)=>new Date(day-n*86400000).toISOString().slice(0,10));
  const [book,waiting,journals]=await Promise.all([
    status?.book?store.item(uid,status.book):null,
    Promise.all(queue.slice(0,5).map(id=>store.item(uid,id))),
    status?.device?Promise.all(days.map(d=>store.item(uid,idFor('journal','*',d+'|koreader-'+status.device)))):[],
  ]);
  const position=active(book,'book')?await store.item(uid,idFor('progress',book.key)):null;
  const seconds=journals.map(row=>active(row,'journal')
    ?Object.values(row.data?.books||{}).reduce((sum,b)=>sum+(Number(b?.seconds)||0),0):0);
  const {device:_,book:__,...shown}=status||{};
  const title=row=>String(row.data?.title||'Untitled').slice(0,500);
  return {
    paired:!!state.hash,scope:state.scope==='full'?'full':'core',expiresAt:state.expiresAt??null,
    status:status&&shown,
    book:active(book,'book')?{key:book.key,title:title(book),author:String(book.data?.author||'').slice(0,300),
      progress:active(position,'progress')&&typeof position.data?.progress==='number'?position.data.progress:null,
      finished:active(position,'progress')&&!!position.data?.finishedAt}:null,
    inbox:{count:queue.length,titles:waiting.filter(row=>active(row,'book')).map(title)},
    reading:status?.device?{today:seconds[0],week:seconds.reduce((a,b)=>a+b,0)}:null,
  };
}

// OPDS passwords and ReadDevice credentials remain separate. Missing scopes are
// deliberately core: credentials issued before scopes existed gain no new access.
export async function deviceAccess(store,authorization,allowed){
  const match=/^ReadDevice ([\w-]{1,180})\.([\w-]{43})$/.exec(authorization);
  if(!match)return;
  const uid=Buffer.from(match[1],'base64url').toString();
  if(!uid||uid.includes('/')||uid==='.'||uid==='..'||(allowed&&!allowed.has(uid)))return;
  const s=await store.kindle(uid);
  if(s.expiresAt>Date.now()&&hashToken(match[2])===s.hash)
    return {uid,scope:s.scope==='full'?'full':'core'};
}

export async function deviceUser(store,authorization,allowed){
  const access=await deviceAccess(store,authorization,allowed);
  return access?.uid;
}

async function ownedBook(store,uid,id){
  if(typeof id!=='string'||!ID_RE.test(id))return;
  const row=await store.item(uid,id);
  return active(row,'book')?row:null;
}

const progressView=row=>{
  const data=row?.data||{};
  return {
    progress:typeof data.progress==='number'?data.progress:null,
    page:Number(data.lastCfi?.match?.(/^pdf-page-(\d+)$/)?.[1])||null,
    location:typeof data.koreaderPosition==='string'?data.koreaderPosition:null,
    updatedAt:row?.updatedAt||0,
    finishedAt:data.finishedAt??null,
    device:typeof data.device==='string'?data.device:null,
  };
};

const highlightView=row=>({
  markId:row.key.slice('koreader:'.length),
  key:row.key,
  updatedAt:row.updatedAt,
  deleted:row.deleted===true,
  data:row.deleted?null:row.data,
});

/* Categories are the user's own names for groups of documents, shared with the apps:
     category  book '*', key = its id       { name, removed? }
     filing    book = the document's key    { categories: [ids] }
   A removed category stays as a marker, so filings that still mention it are ignored. */
async function readCategories(store,uid){
  const [names,filings]=await Promise.all([store.liveKind(uid,'category',1000),store.liveKind(uid,'filing',5000)]);
  const list=names.filter(row=>CATEGORY_RE.test(row.key)&&!row.data?.removed&&typeof row.data?.name==='string'&&row.data.name.trim())
    .map(row=>({id:row.key,name:row.data.name.trim().slice(0,60)}))
    .sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:'base'})).slice(0,MAX_CATEGORIES);
  const known=new Set(list.map(c=>c.id));
  const byBook=new Map(filings.map(row=>[row.book,(Array.isArray(row.data?.categories)?row.data.categories:[]).filter(id=>known.has(id))]));
  return {list,of:book=>byBook.get(book.key)||[]};
}

function bookRow(book,progress,queued,categories){
  const d=book.data||{},convert=article(d)||(MADE_INTO_EPUB.has(d.format)&&d.format!=='html');
  return {
    id:book.id,title:String(d.title||'Untitled').slice(0,500),author:String(d.author||'').slice(0,300),
    format:d.format,article:article(d),sourceUrl:typeof d.sourceUrl==='string',extension:convert?'epub':(TYPES[d.format]||TYPES.epub)[0],
    addedAt:Number(d.addedAt)||book.updatedAt,updatedAt:book.updatedAt,queued,
    progress:progress?progressView(progress):null,categories,
  };
}

// The dashboard carries only 100 books, so a larger category is read on its own.
async function categoryBooks(store,files,uid,id){
  if(id!=='none'&&(typeof id!=='string'||!CATEGORY_RE.test(id)))return {status:400,error:'Invalid category'};
  const [page,positions,state,categories]=await Promise.all([
    store.listBooksDevice(uid,500),store.listProgressDevice(uid,500),store.kindle(uid),readCategories(store,uid)]);
  if(id!=='none'&&!categories.list.some(c=>c.id===id))return {status:404,error:'This category no longer exists.'};
  const byBook=new Map(positions.map(p=>[p.book,p])),queued=new Set(Array.isArray(state.queue)?state.queue:[]);
  const inside=page.items.filter(book=>{const of=categories.of(book);return id==='none'?!of.length:of.includes(id);});
  const chosen=inside.slice(0,200),available=await Promise.all(chosen.map(book=>files.exists(uid,book.key)));
  return {books:chosen.filter((_,n)=>available[n]).map(book=>bookRow(book,byBook.get(book.key),queued.has(book.id),categories.of(book))),
    limited:page.more||inside.length>chosen.length};
}

// The Kindle makes the id itself, so a category can be made and used while offline.
async function createCategory(store,uid,body){
  const name=typeof body.name==='string'?body.name.replace(/\s+/g,' ').trim():'';
  if(typeof body.category!=='string'||!CATEGORY_RE.test(body.category)||!name||name.length>60)return {status:400,error:'Invalid category'};
  const id=idFor('category','*',body.category),stored=await store.item(uid,id);
  // A repeated send must not undo a later rename or removal.
  if(stored)return {accepted:0};
  if((await readCategories(store,uid)).list.length>=MAX_CATEGORIES)return {status:400,error:'There are too many categories.'};
  const {results}=await store.push(uid,[{id,kind:'category',book:'*',key:body.category,updatedAt:Date.now(),data:{name}}]);
  return {accepted:results[0].status==='ok'?1:0};
}

// Only what was ticked or unticked is sent, so an old offline change leaves the rest alone.
async function fileBook(store,uid,book,body){
  const changes=body.changes&&typeof body.changes==='object'&&!Array.isArray(body.changes)?Object.entries(body.changes):[];
  if(!changes.length||changes.length>MAX_CATEGORIES||!changes.every(([id,on])=>CATEGORY_RE.test(id)&&typeof on==='boolean'))return {status:400,error:'Invalid category change'};
  const id=idFor('filing',book.key),stored=await store.item(uid,id);
  const before=active(stored,'filing')&&Array.isArray(stored.data?.categories)?stored.data.categories:[];
  const next=new Set(before);
  for(const [category,on] of changes)if(on)next.add(category);else next.delete(category);
  const categories=[...next].sort();
  if(categories.length>MAX_CATEGORIES)return {status:400,error:'This document is in too many categories.'};
  if(categories.join()===[...before].sort().join())return {accepted:0};
  const {results}=await store.push(uid,[{id,kind:'filing',book:book.key,key:'',updatedAt:Math.max(Date.now(),(stored?.updatedAt||0)+1),data:{categories}}]);
  if(results[0].status!=='ok')return {status:503,error:'The categories changed at the same moment; this will be sent again.'};
  return {accepted:1};
}

async function dashboard(store,files,uid,body){
  const day=typeof body.day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(body.day)?body.day:null;
  const since=Number(body.since),until=Number(body.until);
  if(!day||!Number.isSafeInteger(since)||!Number.isSafeInteger(until)||since<=0||until<=since||until-since>36*3600000){
    return {status:400,error:'Invalid dashboard day'};
  }
  // Every recurring device-dashboard read is bounded. OPDS retains its original
  // complete-library behavior as the manual fallback.
  const [page,positions,state,highlights,journals,categories]=await Promise.all([
    store.listBooksDevice(uid,500),store.listProgressDevice(uid,500),store.kindle(uid),
    store.recentKindPage(uid,'highlight',since,1000),store.recentKindPage(uid,'journal',since,1000),
    readCategories(store,uid),
  ]);
  const byBook=new Map(positions.map(p=>[p.book,p]));
  const queue=Array.isArray(state.queue)?state.queue:[];
  const queued=new Set(queue);
  // Opened, not at the end and not marked finished, as on the web home page. A page
  // position is saved on opening, so a book still at 0% counts too.
  const reading=book=>{
    const p=byBook.get(book.key)?.data;
    return !!p&&!p.finishedAt&&!(p.progress>=1);
  };
  const usedAt=book=>Math.max(byBook.get(book.key)?.updatedAt||0,Number(book.data?.addedAt)||book.updatedAt);
  // The Kindle gets 100 books: the queue and unfinished books first, then the latest.
  const rank=book=>queued.has(book.id)?0:reading(book)?1:2;
  const candidates=page.items.sort((a,b)=>rank(a)-rank(b)||usedAt(b)-usedAt(a)).slice(0,100)
    .sort((a,b)=>usedAt(b)-usedAt(a));
  const available=await Promise.all(candidates.map(book=>files.exists(uid,book.key)));
  const books=candidates.filter((_,index)=>available[index]);
  const rows=books.map(book=>bookRow(book,byBook.get(book.key),queued.has(book.id),categories.of(book)));
  // Counted over the whole library, not just the books sent here.
  const counts=new Map();
  let unfiled=0;
  for(const book of page.items){
    const of=categories.of(book);
    if(!of.length)unfiled++;
    for(const id of of)counts.set(id,(counts.get(id)||0)+1);
  }
  const continueIds=books.filter(reading)
    .sort((a,b)=>byBook.get(b.key).updatedAt-byBook.get(a.key).updatedAt).map(b=>b.id);
  let seconds=0,highlightCount=0;
  for(const row of journals.items){
    if(row.deleted||!row.key.startsWith(day+'|')||!row.data?.books)continue;
    for(const book of Object.values(row.data.books)){
      const value=Number(book?.seconds);
      if(Number.isFinite(value)&&value>0)seconds+=Math.min(value,86400);
    }
  }
  for(const row of highlights.items){
    const created=Number(row.data?.createdAt);
    if(!row.deleted&&Number.isFinite(created)&&created>=since&&created<until)highlightCount++;
  }
  return {books:rows,continue:continueIds,inbox:queue.length,
    categories:categories.list.map(c=>({...c,count:counts.get(c.id)||0})),unfiled,
    libraryLimited:page.more||page.items.length>100,todayLimited:highlights.more||journals.more,
    today:{seconds:Math.round(seconds),highlights:highlightCount}};
}

// The device's reading time for one book on one day, stored as its own journal
// record (the same per-device shape the apps write, see src/journal.ts), so it adds
// to other devices' time. `seconds` is the day's total: repeating a send is harmless.
async function recordReading(store,uid,book,body){
  const now=Date.now(),{device,day,seconds,firstAt,lastAt,startProgress,endProgress}=body;
  const midnight=typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)?Date.parse(day+'T00:00:00Z'):NaN;
  if(!Number.isFinite(midnight)||midnight>now+86400000||midnight<now-120*86400000)return {status:400,error:'Invalid reading day'};
  if(typeof device!=='string'||!/^[a-f0-9]{16}$/.test(device))return {status:400,error:'Invalid device'};
  if(!Number.isSafeInteger(seconds)||seconds<1||seconds>86400)return {status:400,error:'Invalid reading time'};
  // 40 hours covers a local day in any time zone.
  if(![firstAt,lastAt].every(t=>Number.isSafeInteger(t)&&Math.abs(t-midnight)<=40*3600000)||lastAt<firstAt)return {status:400,error:'Invalid reading interval'};
  if(![startProgress,endProgress].every(p=>Number.isFinite(p)&&p>=0&&p<=1))return {status:400,error:'Invalid progress'};
  const key=day+'|koreader-'+device,id=idFor('journal','*',key);
  const stored=await store.item(uid,id);
  const books={...(active(stored,'journal')?stored.data?.books:null)};
  if(books[book.key]?.seconds>=seconds)return {accepted:0};
  const d=book.data||{};
  books[book.key]={id:book.key,title:String(d.title||'Untitled').slice(0,500),author:String(d.author||'').slice(0,300),
    format:String(d.format||'epub'),seconds,firstAt,lastAt,startProgress,endProgress,sections:[]};
  if(Object.keys(books).length>60)return {status:400,error:'Too many books for one day'};
  const {results}=await store.push(uid,[{id,kind:'journal',book:'*',key,updatedAt:Math.max(now,(stored?.updatedAt||0)+1),data:{books}}]);
  if(results[0].status!=='ok')return {status:503,error:'Reading time changed at the same moment; it will be sent again.'};
  return {accepted:1};
}

function conflict(row){return {status:409,error:'A newer sync exists. Resolve the conflict before retrying.',conflict:progressView(row)};}

export async function exchange(store,files,uid,body,scope='core'){
  const saving=scope==='full'&&body?.status!==undefined?recordStatus(store,uid,body.status):null;
  const result=await respond(store,files,uid,body,scope);
  await saving;
  return result;
}

async function respond(store,files,uid,body,scope){
  const full=scope==='full';
  if(body?.action==='dashboard'){
    if(!full)return fullRequired('dashboard access');
    return dashboard(store,files,uid,body);
  }
  if(body?.action==='category'||body?.action==='newCategory'||body?.action==='file'){
    if(!full)return fullRequired('categories');
    if(body.action==='category')return categoryBooks(store,files,uid,body.category);
    if(body.action==='newCategory')return createCategory(store,uid,body);
  }
  if(body?.action==='status')return full?{received:true}:fullRequired('Kindle status');
  if(body?.action==='downloaded'){
    if(!full)return fullRequired('download-queue changes');
    const book=await ownedBook(store,uid,body?.id);
    if(!book)return {status:404,error:'Book not found'};
    await store.kindle(uid,s=>({...s,queue:(s.queue||[]).filter(id=>id!==book.id)}));
    return {removed:true};
  }
  if(!full&&body?.action==='push'&&Array.isArray(body.highlights)&&body.highlights.some(h=>h?.deleted)){
    return fullRequired('highlight deletion');
  }
  if(!full&&(body?.action==='reading'||body?.finished!==undefined))return fullRequired('reading time and finished marks');
  const book=await ownedBook(store,uid,body?.id);
  if(!book)return {status:404,error:'Book not found'};
  if(body.action==='file')return fileBook(store,uid,book,body);
  if(body.action==='reading')return recordReading(store,uid,book,body);
  const contentKey=book.key;
  const progressId=idFor('progress',contentKey);
  const current=await store.item(uid,progressId);
  const previous=active(current,'progress')?current:null;

  if(body.action==='pull'){
    const result=progressView(previous);
    if(body.includeHighlights===true){
      if(!full)return fullRequired('remote highlight reads');
      const rows=await store.forBook(uid,contentKey,5000,true);
      result.highlights=rows.filter(row=>row.kind==='highlight'&&row.key.startsWith('koreader:')&&
        (row.deleted||row.data?.source==='koreader'||(!row.data?.source&&String(row.data?.chapter||'').startsWith('KOReader')))).map(highlightView);
    }
    return full?result:{progress:result.progress,page:result.page};
  }
  if(body.action!=='push')return {status:400,error:'Invalid action'};
  const now=Date.now(),items=[],markRows=[];
  let progressRevision=false;
  if(body.progress!==undefined){
    const progress=body.progress;
    if(!Number.isFinite(progress)||progress<0||progress>1)return {status:400,error:'Invalid progress'};
    progressRevision=full&&(body.baseUpdatedAt!==undefined||body.updatedAt!==undefined);
    if(progressRevision){
      const base=body.baseUpdatedAt??0;
      if(!Number.isSafeInteger(base)||base<0||(body.updatedAt!==undefined&&(!Number.isSafeInteger(body.updatedAt)||body.updatedAt<=0||body.updatedAt>now+300000))){
        return {status:400,error:'Invalid progress revision'};
      }
      if(previous&&base!==previous.updatedAt)return conflict(previous);
      if(!previous&&base!==0)return conflict(null);
    }
    let lastCfi=null;
    if(book.data.format==='pdf'){
      if(!Number.isInteger(body.page)||body.page<1||body.page>1000000)return {status:400,error:'Invalid page'};
      lastCfi='pdf-page-'+body.page;
    }else if(book.data.format!=='epub')lastCfi='scroll-'+progress.toFixed(4);
    if(body.location!==undefined&&(typeof body.location!=='string'||body.location.length>4096))return {status:400,error:'Invalid location'};
    if(body.finished!==undefined&&typeof body.finished!=='boolean')return {status:400,error:'Invalid finished mark'};
    if(body.device!==undefined&&(typeof body.device!=='string'||body.device.length>128))return {status:400,error:'Invalid device'};
    // The base revision already proved this follows the stored copy, so a Kindle clock
    // that runs behind the other device must not turn it into a conflict.
    const updatedAt=progressRevision?Math.max(body.updatedAt??now,(current?.updatedAt||0)+1):now;
    // Without an explicit mark, an ordinary position push keeps whatever Read has.
    const finishedAt=body.finished===undefined?previous?.data?.finishedAt??null:body.finished?previous?.data?.finishedAt??updatedAt:null;
    items.push({id:progressId,kind:'progress',key:'',book:contentKey,updatedAt,
      data:{lastCfi,progress,finishedAt,
        koreaderPosition:full&&typeof body.location==='string'?body.location:null,
        device:full&&typeof body.device==='string'?body.device:null}});
  }
  if(body.highlights!==undefined){
    if(!Array.isArray(body.highlights)||body.highlights.length>50)return {status:400,error:'Invalid highlights'};
    const seen=new Set();
    for(const h of body.highlights){
      if(!h||typeof h!=='object')return {status:400,error:'Invalid highlight'};
      if(h.deleted!==undefined&&typeof h.deleted!=='boolean')return {status:400,error:'Invalid highlight deletion'};
      let markId=full?h.markId:undefined,key;
      if(markId!==undefined){
        if(typeof markId!=='string'||!MARK_RE.test(markId))return {status:400,error:'Invalid highlight identity'};
        key='koreader:'+markId;
      }else{
        if(h.deleted||typeof h.text!=='string'||!h.text.trim()||!Number.isSafeInteger(h.createdAt)||
          typeof h.anchor!=='string')return {status:400,error:'Invalid highlight'};
        key='koreader:'+hashToken(JSON.stringify([h.anchor,h.createdAt,h.text]));
        markId=key.slice('koreader:'.length);
      }
      const id=idFor('highlight',contentKey,key);
      if(seen.has(id))continue;
      seen.add(id);
      const existing=await store.item(uid,id);
      if(existing?.deleted){
        markRows.push({row:existing,markId,status:'deleted'});
        continue;
      }
      if(existing&&(!active(existing,'highlight')||existing.book!==contentKey||existing.key!==key||
        !(existing.data?.source==='koreader'||(existing.data?.cfi===key&&String(existing.data?.chapter||'').startsWith('KOReader'))))){
        return {status:403,error:'This highlight is not owned by KOReader sync'};
      }
      const revisioned=full&&(h.baseUpdatedAt!==undefined||h.updatedAt!==undefined);
      const base=h.baseUpdatedAt??0;
      if(revisioned&&(!Number.isSafeInteger(base)||base<0||
        (h.updatedAt!==undefined&&(!Number.isSafeInteger(h.updatedAt)||h.updatedAt<=0||h.updatedAt>now+300000)))){
        return {status:400,error:'Invalid highlight revision'};
      }
      if(revisioned&&((existing&&base!==existing.updatedAt)||(!existing&&base!==0))){
        return {status:409,error:'A newer highlight exists. Resolve the conflict before retrying.',conflict:existing?highlightView(existing):null};
      }
      if(h.deleted){
        if(!existing){markRows.push({markId,status:'deleted'});continue;}
        if(typeof h.markId!=='string')return {status:400,error:'Invalid highlight deletion'};
        const updatedAt=revisioned?(h.updatedAt??now):now;
        const item={id,kind:'highlight',book:contentKey,key,updatedAt,deleted:true};
        items.push(item);markRows.push({item,markId});continue;
      }
      if(typeof h.text!=='string'||!h.text.trim()||h.text.length>12000||
        !Number.isSafeInteger(h.createdAt)||h.createdAt<1||h.createdAt>now+86400000||
        typeof h.anchor!=='string'||!h.anchor||h.anchor.length>1024)return {status:400,error:'Invalid highlight'};
      const note=typeof h.note==='string'?h.note.slice(0,4000):'';
      const chapter='KOReader'+(typeof h.chapter==='string'&&h.chapter?' · '+h.chapter.slice(0,250):'');
      const updatedAt=revisioned?(h.updatedAt??now):Math.min(h.createdAt,now);
      const item={id,kind:'highlight',book:contentKey,key,updatedAt,data:{
        cfi:key,text:h.text,color:typeof h.color==='string'?h.color.slice(0,30):'yellow',chapter,
        createdAt:h.createdAt,note,anchor:h.anchor,source:'koreader',
        drawer:typeof h.drawer==='string'?h.drawer.slice(0,30):'lighten'}};
      items.push(item);markRows.push({item,markId});
    }
  }
  if(!items.length&&!markRows.length)return {status:400,error:'Nothing to sync'};
  const {results}=items.length?await store.push(uid,items):{results:[]};
  let accepted=0;
  const marks=[];
  for(const row of markRows){
    if(row.status){marks.push({markId:row.markId,key:row.row?.key,updatedAt:row.row?.updatedAt||0,deleted:true,status:row.status});continue;}
    const item=row.item,result=results.find(r=>r.id===item.id);
    if(result?.status==='ok'){
      accepted++;
      marks.push({markId:row.markId,key:item.key,updatedAt:item.updatedAt,deleted:item.deleted===true,data:item.data,status:'ok'});
    }else{
      const stored=result?.item;
      marks.push({markId:row.markId,key:stored?.key||item.key,updatedAt:stored?.updatedAt||0,deleted:stored?.deleted===true,data:stored?.data,status:'stale'});
    }
  }
  if(body.progress!==undefined){
    const result=results.find(r=>r.id===progressId);
    if(result?.status==='stale'&&progressRevision)return conflict(result.item);
    if(result?.status==='ok')accepted++;
  }
  if(!full)return {accepted};
  const stale=marks.some(m=>m.status==='stale')&&body.highlights?.some(h=>h.baseUpdatedAt!==undefined||h.updatedAt!==undefined);
  return {accepted,updatedAt:body.progress!==undefined?(items.find(i=>i.id===progressId)?.updatedAt??previous?.updatedAt??now):undefined,marks,
    status:stale?409:200,error:stale?'A newer highlight exists. Resolve the conflict before retrying.':undefined};
}

async function readAll(stream,limit){
  const chunks=[];let size=0;
  for await(const chunk of stream){
    size+=chunk.length;if(size>limit){stream.destroy();throw new Error('File too large to convert');}
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Some publishers refuse this service, so the Chrome button stores the pictures it can
// see beside the article. Those come first; the rest are fetched from the web.
const pictureKey=src=>'picture:'+src;
function articleImages(files,uid,failed){
  return async(src,options)=>{
    const saved=src.length<=590?await files.read(uid,pictureKey(src)).catch(()=>null):null;
    if(saved&&saved.size<=options.maxBytes){
      const bytes=await readAll(saved.stream,options.maxBytes).catch(()=>null),type=bytes&&imageType(bytes);
      if(type)return {bytes,type};
    }
    const got=await fetchPublicImage(src,options);
    if(!got)failed.push(src);
    return got;
  };
}

export async function deviceDownload(store,files,uid,body,scope='core'){
  if(scope!=='full')return fullRequired('file downloads');
  if(body?.edition!==undefined){
    const made=await dailyEdition(store,files,uid,body);
    if(made.status!==200)return made;
    const filename=`${[body.edition,body.day,body.part].filter(Boolean).join('-')}.epub`;
    return {...made,contentType:TYPES.epub[1],filename,disposition:disposition(filename)};
  }
  const book=await ownedBook(store,uid,body?.id);
  if(!book)return {status:404,error:'Book not found'};
  const found=await files.read(uid,book.key);
  if(!found)return {status:404,error:'This book has not finished uploading from the app yet.'};
  const d=book.data||{},convert=article(d),convertDocument=MADE_INTO_EPUB.has(d.format)&&d.format!=='html';
  const [ext,mime]=convert||convertDocument?TYPES.epub:(TYPES[d.format]||TYPES.epub);
  const filename=fileStem(d.title).slice(0,42).replace(/[\uD800-\uDBFF]$/,'')+'-read-'+book.id+'.'+ext;
  const base={status:200,contentType:mime,filename,disposition:disposition(filename)};
  if(convert){
    try{
      const failed=[],epub=await articleEpub(book,found.stream,{images:body.images===true,fetchImage:articleImages(files,uid,failed)});
      if(failed.length)console.warn('article pictures not fetched',failed.length,new URL(failed[0]).hostname);
      return {...base,body:epub};
    }
    catch{return {status:422,error:'Could not convert this article. Download the original format.'};}
  }
  if(convertDocument){
    try{
      const text=(await readAll(found.stream,8*1024*1024)).toString('utf8');
      return {...base,body:await documentToEpub(d.format,text,{id:book.id,title:d.title,author:d.author,sourceUrl:d.sourceUrl,cover:d.cover,modified:book.updatedAt})};
    }catch{return {status:422,error:'Could not convert this document.'};}
  }
  return {...base,stream:found.stream,size:found.size};
}
