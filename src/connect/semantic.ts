import type {Sync} from '../sync';
type Reader=Pick<Sync,'readerAccount'|'liveRequest'>;
type State={enabled:boolean;unavailable?:boolean;passages:number;books:number;links:number;remaining:number;skipped:number;limited:boolean};
type Action='enable'|'disable'|'step'|'status'|'scan';

export function semanticIndex(sync:Reader){
  let account:string|undefined,controller:AbortController|undefined,timer:number|undefined;
  let state:State|undefined,error='',running=false;
  let render=()=>{};
  const key=()=>'read.connect.index.'+account;
  function schedule(delay:number){
    window.clearTimeout(timer);
    timer=window.setTimeout(()=>void update(state?.remaining?'step':'scan'),delay);
  }
  async function update(action:Action){
    if(!account||sync.readerAccount!==account||running)return;
    const session=controller=new AbortController();
    window.clearTimeout(timer);
    error='';running=true;render();
    try{
      const response=await sync.liveRequest('semantic',{action},session.signal);
      if(!response.ok)throw Error();
      const result:State=await response.json();
      if(session!==controller||sync.readerAccount!==account)return;
      state=result;
      if(result.enabled){
        localStorage.setItem(key(),'1');
        schedule(result.remaining?800:600000);
      }else if(!result.unavailable)localStorage.removeItem(key());
    }catch{
      if(session!==controller)return;
      error='Index update paused. Classic search is still available.';
      if(localStorage.getItem(key()))schedule(60000);
    }finally{
      if(session===controller){running=false;render();}
    }
  }
  function reset(){
    if(account===sync.readerAccount)return;
    controller?.abort();controller=undefined;window.clearTimeout(timer);
    state=undefined;running=false;account=sync.readerAccount;error='';render=()=>{};
    if(account&&localStorage.getItem(key()))schedule(4000);
  }
  function mount(host:HTMLElement){
    reset();
    const box=document.createElement('div');box.className='ci-index';
    const label=document.createElement('strong'),info=document.createElement('p'),controls=document.createElement('div');
    controls.className='ci-controls';
    box.append(label,info,controls);host.append(box);
    function control(title:string,click:()=>void){
      const b=document.createElement('button');b.type='button';b.textContent=title;b.onclick=click;controls.append(b);
    }
    render=()=>{
      if(!box.isConnected){render=()=>{};return;}
      controls.replaceChildren();
      label.textContent='Semantic memory';
      if(error||state?.unavailable){
        info.textContent=error||'Semantic indexing unavailable. Using classic search.';
        control('Retry',()=>void update('status'));
      }else if(!state)info.textContent='Checking index…';
      else if(!state.enabled){
        info.textContent='Index synced books, articles and notes privately in Read Cloud. Connected AI clients can search excerpts, including unread pages. Updates run while Read is open.';
        if(!running)control('Enable indexing',()=>void update('enable'));
      }else{
        const s=state;
        info.textContent=s.books+(s.books===1?' book · ':' books · ')+s.passages+(s.passages===1?' passage · ':' passages · ')+s.links+' links'+
          (s.remaining?' · '+s.remaining+' records remaining':' · Scan complete')+
          (s.skipped?' · '+s.skipped+' unavailable or unsupported files':'')+
          (s.limited?' · Index limit reached':'')+'. Search again to include new results.';
        if(!running)control('Check for updates',()=>void update('scan'));
      }
      if(state?.enabled)control('Erase index',()=>{
        if(!confirm('Disable semantic search and erase the cloud index for all devices? Books, annotations and saved cards will remain.'))return;
        controller?.abort();running=false;
        void update('disable');
      });
    };
    render();void update('status');
  }
  reset();
  return {reset,mount};
}
