import './knowledge.css';
import {knowledgePrompt} from '../../mcp-server/schema.ts';
import {shiftDay,formatDayLong} from '../journal';
import {action,type MemoryHooks} from './memory';
import {journalPassages} from './digests';
import {scrollChanges} from './scroll';
import {graph,listKnowledge,editKnowledge,fingerprint,type KnowledgeMap} from './knowledge';

function el<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls='') {
  const node=document.createElement(tag);
  node.textContent=text;
  node.className=cls;
  return node;
}

function citation(map:KnowledgeMap,id:string,h:MemoryHooks) {
  const ref=map.refs[id];
  const source=el('details');
  source.append(el('summary',[ref.title,ref.chapter,ref.estimated?'Estimated scrolling':'Logged'].filter(Boolean).join(' · ')));
  const preview=el('blockquote','Loading passage…');
  source.append(preview,action('Open in reader',()=>void h.open({...ref,day:map.date,kind:'Knowledge',text:''})
    .catch(()=>h.notify('Source unavailable.'))));
  source.ontoggle=async()=>{
    if (!source.open) return;
    try {
      const {passages}=await journalPassages(map.date,h.readText,ref.estimated);
      for (const p of passages) {
        if (p.bookId===ref.bookId && p.chapter===ref.chapter && p.estimated===ref.estimated &&
            await fingerprint(p.text)===map.hashes[id]) {
          preview.textContent=p.text;
          return;
        }
      }
      preview.textContent='This passage has changed or is no longer stored.';
    } catch {preview.textContent='Passage unavailable.';}
  };
  return source;
}

export function installKnowledge(root:HTMLElement,h:MemoryHooks,openDay:(date:string)=>void) {
  let day='',revision=0,scope='Day',selected='',maps:KnowledgeMap[]=[];
  const drafts=new Map<string,string>();
  function rediscover() {
    const section=el('section','','kn-history');
    section.append(el('h3','Rediscover'));
    const journal=h.journal(),annotations=h.annotations().filter(a=>a.kind==='Highlight');
    const dates=new Set([...Object.keys(journal),...maps.map(m=>m.date),...annotations.map(a=>a.day)]);
    const recent=[...dates].filter(d=>d<day).sort().reverse();
    const picks=new Set([...[-7,-30,-365].map(n=>shiftDay(day,n)).filter(d=>dates.has(d)),...recent.slice(0,3)]);
    for (const date of [...picks].slice(0,3)) {
      const highlight=annotations.find(a=>a.day===date);
      const saved=maps.find(m=>m.date===date);
      const row=el('div');
      row.append(action(formatDayLong(date),()=>openDay(date)),
        el('p',highlight?.text.slice(0,240) || saved?.title || Object.values(journal[date]?.books || {}).map(b=>b.title).join(' · ') || 'Journal entry'));
      if (highlight) row.append(action('Revisit highlight',()=>void h.open(highlight).catch(()=>h.notify('Source unavailable.'))));
      section.append(row);
    }
    if (!picks.size) section.append(el('p','Earlier readings and highlights will appear here.'));
    return section;
  }

  function render() {
    const top=el('div','','kn-bar');
    const prompt=knowledgePrompt(day);
    const copy=action('Copy Claude prompt',async()=>{
      try {await navigator.clipboard.writeText(prompt);h.notify('Knowledge prompt copied. Paste it into Claude.');}
      catch {
        const field=el('textarea');
        field.readOnly=true;field.value=prompt;top.after(field);field.select();
      }
    });
    top.append(el('h2','Knowledge'),copy,action('Read Connect',async()=>{await h.connection();if (!root.hidden) render();}));
    const bar=el('div','','kn-bar');
    root.replaceChildren(top,bar);
    for (const name of ['Day','Month','All time']) {
      const button=action(name,()=>{scope=name;render();});
      button.setAttribute('aria-pressed',String(scope===name));
      bar.append(button);
    }
    const displayed=maps.filter(m=>scope==='All time'||(scope==='Month'?m.date.startsWith(day.slice(0,7)):m.date===day));
    const vertices=graph(displayed);
    const keys=[...vertices.keys()].sort((a,b)=>vertices.get(b)!.books.size-vertices.get(a)!.books.size ||
      vertices.get(b)!.edges.length-vertices.get(a)!.edges.length || a.localeCompare(b));
    const caption=scope==='Day'?formatDayLong(day):scope==='Month'?day.slice(0,7):'All dates';
    bar.append(el('small',caption+' · '+vertices.size+' concepts'));
    const perms=h.permissions();
    if (!perms.enabled || !perms.logs || !perms.knowledge)
      root.append(el('p','To create maps, enable Read Connect, reading history, journal passages and saving knowledge maps.','kn-tip'));
    if (!keys.length) {
      root.append(el('h3','No maps for this period'),el('p','Copy the prompt and send it to Claude to connect ideas from '+day+'. Choose All time to explore earlier maps.'),rediscover());
      return;
    }
    if (!vertices.has(selected)) selected=keys[0];
    const focus=vertices.get(selected)!;
    const pick=el('select');
    pick.setAttribute('aria-label','Explore concept');
    for (const key of keys) {
      const v=vertices.get(key)!;
      pick.add(new Option(v.label+(v.books.size>1?' · '+v.books.size+' titles':''),key));
    }
    pick.value=selected;
    function visit(key:string) {
      selected=key;render();root.querySelector('select')?.focus();
    }
    pick.onchange=()=>visit(pick.value);
    bar.append(pick);
    const otherDays=graph(maps).get(selected)!.entries.filter(e=>!displayed.includes(e.map));
    const count=new Set(otherDays.map(e=>e.map.date)).size;
    if (count) bar.append(action('Explore on '+count+' more '+(count===1?'date':'dates'),()=>{scope='All time';render();}));
    const network=el('div','','kn-network');
    const center=el('div',focus.label,'kn-center');
    center.append(el('small',focus.books.size+' title'+(focus.books.size===1?'':'s')+' · '+focus.entries.length+' mention'+(focus.entries.length===1?'':'s')));
    network.append(center);
    const branches=el('div','','kn-branches');
    for (const edge of focus.edges) {
      const neighbor=vertices.get(edge.other)!;
      const cross=edge.cross;
      const branch=action('',()=>visit(edge.other));
      branch.append(el('small',(edge.outgoing?'→ ':'← ')+edge.relation),el('strong',neighbor.label));
      if (cross || scope!=='Day') branch.append(el('small',[cross?'Across titles':'',scope!=='Day'?edge.date:''].filter(Boolean).join(' · ')));
      branches.append(branch);
    }
    if (focus.edges.length) network.append(branches);
    root.append(network);
    for (const {map,concept} of focus.entries) {
      const entry=el('article');
      const header=el('div','','kn-bar');
      header.append(el('h3',map.title),action(map.date,()=>openDay(map.date)),action('Delete map',async()=>{
        if (!confirm('Delete this entire map and its observations?')) return;
        try {await editKnowledge(map);for (const c of map.concepts) drafts.delete(map.contextId+c.id);}
        catch {h.notify('Could not delete this map.');}
      }));
      entry.append(header,el('p',concept.description));
      for (const id of new Set(concept.sources)) entry.append(citation(map,id,h));
      const key=map.contextId+concept.id;
      const note=el('textarea');
      note.placeholder='Add a private observation…';
      note.setAttribute('aria-label','Personal observation');
      note.maxLength=4000;
      note.value=drafts.get(key) ?? (Object.prototype.hasOwnProperty.call(map.notes,concept.id)?map.notes[concept.id]:'');
      note.oninput=()=>drafts.set(key,note.value);
      const save=action('Save observation',async()=>{
        const text=note.value;
        try {
          await editKnowledge(map,{id:concept.id,text});
          if (drafts.get(key)===text) drafts.delete(key);
          h.notify('Observation saved on this desktop.');
        } catch {h.notify('Could not save observation.');}
      });
      entry.append(note,save);
      root.append(entry);
    }
    root.append(rediscover());
  }
  function show(date:string) {
    if (day!==date) {selected='';scope='Day';}
    day=date;
    const token=++revision;
    root.textContent='Loading knowledge maps…';
    void listKnowledge().then(result=>{
      if (token!==revision) return;
      maps=result;render();
    }).catch(()=>{if (token===revision) root.textContent='Could not load knowledge maps.';});
  }
  scrollChanges.addEventListener('purge',()=>{if (!root.hidden) show(day);});
  return {show,hide(){revision++;root.replaceChildren();maps=[];}};
}
