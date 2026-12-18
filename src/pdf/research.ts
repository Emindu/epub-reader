import {getDocument,type PDFDocumentProxy} from 'pdfjs-dist';
import {X,ChevronLeft,ChevronRight} from 'lucide';
import {element,button,choice,clamp,type Hooks} from './common';
import {extractor,setRecognized,searchText} from './flow';
import {ranking} from './ranking';
import './research.css';

import {collections,newCollection,researchKey as key,type Place,type Collection} from './collections';
type Hit=Place & {text:string};

export function research(host:HTMLElement,h:Hooks,doc:PDFDocumentProxy,page:number,go:(page:number)=>void,
  refresh:()=>void,signal:AbortSignal) {
  const dialog=element('dialog','rx');
  const controller=new AbortController();
  const rank=ranking(controller.signal);
  const pageText=searchText();
  const papers=h.papers();
  const titles=new Map(papers.map(p=>[p.id,p.title]));
  const documents=new Map<string,Promise<PDFDocumentProxy>>([[h.id,Promise.resolve(doc)]]);
  const indexes=new Map<string,ReturnType<typeof extractor>>([[h.id,extractor(doc)]]);
  const aborted=()=>controller.signal.aborted;
  let groups:Collection[]=[];
  try {groups=collections();} catch {h.notify('Unable to load PDF collections.');return;}
  if (!groups.length) groups=[newCollection(h.id)];
  let group=groups.find(g=>g.ids.includes(h.id))||groups[0];
  let version=0;
  const header=element('div','rx-head');
  const status=element('p','rx-status','Choose PDFs to search or compare. Search runs on this device.');
  status.setAttribute('role','status');
  function report(message:string){status.textContent=message;}
  function save() {
    try {localStorage.setItem(key,JSON.stringify(groups));window.dispatchEvent(new Event('read-pdf-changed'));}
    catch {report('Could not save this collection. Check available storage.');}
  }
  const left=element('aside','rx-side');
  const compare=element('div','rx-pair');
  const tools=element('div','rx-tools');
  const output=element('div','rx-results');
  const links=element('section','rx-links');
  header.append(element('strong','','Research'),status,button('Close research',()=>dialog.close(),X));
  dialog.append(header,left,compare,tools);host.append(dialog);
  dialog.onclick=e=>e.stopPropagation();
  dialog.onkeyup=e=>e.stopPropagation();
  dialog.onkeydown=e=>e.stopPropagation();
  signal.addEventListener('abort',()=>dialog.close(),{once:true,signal:controller.signal});
  dialog.onclose=()=>{
    controller.abort();version++;
    for (const [id,task] of documents) if(id!==h.id) void task.then(pdf=>pdf.loadingTask.destroy()).catch(()=>{});
    dialog.remove();
  };
  async function load(id:string) {
    if (!documents.has(id)) {
      const task=h.readPaper(id).then(data=>{
        if (aborted()) throw Error('Closed');
        return getDocument({data:data.slice()}).promise;
      });
      documents.set(id,task);
    }
    return documents.get(id)!;
  }

  function pane(name:string,id:string,n:number) {
    const col=element('section'),top=element('div','rx-head'),view=element('div','rx-sheet');
    col.append(top,view);compare.append(col);
    const pick=choice(name+' PDF',Object.fromEntries(titles),id,v=>void show({id:v,page:1}));
    const number=element('input');
    number.type='number';number.min='1';number.setAttribute('aria-label',name+' page');
    const count=element('small');
    const jump=()=>void show({id:pick.value,page:number.valueAsNumber||1});
    number.onchange=jump;
    number.onkeydown=e=>{if(e.key==='Enter')number.blur();};
    const here=button('Read this page',()=>{go(place.page);dialog.close();});
    let place:Place={id,page:n},revision=0;
    top.append(pick,button('Previous '+name,()=>void show({...place,page:place.page-1}),ChevronLeft),
      number,count,button('Next '+name,()=>void show({...place,page:place.page+1}),ChevronRight),here);
    async function show(target:Place) {
      const token=++revision;
      pick.value=target.id;here.disabled=true;
      view.textContent='Loading…';
      try {
        const pdf=await load(target.id);
        if (aborted()||token!==revision) return;
        place={id:target.id,page:clamp(Math.round(target.page),1,pdf.numPages)};
        number.max=String(pdf.numPages);number.value=String(place.page);count.textContent='/ '+pdf.numPages;
        const p=await pdf.getPage(place.page);
        const base=p.getViewport({scale:1});
        const viewport=p.getViewport({scale:Math.min(2,2000/Math.max(base.width,base.height))});
        const canvas=element('canvas');
        canvas.width=viewport.width;canvas.height=viewport.height;
        await p.render({canvas,viewport}).promise;
        if (aborted()||token!==revision) return;
        here.disabled=false;
        here.hidden=target.id!==h.id;
        view.replaceChildren(canvas);view.scrollTop=0;
        canvas.onclick=()=>canvas.classList.toggle('rx-large');
      } catch {if(token===revision)view.textContent='Cannot display this PDF.';}
    }
    void show(place);
    return {show,place:()=>({...place}),ready:()=>!here.disabled};
  }
  const a=pane('Left',h.id,page),b=pane('Right',group.ids.find(id=>id!==h.id&&titles.has(id))||papers.find(p=>p.id!==h.id)?.id||h.id,1);
  const describe=(p:Place)=>(titles.get(p.id)||'Unavailable')+' · p. '+p.page;
  function renderLinks() {
    links.replaceChildren();
    for (const link of group.links) {
      const box=element('article');
      const reveal=button(describe(link.a)+' ↔ '+describe(link.b),()=>{
        if(!titles.has(link.a.id)||!titles.has(link.b.id))return report('A linked PDF is no longer available locally.');
        void a.show(link.a);void b.show(link.b);
      });
      box.append(reveal,element('p','',link.text),button('Remove link',()=>{
        if(!confirm('Remove this linked note?'))return;
        group.links=group.links.filter(l=>l!==link);save();renderLinks();
      }));
      links.append(box);
    }
  }
  const note=element('textarea');note.placeholder='Connect the two displayed pages…';note.maxLength=4000;
  note.setAttribute('aria-label','Linked note');
  const link=button('Link pages',()=>{
    if (!a.ready()||!b.ready()) return report('Wait for both pages to load.');
    if (!note.value.trim()) return note.focus();
    const pair={id:crypto.randomUUID(),a:a.place(),b:b.place(),text:note.value.trim()};
    group.links.unshift(pair);
    group.ids=[...new Set([...group.ids,pair.a.id,pair.b.id])];
    note.value='';save();renderGroups();
  });
  const list=element('div','rx-books');
  const collection=element('select');collection.setAttribute('aria-label','Research collection');
  collection.onchange=()=>{group=groups[collection.selectedIndex];note.value='';renderGroups();};
  const name=element('input');name.placeholder='New collection';name.maxLength=80;
  const add=button('Create',()=>{
    if (!name.value.trim()) return name.focus();
    group=newCollection(h.id,name.value.trim());
    groups.push(group);name.value='';save();renderGroups();
  });
  function renderGroups() {
    version++;output.replaceChildren();collection.replaceChildren();list.replaceChildren();
    groups.forEach((g,i)=>collection.add(new Option(g.name,String(i))));
    collection.selectedIndex=groups.indexOf(group);
    for (const {id,title} of papers) {
      const label=element('label'),box=element('input');
      box.type='checkbox';box.checked=group.ids.includes(id);
      box.onchange=()=>{
        group.ids=box.checked?[...group.ids,id]:group.ids.filter(k=>k!==id);
        version++;output.replaceChildren();save();
      };
      label.append(box,title);list.append(label);
    }
    renderLinks();
  }

  const query=element('input');query.type='search';query.placeholder='Search selected PDFs';
  query.setAttribute('aria-label',query.placeholder);
  const mode=choice('Search mode',{exact:'Exact',related:'Related concepts',references:'References'},'exact',()=>{});
  const refs=/\b(references|bibliography|works cited|doi:)|\[\d+\]|10\.\d{4,9}\//i;
  async function search() {
    rank.cancel();
    const token=++version;
    output.replaceChildren();
    const kind=mode.value,q=query.value.trim().toLowerCase();
    if(!q&&kind!=='references')return query.focus();
    const hits:Hit[]=[];
    let skipped=0;
    const stale=()=>aborted()||token!==version;
    for(const id of group.ids.filter(id=>titles.has(id))) {
      try {
        const pdf=await load(id);
        if(!indexes.has(id))indexes.set(id,extractor(pdf));
        for(let n=1;n<=pdf.numPages;n++) {
          if(stale())return;
          report('Searching '+titles.get(id)+' · '+n+' / '+pdf.numPages);
          const text=await pageText(id,pdf,indexes.get(id)!,n);
          if(n%50===0)await new Promise(resolve=>setTimeout(resolve,0));
          if(!text)continue;
          if(kind==='related')hits.push({id,page:n,text:text.slice(0,6000)});
          else {
            const pos=q?text.toLowerCase().indexOf(q):text.search(refs);
            if(pos>=0&&(kind!=='references'||refs.test(text)))hits.push({id,page:n,text:text.slice(Math.max(0,pos-60),pos+170)});
          }
        }
      } catch {skipped++;}
    }
    if(stale())return;
    let results=hits;
    if(kind==='related') {
      const ranked=[];
      for(let i=0;i<hits.length;i+=400) {
        await new Promise(resolve=>setTimeout(resolve,0));
        if(stale())return;
        const part=hits.slice(i,i+400);
        const scores=await rank.score(part.map(hit=>hit.text),q);
        if(stale())return;
        ranked.push(...part.map((hit,j)=>({hit,score:scores[j]})).filter(x=>x.score>0.01));
      }
      results=ranked.sort((a,b)=>b.score-a.score).map(x=>x.hit);
    }
    report(results.length+' matching pages'+(skipped?' · '+skipped+' PDFs incomplete':''));
    function more(start:number) {
      for(const hit of results.slice(start,start+30)) {
        const label=describe(hit)+'\n'+hit.text.slice(0,230);
        output.append(button(label,()=>void b.show(hit)));
        if(kind==='references')output.append(button('Copy reference excerpt',async()=>{
          report(await h.copy(label)?'Copied reference excerpt.':'Could not copy excerpt.');
        }));
      }
      if(results.length>start+30) {
        const next=button('More results',()=>{next.remove();more(start+30);});
        output.append(next);
      }
    }
    more(0);
  }
  query.onkeydown=e=>{if(e.key==='Enter')void search();};
  const remove=button('Delete collection',()=>{
    if(!confirm('Delete this collection and its linked notes? PDF files will be kept.'))return;
    groups=groups.filter(g=>g!==group);
    if(!groups.length)groups.push(newCollection(h.id));
    group=groups[0];save();renderGroups();
  });
  const manage=element('details');
  manage.append(element('summary','','Manage collections'),name,add,remove);
  left.append(element('h4','','Collection'),collection,manage,list,element('h4','','Search'),mode,query,button('Search PDFs',search),output);
  const scan=button('Recognize page',async()=>{
    scan.disabled=true;
    try {
      const sheet=await (await import('./ocr')).recognize(doc,page,report,controller.signal);
      if(aborted())return;
      setRecognized(doc,page,sheet);dialog.close();refresh();h.notify('OCR ready in Reflow for this session.');
    } catch(e){if(!aborted())report(e instanceof Error?e.message:'Recognition failed.');}
    finally {scan.disabled=false;}
  });
  tools.append(element('h4','','Linked notes'),note,link,links,element('h4','','English OCR'),
    element('p','','Main reader · '+describe({id:h.id,page})+'. Offline, for this session only.'),scan,
    button('Clear OCR',()=>{setRecognized(doc,page);dialog.close();refresh();}),
    element('h4','','Citation lookup'),element('p','','Search for a citation number like [1], a DOI or an author in References mode. Choose a result to open it on the right.'));
  function reload(){
    groups=collections();
    if(!groups.length)groups=[newCollection(h.id)];
    group=groups.find(g=>g.id===group.id)||groups[0];
    renderGroups();
  }
  window.addEventListener('read-pdf-synced',reload,{signal:controller.signal});
  window.addEventListener('storage',e=>{if(e.key===key)reload();},{signal:controller.signal});
  renderGroups();dialog.showModal();
}
