import {dayKey, type DayReadText, type Journal} from '../journal';
import {scrollDates,scrollDay,removeEntry,type Entry} from './scroll';
import {sessions} from './sessions';
import {digestText,listDigests} from './digests';
import {listKnowledge} from './knowledge';
import {listDecks} from './recallStore';

export function locations(section:object) {
  return (section as {desktopLocations?:Record<number,string>}).desktopLocations;
}

export type Item={day:string;kind:string;title:string;text:string;bookId?:string;chapter?:string;location?:string;entry?:Entry};
export type MemoryHooks={
  connection:()=>Promise<void>;
  permissions:()=>{enabled:boolean;logs:boolean;scroll:boolean;digests:boolean;recall:boolean;knowledge:boolean};
  journal:()=>Journal; readText:(day:string)=>DayReadText; logDays:()=>string[];
  annotations:()=>Item[]; select:(day:string)=>void; notify:(text:string)=>void;
  open:(item:Item)=>Promise<void>; backup:(json:string)=>Promise<boolean>;
};
export function action(label:string,run:()=>void) {
  const b=document.createElement('button');
  b.type='button';
  b.className='jw-link';
  b.textContent=label;
  b.onclick=run;
  return b;
}

export function passageActions(node:HTMLElement,item:Item,hooks:MemoryHooks,refresh:()=>void) {
  const bar=document.createElement('div');
  bar.className='jw-actions';
  if (item.bookId) bar.append(action(item.location?'Go to position':'Open source',()=>{
    void hooks.open(item).catch(()=>hooks.notify('Source unavailable in this library.'));
  }));
  bar.append(action('Copy',async()=>{
    try { await navigator.clipboard.writeText(item.text);hooks.notify('Passage copied'); }
    catch { hooks.notify('Clipboard unavailable.'); }
  }));
  if (item.entry) bar.append(action('Delete passage',async()=>{
    if (!window.confirm('Remove this scrolling passage from this desktop? The original book is unchanged.')) return;
    try { await removeEntry(item.day,item.entry!);refresh(); }
    catch { hooks.notify('Could not delete passage.'); }
  }));
  node.append(bar);
}

export async function backupMemory(h:MemoryHooks) {
  const scrolling:Record<string,Entry[]>={};
  for (const date of await scrollDates()) scrolling[date]=(await scrollDay(date)).entries;
  const passages=Object.fromEntries(h.logDays().map(day=>[day,h.readText(day)]));
  return h.backup(JSON.stringify({version:1,created:new Date(),journal:h.journal(),sessions:await sessions(),
    passages,scrolling,digests:await listDigests(),recallDecks:await listDecks(),knowledgeMaps:await listKnowledge(),annotations:h.annotations()},null,2));
}

export function installMemory(host:HTMLElement,h:MemoryHooks,showDay:(day:string)=>void) {
  host.innerHTML='<h2>Reading memory</h2><p>Search your journal, saved passages and annotations across days.</p>'+
    '<form><input type="search" placeholder="Search words, titles or chapters" aria-label="Search all days">'+
    '<select aria-label="Memory type"><option value="">All sources</option>'+
    ['Normal reading','Logged passage','Highlight','Note','Vocabulary','Reflection','Daily digest','Knowledge','Title'].map(x=>'<option>'+x+'</option>').join('')+
    '</select><button class="jw-primary">Search</button>'+
    '<div class="jw-dates"><label>From <input type="date" name="from"></label><label>To <input type="date" name="to"></label></div></form>'+
    '<p class="jw-count" role="status"></p><div class="jw-hits"></div>';
  const form=host.querySelector('form')!;
  const query=host.querySelector('input')!;
  const source=host.querySelector('select')!;
  const from=form.elements.namedItem('from') as HTMLInputElement;
  const to=form.elements.namedItem('to') as HTMLInputElement;
  const count=host.querySelector<HTMLElement>('.jw-count')!;
  const results=host.querySelector<HTMLElement>('.jw-hits')!;
  let version=0,timer=0;
  async function search() {
    const token=++version;
    const q=query.value.trim().toLowerCase();
    results.replaceChildren();
    if (from.value && to.value && from.value>to.value) {count.textContent='Choose a start date before the end date.';return;}
    count.textContent='Searching…';
    const journal=h.journal();
    const logs=new Set(h.logDays());
    const annotations=new Map<string,Item[]>();
    for (const a of h.annotations()) {
      if (!annotations.has(a.day)) annotations.set(a.day,[]);
      annotations.get(a.day)!.push(a);
    }
    let unavailable=false;
    if (!source.value || source.value==='Daily digest') {
      for (const d of await listDigests().catch(()=>{unavailable=true;return [];})) {
        if (!annotations.has(d.date)) annotations.set(d.date,[]);
        annotations.get(d.date)!.push({day:d.date,kind:'Daily digest',title:'Daily digest',text:digestText(d)});
      }
    }
    if (!source.value || source.value==='Knowledge') {
      for (const m of await listKnowledge().catch(()=>{unavailable=true;return [];})) {
        if (!annotations.has(m.date)) annotations.set(m.date,[]);
        annotations.get(m.date)!.push({day:m.date,kind:'Knowledge',title:m.title,
          text:[...m.concepts.flatMap(c=>[c.label,c.description]),...m.links.map(l=>l.relation),...Object.values(m.notes)].join(' · ')});
      }
    }
    const saved=new Set(await scrollDates().catch(()=>{unavailable=true;return [] as string[];}));
    const days=[...new Set([...Object.keys(journal),...logs,...annotations.keys(),...saved])]
      .filter(k=>(!from.value || k>=from.value) && (!to.value || k<=to.value)).sort().reverse();
    const hits:Item[]=[];
    function add(item:Item) {
      if (source.value && source.value!==item.kind) return;
      if (!q || [item.text,item.title,item.chapter].some(s=>s?.toLowerCase().includes(q))) hits.push(item);
    }
    for (const day of days) {
      if (token!==version) return;
      const d=journal[day];
      for (const text of [d?.reflection,d?.aiReflection]) if (text) add({day,kind:'Reflection',title:'Daily reflection',text});
      for (const a of annotations.get(day) || []) add(a);
      for (const book of Object.values(d?.books || {}))
        add({day,kind:'Title',title:book.title,text:[book.author,...book.sections].filter(Boolean).join(' · '),bookId:book.id});
      if (logs.has(day)) for (const [bookId,b] of Object.entries(h.readText(day))) {
        for (const section of b.sections) section.parts.forEach((text,i)=>
          add({day,bookId,kind:'Logged passage',title:b.title,chapter:section.label,text,location:locations(section)?.[i]}));
      }
      if (saved.has(day) && (!source.value || source.value==='Normal reading')) {
        const log=await scrollDay(day).catch(()=>{unavailable=true;return null;});
        for (const entry of log?.entries || []) add({...entry,day,kind:'Normal reading',entry});
      }
    }
    if (token!==version) return;
    count.textContent=(hits.length?hits.length.toLocaleString()+(hits.length===1?' result':' results'):'No matches')+
      (unavailable?' · Some local history is unavailable.':'');
    let index=0;
    function more() {
      for (const item of hits.slice(index,index+30)) {
        const row=document.createElement('article');
        const head=document.createElement('div');
        head.append(action(item.day,()=>showDay(item.day)),' · '+item.kind);
        const title=document.createElement('h3');
        title.textContent=item.title+(item.chapter && item.chapter!==item.title?' · '+item.chapter:'');
        const body=document.createElement('p');
        const i=q?item.text.toLowerCase().indexOf(q):-1;
        const start=Math.max(0,i-100),end=Math.max(280,i+q.length+140);
        if (i>=0) {
          const mark=document.createElement('mark');
          mark.textContent=item.text.slice(i,i+q.length);
          body.append((start?'…':'')+item.text.slice(start,i),mark,item.text.slice(i+q.length,end));
        } else body.textContent=item.text.slice(0,end);
        if (start || end<item.text.length) body.append(end<item.text.length?'… ':' ',action('Show full text',()=>{body.textContent=item.text;}));
        row.append(head,title,body);
        passageActions(row,item,h,()=>{void search();});
        results.append(row);
      }
      index+=30;
      if (index<hits.length) {
        const next=action('Show more',()=>{next.remove();more();});
        results.append(next);
      }
    }
    more();
  }
  function run() {
    window.clearTimeout(timer);
    void search().catch(()=>{count.textContent='Some entries could not be loaded. Try again.';});
  }
  form.onsubmit=e=>{e.preventDefault();run();};
  source.onchange=from.onchange=to.onchange=run;
  query.oninput=()=>{version++;window.clearTimeout(timer);timer=window.setTimeout(run,300);};
  return {show(){from.max=to.max=dayKey();query.focus();run();},
    hide(){version++;window.clearTimeout(timer);results.replaceChildren();}};
}
