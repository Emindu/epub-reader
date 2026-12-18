import type { DayReadText } from '../journal';
import { clearScroll, scrollDay, retention, type Entry } from './scroll';
import { installWorkspace } from './workspace';
import { locations, passageActions, type MemoryHooks } from './memory';

type Group = { id:string; title:string; source:'logged'|'scroll'; chapter:string; parts:string[]; entries?:Entry[]; anchors?:Map<string,string> };

export async function dayGroups(day:string,ledger:DayReadText) {
  const groups:Group[]=[];
  for (const [id,book] of Object.entries(ledger)) {
    for (const section of book.sections) {
      const links=locations(section);
      const anchors=links && new Map(section.parts.map((p,i)=>[p,links[i]]));
      if (section.parts.length) groups.push({id,title:book.title,source:'logged',chapter:section.label,parts:section.parts,anchors});
    }
  }
  const log=await scrollDay(day).catch(()=>null);
  for (const entry of log?.entries ?? []) {
    const last=groups[groups.length-1];
    if (last?.source==='scroll' && last.id===entry.bookId && last.chapter===entry.chapter) {
      last.parts.push(entry.text);
      last.entries?.push(entry);
    } else groups.push({id:entry.bookId,title:entry.title,source:'scroll',chapter:entry.chapter,parts:[entry.text],entries:[entry]});
  }
  return {groups,unavailable:!log,capped:log?.capped};
}

export function journalPanel(local:()=>boolean,sharing:()=>boolean,setLocal:(enabled:boolean)=>void,notify:(s:string)=>void,hooks:MemoryHooks) {
  const workspace=installWorkspace(hooks);
  async function render(host:HTMLElement,day:string,ledger:DayReadText,bookIds:string[]) {
    host.innerHTML='<h4>Reading passages</h4>'+
      '<label class="jr-capture"><input type="checkbox"> Save normal reading even when Read Connect is off</label>'+
      '<p class="journal-muted jr-privacy"></p><p class="journal-muted jr-status" role="status"></p>'+
      '<div class="jr-filters" hidden><input type="search" aria-label="Search passages" placeholder="Search titles, chapters and text">'+
      '<select aria-label="Passage source"><option value="">All passages</option><option value="logged">Read-aloud, focus & selections</option><option value="scroll">Normal reading</option></select></div>'+
      '<div class="jr-results"></div><button type="button" class="ghost-btn jr-delete" hidden>Delete this day’s scrolling passages</button>';
    const toggle=host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    const privacy=host.querySelector<HTMLElement>('.jr-privacy')!;
    function state() {
      toggle.checked=local();
      privacy.textContent='Visible text is an estimate. Saved on this desktop '+(retention()?'for '+retention()+' days. ':'until deleted. ')+
        (sharing()?'Read Connect is also recording and sharing saved passages.':
          'Sharing is off. Enabling scrolling access in Read Connect will share saved passages.');
    }
    state();
    toggle.onchange=()=>{
      try { setLocal(toggle.checked); }
      catch { notify('Could not save the capture preference.'); }
      state();
    };
    const {groups,capped,unavailable}=await dayGroups(day,ledger);
    // A new day or sync refresh replaces the host before the database read finishes.
    if (!host.isConnected) return;
    const content=host.parentElement!;
    const words={logged:0,scroll:0};
    for (const g of groups) for (const p of g.parts) words[g.source]+=p.match(/\S+/g)?.length ?? 0;
    workspace.wordCounts(words);
    workspace.linkPassages(groups.map(g=>g.id));
    const total=new Set([...bookIds,...groups.map(g=>g.id)]).size;
    if (total) content.querySelector('.journal-empty')?.remove();
    const tile=content.querySelector<HTMLElement>('.journal-tile:nth-child(2)');
    if (tile) {
      tile.querySelector('b')!.textContent=String(total);
      tile.querySelector('span')!.textContent=total===1?'title':'titles';
    }
    host.querySelector('.jr-status')!.textContent=unavailable?'Scrolling history is unavailable.':
      capped?'The daily scrolling limit was reached. Some text may be missing.':'';
    if (!groups.length) return;
    host.querySelector<HTMLElement>('.jr-filters')!.hidden=false;
    const search=host.querySelector<HTMLInputElement>('input[type=search]')!;
    const source=host.querySelector('select')!;
    const results=host.querySelector<HTMLElement>('.jr-results')!;
    function list() {
      const query=search.value.trim().toLowerCase();
      const books=new Map<string,Group[]>();
      for (const g of groups) {
        if (source.value && source.value!==g.source) continue;
        const parts=!query || (g.title+' '+g.chapter).toLowerCase().includes(query) ? g.parts :
          g.parts.filter(p=>p.toLowerCase().includes(query));
        if (!parts.length) continue;
        if (!books.has(g.id)) books.set(g.id,[]);
        books.get(g.id)!.push({...g,parts});
      }
      results.replaceChildren();
      if (!books.size) results.textContent='No matching passages.';
      for (const sections of books.values()) {
        const row=document.createElement('details');
        row.className='journal-read';
        row.open=!!query;
        const summary=document.createElement('summary');
        const title=document.createElement('strong');
        title.textContent=sections[0].title;
        summary.append(title);
        row.append(summary);
        const counts={logged:0,scroll:0};
        for (const g of sections) {
          const h=document.createElement('h5');
          const label=g.source==='scroll'?'Normal reading · estimated':'Read-aloud, focus or selection';
          h.textContent=g.chapter && g.chapter!==g.title ? label+' · '+g.chapter : label;
          row.append(h);
          for (const part of g.parts) {
            counts[g.source]+=part.match(/\S+/g)?.length ?? 0;
            const p=document.createElement('p');
            p.textContent=part;
            row.append(p);
            const entry=g.entries?.find(e=>e.text===part);
            passageActions(row,{day,bookId:g.id,title:g.title,chapter:g.chapter,kind:g.source,text:part,entry,location:entry?.location || g.anchors?.get(part)},hooks,workspace.refresh);
          }
        }
        const meta=document.createElement('span');
        meta.className='journal-muted';
        meta.textContent=' · '+[counts.logged && counts.logged.toLocaleString()+' logged words',
          counts.scroll && counts.scroll.toLocaleString()+' visible words'].filter(Boolean).join(' · ');
        summary.append(meta);
        results.append(row);
      }
    }
    search.oninput=source.onchange=list;
    list();
    const remove=host.querySelector<HTMLButtonElement>('.jr-delete')!;
    remove.hidden=!groups.some(g=>g.source==='scroll');
    remove.onclick=async ()=>{
      if (!window.confirm('Delete scrolling passages for '+day+' on this desktop? Other journal entries will remain.')) return;
      try {
        await clearScroll(day);
        if (host.isConnected) workspace.refresh();
      } catch { notify('Could not delete these passages.'); }
    };
  }
  return {render,dayGroups,workspace};
}
