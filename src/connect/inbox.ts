import {semanticIndex} from './semantic';
import {node,button,knowledge,review,sharing,answer,type Recall} from './cloudKnowledge';
import type {Sync} from '../sync';
import {drawMap,type SavedMap} from './map';
import {checkedMarkdown} from './markdown';
import './inbox.css';

type Book={id:string};
type Position={record:Book;location:string;title:string;book?:string};
export type InboxHooks={
  document:(title:string,markdown:string)=>Promise<string>;
  annotate:(record:Book,location:string,note:string,quote:string,id:string)=>Promise<void>;
};
type Draft={id:string;markId:string;client:string;created:number;expires:number}&(
  {kind:'create_recall_deck';data:{title:string;cards:Recall[]}}|
  {kind:'send_document';data:{title:string;markdown:string}}|
  {kind:'create_annotation';data:{title:string;book?:string;location:string;quote?:string;note:string}}|
  {kind:'create_study_note';data:{title:string;note:string;source?:string}}|
  {kind:'create_mind_map';data:Pick<SavedMap,'title'|'nodes'>}|
  {kind:'create_reading_plan';data:{title:string;goal:string;steps:{task:string;minutes?:number;date?:string}[]}}
);
type Saved={draft:Draft;done:number[]};
const labels={create_recall_deck:'Recall deck',send_document:'Document',create_annotation:'Annotation',create_study_note:'Study note',
  create_mind_map:'Mind map',create_reading_plan:'Reading plan'};

export function installInbox(sync:Pick<Sync,'readerAccount'|'liveRequest'>,hooks:InboxHooks,current:()=>Promise<Position|undefined>){
  const index=semanticIndex(sync);
  const launch=document.getElementById('connect-inbox')!;
  const shortcut=button('Connect Inbox',open,'sidebar-nav-item');
  shortcut.insertAdjacentHTML('afterbegin','<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 14 6 5h12l3 9v5H3zM3 14h5l2 3h4l2-3h5"/></svg>');
  document.querySelector('.sidebar-nav')?.append(shortcut);
  launch.onclick=open;
  const dialog=node('dialog','','ci-dialog');
  dialog.setAttribute('aria-label','Read Connect Inbox');
  dialog.onkeydown=e=>e.stopPropagation();
  dialog.onkeyup=e=>e.stopPropagation();
  document.body.append(dialog);
  const status=node('div','','ci-status');
  status.setAttribute('role','status');
  const content=node('section');
  let account:string|undefined,controller:AbortController|undefined;
  let drafts:Draft[]=[],enabled=false,busy=false;
  let tab:'pending'|'saved'|'knowledge'|'review'|'usage'='pending';
  function valid(){return dialog.open&&account&&sync.readerAccount===account&&!controller?.signal.aborted;}
  function check(){
    index.reset();
    launch.hidden=shortcut.hidden=!sync.readerAccount;
    if(dialog.open&&account!==sync.readerAccount)dialog.close();
  }
  window.addEventListener('storage',e=>{
    if(e.key==='read.sync.auth'&&dialog.open&&(!e.newValue||JSON.parse(e.newValue).uid!==account))dialog.close();
  });
  function clear(){
    controller?.abort();controller=undefined;drafts=[];enabled=false;content.replaceChildren();account=undefined;
  }
  // The close event is queued, so it may arrive after another open.
  dialog.onclose=()=>{if(!dialog.open)clear();};
  check();
  const key=()=>'read.connect.saved.v1.'+account;
  const saved=():Saved[]=>JSON.parse(localStorage.getItem(key())||'[]');
  function write(items:Saved[]){
    if(!valid())throw Error('Reader account changed.');
    localStorage.setItem(key(),JSON.stringify(items));
  }
  async function run(task:()=>Promise<void>){
    if(busy||!valid())return;
    const session=controller;
    busy=true;content.inert=true;status.textContent='Working…';
    try{await task();}
    catch(e){if(valid()&&controller===session)status.textContent=e instanceof Error?e.message:'Action failed.';}
    finally{if(session===controller){busy=false;content.inert=false;}}
  }
  async function request(action:string,id?:string){
    const session=controller;
    if(!valid()||!session)throw Error('Session ended.');
    const res=await sync.liveRequest('inbox',{action,id},session.signal);
    if(!res.ok)throw Error('Inbox unavailable. Check your sign-in and connection, then refresh.');
    const data=await res.json();
    if(!valid()||controller!==session)throw Error('Session ended.');
    enabled=data.enabled;drafts=data.drafts;
  }
  async function cloud<T>(body:unknown):Promise<T>{
    const session=controller;
    if(!valid()||!session)throw Error('Session ended.');
    const res=await sync.liveRequest('knowledge',body,session.signal);
    if(res.status===409)throw Error('This item changed. Refresh before trying again.');
    if(res.status===413)throw Error('Review is limited to 500 cards. Remove some cards first.');
    if(!res.ok)throw Error('Could not load or save. Check the source, sign-in and connection.');
    const data=await res.json();
    if(!valid()||controller!==session)throw Error('Session ended.');
    return data;
  }
  async function showUsage(){
    const session=controller;
    if(!valid()||!session)return;
    const response=await sync.liveRequest('usage',{},session.signal);
    if(!response.ok)throw Error('Cloud usage is unavailable. Reading and sync are unaffected.');
    const data:{asOf:number;metrics:Record<string,Record<string,number>>}=await response.json();
    if(!valid()||session!==controller||tab!=='usage')return;
    const fmt=new Intl.NumberFormat(undefined,{maximumFractionDigits:1});
    const report=node('div','','ci-usage');
    const when=new Date(data.asOf).toLocaleString(undefined,{timeZone:'America/Los_Angeles',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
    report.append(node('h3','Cloud usage'),node('p','Read project · '+when+' Pacific · Updates every 15 minutes on request'));
    function meter(key:string,label:string,limit:number){
      const number=Object.values(data.metrics[key]).reduce((a,b)=>a+b,0);
      const row=node('div','','ci-controls');
      row.append(node('strong',label),node('span',fmt.format(number)+' / '+fmt.format(limit)));
      const bar=node('progress');bar.setAttribute('aria-label',label);
      bar.max=limit;bar.value=number;
      report.append(row,bar);
    }
    report.append(node('h4','Cloud Run this month'));
    meter('requests','Requests',2000000);
    meter('cpu','vCPU seconds',180000);
    meter('memory','GiB seconds',360000);
    const services=node('details');services.append(node('summary','Requests by service'));
    for(const [name,n] of Object.entries(data.metrics.requests))services.append(node('p',name+' · '+fmt.format(n)));
    report.append(services,node('h4','Firestore today'));
    meter('reads','Document reads',50000);
    meter('writes','Document writes',20000);
    report.append(node('p','Approximate usage against free allowances. Cloud Run allowances are shared across the billing account. Metrics may lag. Storage, network and other charges are excluded. The $5 monthly budget sends alerts and does not stop spending.'));
    content.append(report);status.textContent='';
  }
  function open(){
    if(!sync.readerAccount||dialog.open)return;
    clear();
    account=sync.readerAccount;controller=new AbortController();busy=false;tab='pending';
    const top=node('header');
    top.append(node('h2','Read Connect Inbox'),button('Close',()=>dialog.close()));
    dialog.replaceChildren(top,content,status);
    dialog.showModal();list();
    void run(async()=>{await request('list');list();});
  }
  function list(message=''){
    status.textContent=message;
    content.replaceChildren();
    const nav=node('nav');
    const choose=(t:typeof tab,label:string)=>{
      const b=button(label,()=>{tab=t;list();});
      b.setAttribute('aria-pressed',String(t===tab));return b;
    };
    nav.append(choose('pending','Pending · '+drafts.length),choose('saved','My maps & plans'));
    nav.append(choose('knowledge','Knowledge'),choose('review','Review'),choose('usage','Usage'));
    content.append(nav);
    if(tab==='usage')return void run(showUsage);
    if(tab==='knowledge'){index.mount(content);return knowledge(content,status,cloud,run);}
    if(tab==='review')return review(content,status,cloud,run);
    if(tab==='pending'){
      const controls=node('div','','ci-controls');
      const toggle=node('input');toggle.type='checkbox';toggle.checked=enabled;
      toggle.onchange=()=>void run(async()=>{
        const action=toggle.checked?'enable':'disable';
        try{await request(action);}catch(e){toggle.checked=enabled;throw e;}
        list(enabled?'Receiving drafts for 30 days.':'New drafts blocked.');
      });
      const label=node('label');label.append(toggle,' Receive drafts from connected AI clients');
      controls.append(label,button('Refresh',()=>void run(async()=>{await request('list');list('Inbox updated.');})));
      content.append(controls,node('p','Applies to all clients on your account for 30 days. Review drafts here on either device within 7 days. Nothing is added until you save it.'));
    }else content.append(node('p','These maps and plans are saved on this device. Documents and study notes are in your library.'));
    const items=tab==='pending'?drafts:saved().map(s=>s.draft);
    if(!items.length)content.append(node('p',tab==='pending'?'No pending drafts.':'Save a mind map or reading plan to see it here.','ci-empty'));
    for(const d of items){
      const b=button('',()=>detail(d),'ci-row');
      b.append(node('strong',d.data.title),node('small',labels[d.kind]+' · '+(d.client==='read-claude'?'Claude':'ChatGPT')+' · '+new Date(d.created).toLocaleDateString()));
      content.append(b);
    }
  }
  function detail(d:Draft){
    status.textContent='';
    content.replaceChildren();
    const header=node('div','','ci-controls');
    const pending=tab==='pending';
    header.append(button('‹ Back',()=>list()),node('small',labels[d.kind]));
    if(pending){
      header.append(button('Decline',()=>void run(async()=>{await request('remove',d.id);list('Draft declined.');})),
        button('Save',()=>void run(()=>accept(d)),'ci-primary'));
    }else header.append(button('Remove',()=>{
      if(confirm('Remove this saved item from this device?')){write(saved().filter(x=>x.draft.id!==d.id));list();}
    }));
    content.append(header);
    if(d.kind==='create_mind_map'){
      const canvas=node('div','','ci-map');content.append(canvas);
      drawMap(canvas,{...d.data,id:d.id,saved:d.created,sources:{}},()=>{},()=>list());
      return;
    }
    content.append(node('h3',d.data.title));
    if(d.kind==='create_recall_deck'){
      content.append(node('p',sharing));
      for(const c of d.data.cards)content.append(node('strong',c.question),answer(c));
      return;
    }
    if(d.kind==='create_reading_plan'){
      content.append(node('p',d.data.goal));
      const progress=node('progress');progress.max=d.data.steps.length;
      const completed=saved().find(x=>x.draft.id===d.id)?.done||[];
      progress.value=completed.length;
      if(!pending)content.append(progress);
      d.data.steps.forEach((step,i)=>{
        const label=node('label','','ci-task');
        const box=node('input');box.type='checkbox';box.checked=completed.includes(i);box.disabled=pending;
        box.onchange=()=>{
          try{
            const all=saved(),entry=all.find(x=>x.draft.id===d.id);
            if(!entry)throw Error();
            entry.done=entry.done.filter(n=>n!==i);
            if(box.checked)entry.done.push(i);
            write(all);progress.value=entry.done.length;
          }catch{box.checked=!box.checked;status.textContent='Could not save progress.';}
        };
        label.append(box,node('span',step.task),node('small',[step.date,step.minutes&&step.minutes+' min'].filter(Boolean).join(' · ')));
        content.append(label);
      });
    }else{
      if(d.kind==='create_annotation')content.append(node('p','Open the matching passage before saving. PDF notes appear in Annotations. Other notes are saved as bookmarks.'),node('code',d.data.location));
      content.append(node('pre',markdown(d)));
    }
  }
  function markdown(d:Draft){
    if(d.kind==='send_document')return d.data.markdown;
    if(d.kind==='create_study_note')return '# '+d.data.title+'\n\n'+(d.data.source?'Source — '+d.data.source+'\n\n':'')+d.data.note;
    if(d.kind==='create_annotation')return [d.data.quote,d.data.note].filter(Boolean).join('\n\n');
    return '';
  }
  async function accept(d:Draft){
    const session=controller;
    await request('list');
    if(!drafts.some(x=>x.id===d.id&&x.markId===d.markId))return list('This draft expired or was already reviewed.');
    if(d.kind==='create_recall_deck'){
      await cloud({action:'accept',id:d.id,markId:d.markId});
    }else if(d.kind==='create_annotation'){
      const pos=await current();
      if(!valid()||session!==controller||!pos||pos.title!==d.data.title||pos.location!==d.data.location||
        (d.data.book&&pos.book!==d.data.book))throw Error('Open the original book at the requested position, then try again.');
      await hooks.annotate(pos.record,pos.location,d.data.note,d.data.quote||'',d.markId);
    }else if(d.kind==='send_document'||d.kind==='create_study_note'){
      await hooks.document(d.data.title,checkedMarkdown(markdown(d)));
    }else{
      const all=saved();
      if(!all.some(x=>x.draft.id===d.id))write([{draft:d,done:[]},...all]);
    }
    if(session!==controller||!valid())return;
    try{await request('remove',d.id);}
    catch{throw Error('Saved. Refresh and decline the draft if it still appears.');}
    tab=d.kind==='create_mind_map'||d.kind==='create_reading_plan'?'saved':'pending';
    list('Saved '+labels[d.kind].toLowerCase()+'.');
  }
  return check;
}
