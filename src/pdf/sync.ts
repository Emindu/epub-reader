import type {SyncChange,SyncHost,SyncItem,StudyFiles} from '../sync';
import {sha256Key} from '../contentKey';
import type {Mark} from './annotations';
import {markStore} from './storage';
import {collections,researchKey,type Place,type Link} from './collections';

// The deployed service accepts opaque highlight records. Reserved book keys
// cannot collide with sha256: or url: library keys. Legacy clients ignore them.
const scope='read:pdf-study:v1:';
const groupsBook=scope+'collections';
const filePrefix=scope+'asset:';
const refsKey='read.pdf.study.refs';
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const hash=/^sha256:[a-f0-9]{64}$/;
type Paper={id:string;contentKey?:string};
const point=(v:unknown,n:number)=>Array.isArray(v)&&v.length===n&&v.every(x=>Number.isFinite(x)&&x>=0&&x<=1.01);
function valid(m:Mark){
  return m && ['Note','Highlight','Underline','Drawing','Area'].includes(m.kind)&&
    Number.isSafeInteger(m.page)&&m.page>0&&typeof m.text==='string'&&typeof m.note==='string'&&
    /^#[0-9a-f]{6}$/i.test(m.color)&&Number.isFinite(m.created)&&
    Array.isArray(m.boxes)&&m.boxes.every(b=>point(b,4))&&
    (!m.points||Array.isArray(m.points)&&m.points.every(p=>point(p,2)))&&
    (!m.image||/^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(m.image));
}
let revision=0;
export function watchStudy(schedule:()=>void){
  const changed=()=>{revision++;schedule();};
  window.addEventListener('read-pdf-changed',changed);
  window.addEventListener('storage',e=>{if(e.key===researchKey)changed();});
}

export async function pdfStudy(papers:Paper[],files:StudyFiles):Promise<SyncHost>{
  const start=revision;
  const refs:Record<string,string>=JSON.parse(localStorage.getItem(refsKey)||'{}');
  const local=new Map<string,string>();
  for(const p of papers)if(p.contentKey&&hash.test(p.contentKey)){
    local.set(p.contentKey,p.id);refs[p.id]=p.contentKey;
  }
  const keyOf=(id:string)=>hash.test(id)?id:refs[id];
  const idOf=(key:string)=>local.get(key)||key;
  const groups=collections();
  const marks:Mark[]=await markStore('readonly',s=>s.getAll());
  const existing=new Map(marks.map(m=>[m.id,m]));
  const out:SyncItem[]=[];
  const add=(book:string,key:string,data:Record<string,unknown>)=>out.push({kind:'highlight',book,key,data});
  const place=(p:Place)=>({id:keyOf(p.id),page:p.page});
  const check=()=>{
    if(!files.active()||start!==revision)throw Error('PDF data changed during sync. Retrying on the next sync.');
  };
  // Preserve content identities for temporarily removed or cloud-only books.
  const used=new Set<string>();
  for(const g of groups){
    add(groupsBook,'group:'+g.id,{name:g.name});
    for(const id of g.ids){
      used.add(id);
      if(keyOf(id))add(groupsBook,'member:'+g.id+':'+keyOf(id),{member:true});
    }
    for(const l of g.links){
      used.add(l.a.id);used.add(l.b.id);
      if(keyOf(l.a.id)&&keyOf(l.b.id))
        add(groupsBook,'link:'+g.id+':'+l.id,{a:place(l.a),b:place(l.b),text:l.text});
    }
  }
  for(const m of marks){
    used.add(m.book);
    const key=keyOf(m.book);
    if(!key||!local.has(key))continue;
    const {book,id,...body}=m;
    // JSON text keeps coordinate tuples out of Firestore's nested arrays.
    const json=JSON.stringify(body);
    const bytes=new TextEncoder().encode(json);
    if(bytes.length<=48000 && JSON.stringify({json}).length<64000)add(scope+key,id,{json});
    else{
      const asset=filePrefix+await sha256Key(bytes);
      check();
      await files.upload(asset,bytes);
      add(scope+key,id,{asset});
    }
  }
  check();
  for(const id of Object.keys(refs))if(!used.has(id)&&!local.has(refs[id]))delete refs[id];
  const refsText=JSON.stringify(refs);
  if(localStorage.getItem(refsKey)!==refsText)localStorage.setItem(refsKey,refsText);

  function remap(p:Place){
    if(!hash.test(p?.id)||!Number.isSafeInteger(p.page)||p.page<1)throw Error('Invalid linked PDF page');
    return {id:idOf(p.id),page:p.page};
  }
  async function apply(changes:SyncChange[]){
    check();
    const updates=new Map<string,Mark|null>();
    const groupChanges=changes.filter(c=>c.book===groupsBook&&c.kind==='highlight');
    for(const {key,data} of groupChanges){
      if(!key.startsWith('group:'))continue;
      const id=key.slice(6);
      if(!uuid.test(id))continue;
      const i=groups.findIndex(g=>g.id===id);
      if(!data){if(i>=0)groups.splice(i,1);continue;}
      if(typeof data.name!=='string')throw Error('Invalid PDF collection');
      if(i<0)groups.push({id,name:data.name,ids:[],links:[]});
      else groups[i].name=data.name;
    }
    for(const {key,data} of groupChanges){
      const [kind,id,...rest]=key.split(':');
      const ref=rest.join(':');
      const group=groups.find(g=>g.id===id);
      if(!group)continue;
      if(kind==='member'&&hash.test(ref)){
        group.ids=group.ids.filter(i=>keyOf(i)!==ref);
        if(data)group.ids.push(idOf(ref));
      }
      if(kind==='link'&&uuid.test(ref)){
        group.links=group.links.filter(l=>l.id!==ref);
        if(data){
          const l=data as unknown as Link;
          if(typeof l.text!=='string')throw Error('Invalid PDF link');
          group.links.unshift({id:ref,text:l.text,a:remap(l.a),b:remap(l.b)});
        }
      }
    }
    for(const {book,key:id,kind,data} of changes){
      if(book===groupsBook||kind!=='highlight'||!uuid.test(id))continue;
      const content=book.slice(scope.length);
      const localId=local.get(content);
      if(!localId)continue;
      const old=existing.get(id);
      if(old&&keyOf(old.book)!==content)throw Error('PDF annotation ID conflict');
      if(!data){updates.set(id,null);continue;}
      let json=data.json;
      if(typeof data.asset==='string'&&data.asset.startsWith(filePrefix)&&hash.test(data.asset.slice(filePrefix.length))){
        check();
        const bytes=await files.download(data.asset);
        if(filePrefix+await sha256Key(bytes)!==data.asset)throw Error('PDF attachment checksum mismatch');
        json=new TextDecoder().decode(bytes);
      }
      if(typeof json!=='string')throw Error('Missing PDF annotation');
      const mark:Mark={...JSON.parse(json),id,book:localId};
      if(!valid(mark))throw Error('Invalid PDF annotation');
      updates.set(id,mark);
    }
    check();
    if(updates.size)await markStore('readwrite',store=>{
      for(const [id,value] of updates){
        if(value){store.put(value);existing.set(id,value);}
        else {store.delete(id);existing.delete(id);}
      }
      return store.count();
    });
    check();
    if(groupChanges.length)localStorage.setItem(researchKey,JSON.stringify(groups));
    window.dispatchEvent(new Event('read-pdf-synced'));
  }
  // A reimport assigns a new local UUID to an identical PDF.
  const moved=marks.filter(m=>local.has(keyOf(m.book))&&idOf(keyOf(m.book))!==m.book);
  if(moved.length)await markStore('readwrite',store=>{
    for(const m of moved)store.put({...m,book:idOf(keyOf(m.book))});
    return store.count();
  });
  check();
  let remapped=false;
  function resolve(id:string){
    const next=local.get(keyOf(id))||id;
    if(next!==id)remapped=true;
    return next;
  }
  for(const g of groups){
    g.ids=g.ids.map(resolve);
    for(const l of g.links){l.a.id=resolve(l.a.id);l.b.id=resolve(l.b.id);}
  }
  if(remapped)localStorage.setItem(researchKey,JSON.stringify(groups));
  if(remapped||moved.length)window.dispatchEvent(new Event('read-pdf-synced'));
  return {books:()=>[groupsBook,...Array.from(local.keys(),key=>scope+key)],items:()=>out,apply,onStatus:()=>{}};
}
