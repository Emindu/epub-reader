import './workspace.css';
import {installKnowledge} from './knowledgePanel';
import {knowledgeChanges,knowledgeDates} from './knowledge';
import {installRecall} from './recallPanel';
import {installDigestPanel} from './digestPanel';
import {digestChanges,digestDates} from './digests';
import {dayKey,shiftDay,parseDayKey,progressText,type DaySummary} from '../journal';
import {action,backupMemory,installMemory,type MemoryHooks} from './memory';
import {retention,scrollDates,scrollDay,setRetention,clearScroll} from './scroll';
import {tracker,sessions,modes,type Mode,type Session} from './sessions';

export function duration(seconds:number) {
  if (seconds<60) return seconds>0 && seconds<1?'<1s':Math.round(seconds)+'s';
  const m=Math.floor(seconds/60);
  const rest=Math.floor(seconds%60);
  return m>=60?Math.floor(m/60)+'h '+m%60+'m':m+'m'+(rest?' '+rest+'s':'');
}
const time=(ms:number)=>new Date(ms).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
const goalKey='read.desktop.dailyMinutes';
const goal=()=>Number(localStorage.getItem(goalKey)) || 30;
const labels:Mode[]=['read','listen','focus'];
const total=(s:Session[])=>s.reduce((n,r)=>n+r.seconds,0);

export function installWorkspace(h:MemoryHooks) {
  const digest=installDigestPanel(h);
  const root=document.getElementById('journal-modal')!;
  root.classList.add('jw');
  const get=(selector:string)=>root.querySelector<HTMLElement>(selector)!;
  const body=get('.journal-body');
  const main=document.createElement('section');
  main.className='jw-main';
  main.append(get('.journal-nav'),get('.journal-week'),get('#journal-content'));
  const rail=document.createElement('aside');
  rail.className='jw-rail';
  rail.innerHTML='<div class="jw-calendar"></div><div class="jw-goal"></div>'+
    '<details class="jw-storage"><summary>Storage & privacy</summary>'+
    '<label>Keep scrolling passages<select aria-label="Scrolling retention"><option value="30">30 days</option>'+
    '<option value="90">90 days</option><option value="365">One year</option><option value="0">Forever</option></select></label>'+
    '<p>Applies only to scrolling passages on this desktop. Saved digests remain until deleted separately.</p>'+
    '<p class="jw-size" role="status"></p><button class="jw-link" data-backup>Export journal backup</button>'+
    '<p>JSON includes knowledge maps and observations, private reflections, recall decks and scores, digests, sessions, annotations and passages.</p>'+
    '<button class="jw-link" data-clear>Clear all scrolling passages</button></details>';
  const side=document.createElement('aside');
  side.className='jw-side';
  side.innerHTML='<div class="jw-modes"></div><div class="jw-words" hidden></div>';
  side.append(get('.journal-reflection'));
  const memory=document.createElement('section');
  memory.className='jw-memory';
  memory.hidden=true;
  const recall=document.createElement('section');
  recall.className='jw-recall';
  recall.hidden=true;
  const knowledge=document.createElement('section');
  knowledge.hidden=true;
  knowledge.className='jw-knowledge';
  body.append(rail,main,side,memory,recall,knowledge);
  const tabs=document.createElement('nav');
  tabs.setAttribute('aria-label','Journal views');
  tabs.className='jw-tabs';
  get('.modal-header-left').after(tabs);
  let selected=dayKey(),month=selected.slice(0,7),revision=0;
  const search=installMemory(memory,h,choose);
  const dayTab=action('Day',()=>{view('day');h.select(selected);});
  const memoryTab=action('Reading memory',()=>view('memory'));
  const recallTab=action('Recall',()=>view('recall'));
  const practice=installRecall(recall,recallTab,h);
  const compact=action('Compact',()=>{
    const on=root.classList.toggle('jw-compact');
    compact.textContent=on?'Full view':'Compact';
    compact.setAttribute('aria-pressed',String(on));
  });
  const knowledgeTab=action('Knowledge',()=>view('knowledge'));
  const explorer=installKnowledge(knowledge,h,date=>{view('day');choose(date);});
  tabs.append(dayTab,recallTab,knowledgeTab,memoryTab);
  get('.modal-header-right').prepend(compact);
  function view(name:'day'|'memory'|'recall'|'knowledge') {
    const browse=name==='memory';
    root.classList.toggle('jw-browse',browse);
    dayTab.setAttribute('aria-pressed',String(name==='day'));
    recallTab.setAttribute('aria-pressed',String(name==='recall'));
    memoryTab.setAttribute('aria-pressed',String(browse));
    memory.hidden=!browse;
    main.hidden=side.hidden=name!=='day';
    knowledgeTab.setAttribute('aria-pressed',String(name==='knowledge'));
    knowledge.hidden=name!=='knowledge';
    if (knowledge.hidden) explorer.hide(); else explorer.show(selected);
    recall.hidden=name!=='recall';
    if (!recall.hidden) practice.show(selected); else practice.hide();
    if (browse) search.show(); else search.hide();
    body.scrollTop=0;
  }
  function choose(day:string) {
    month=day.slice(0,7);
    if (!knowledge.hidden) {explorer.show(day);body.scrollTop=0;}
    else if (recall.hidden) view('day');
    else {practice.show(day);body.scrollTop=0;}
    h.select(day);
  }
  const storage=get('.jw-storage') as HTMLDetailsElement;
  const select=storage.querySelector('select')!;
  select.value=String(retention());
  async function usage() {
    const output=get('.jw-size');
    output.textContent='Measuring scrolling history…';
    try {
      const days=await scrollDates();
      let bytes=0;
      for (const day of days) bytes+=new Blob([JSON.stringify(await scrollDay(day))]).size;
      output.textContent=days.length+' days saved · '+(bytes>1048576?(bytes/1048576).toFixed(1)+' MB':Math.ceil(bytes/1024)+' KB')+' of scrolling data';
    } catch {output.textContent='Storage details unavailable.';}
  }
  storage.ontoggle=()=>{if (storage.open) void usage();};
  function refresh() {
    h.select(selected);
    if (!memory.hidden) search.show();
    if (!knowledge.hidden) explorer.show(selected);
    if (storage.open) void usage();
  }
  select.onchange=async()=>{
    const n=Number(select.value);
    if (n && (!retention() || n<retention()) && !confirm('Delete scrolling passages older than '+n+' days on this desktop?')) {
      select.value=String(retention());return;
    }
    try { await setRetention(n);refresh(); }
    catch {select.value=String(retention());h.notify('Could not update retention.');}
  };
  let readingSeconds=0;
  let wordTotals={logged:0,scroll:0};
  function wordCounts(counts:typeof wordTotals) {
    wordTotals=counts;
    const panel=get('.jw-words');
    panel.hidden=!counts.logged && !counts.scroll;
    panel.innerHTML='<h4>Passage coverage</h4>';
    if (counts.logged) panel.insertAdjacentHTML('beforeend','<strong>'+counts.logged.toLocaleString()+'</strong> logged words<br>');
    if (counts.scroll) panel.insertAdjacentHTML('beforeend','<strong>'+counts.scroll.toLocaleString()+'</strong> visible words'+
      (readingSeconds>=60?'<p>About '+Math.round(counts.scroll*60/readingSeconds)+' visible words per reading minute.</p>':''));
    panel.insertAdjacentHTML('beforeend','<p>Visible text is estimated and may overlap logged text.</p>');
  }
  get('[data-backup]').onclick=async e=>{
    const button=e.currentTarget as HTMLButtonElement;
    button.disabled=true;
    try { if (await backupMemory(h)) h.notify('Journal backup saved'); }
    catch {h.notify('Could not save the backup.');}
    finally {button.disabled=false;}
  };
  get('[data-clear]').onclick=async()=>{
    if (!confirm('Delete all scrolling passages on this desktop? Other journal entries will stay intact.')) return;
    try {await clearScroll();refresh();} catch {h.notify('Could not clear scrolling passages.');}
  };

  function calendar() {
    const cal=get('.jw-calendar');
    const first=parseDayKey(month+'-01');
    const journal=h.journal();
    const today=dayKey();
    const heading=document.createElement('div');
    const name=document.createElement('strong');
    name.textContent=first.toLocaleDateString(undefined,{month:'long',year:'numeric'});
    function mover(dir:number) {
      const b=action(dir<0?'‹':'›',()=>{
        first.setMonth(first.getMonth()+dir);
        month=dayKey(first).slice(0,7);
        calendar();
      });
      b.setAttribute('aria-label',dir<0?'Previous month':'Next month');
      b.disabled=dir>0 && month>=today.slice(0,7);
      return b;
    }
    heading.append(mover(-1),name,mover(1));
    const grid=document.createElement('div');
    grid.className='jw-grid';
    for (const c of 'MTWTFSS') {
      const label=document.createElement('span');label.textContent=c;grid.append(label);
    }
    const cells=new Map<string,HTMLButtonElement>();
    const start=shiftDay(dayKey(first),-((first.getDay()+6)%7));
    for (let i=0;i<42;i++) {
      const date=shiftDay(start,i);
      const b=action(String(Number(date.slice(-2))),()=>choose(date));
      b.disabled=date>today;
      b.setAttribute('aria-label',date);
      b.setAttribute('aria-pressed',String(date===selected));
      b.classList.toggle('outside',!date.startsWith(month));
      if (date===today) b.setAttribute('aria-current','date');
      const d=journal[date];
      if (d) {
        const seconds=Object.values(d.books).reduce((s,item)=>s+item.seconds,0);
        if (seconds || d.reflection || d.aiReflection) b.classList.add('recorded');
        if (seconds) b.title=duration(seconds)+' read';
      }
      grid.append(b);cells.set(date,b);
    }
    cal.replaceChildren(heading,grid,action('Jump to today',()=>choose(dayKey())));
    const mark=(days:string[])=>days.forEach(d=>cells.get(d)?.classList.add('recorded'));
    mark(h.logDays());
    void knowledgeDates().then(mark).catch(()=>{});
    void digestDates().then(mark).catch(()=>{});
    void scrollDates().then(mark).catch(()=>{});
  }
  knowledgeChanges.addEventListener('change',()=>{
    if (root.hidden) return;
    calendar();
    if (!knowledge.hidden) explorer.show(selected);
    if (!memory.hidden) search.show();
  });
  digestChanges.addEventListener('change',()=>{
    if (root.hidden) return;
    calendar();
    if (!memory.hidden) search.show();
  });
  function goalPanel(s:DaySummary) {
    const panel=get('.jw-goal');
    const pct=Math.floor(s.totalSeconds/60/goal()*100);
    const prev=h.journal()[shiftDay(s.key,-1)];
    const delta=s.totalSeconds-Object.values(prev?.books || {}).reduce((n,b)=>n+b.seconds,0);
    panel.innerHTML='<h4>Daily goal</h4><div><strong>'+pct+'%</strong><label><input aria-label="Daily goal minutes" type="number" min="1" max="1440" value="'+goal()+'"> min</label></div>'+
      '<progress max="100" value="'+Math.min(100,pct)+'"></progress><p>'+
      (prev?duration(Math.abs(delta))+(delta<0?' less':' more')+' than the day before':'Set a target in minutes')+'</p>';
    const input=panel.querySelector('input')!;
    input.onchange=()=>{
      if (input.value && input.checkValidity()) localStorage.setItem(goalKey,input.value);
      goalPanel(s);
    };
  }
  function timeline(s:DaySummary,rows:Session[],host:HTMLElement) {
    const modesPanel=get('.jw-modes');
    modesPanel.innerHTML='<h4>Reading modes</h4>';
    const bar=document.createElement('div');
    bar.className='jw-bar';
    modesPanel.append(bar);
    const sums=labels.map(mode=>total(rows.filter(r=>r.mode===mode)));
    readingSeconds=sums[0];
    wordCounts(wordTotals);
    const unknown=Math.max(0,s.totalSeconds-total(rows));
    if (unknown>=1) sums.push(unknown);
    sums.forEach((seconds,i)=>{
      const part=document.createElement('span');
      part.style.flex=String(seconds);
      part.className='jw-tone-'+i;
      if (seconds>0) bar.append(part);
      const line=document.createElement('div');
      line.className='jw-mode jw-tone-'+i;
      line.append(i<3?modes[labels[i]]:'Unclassified');
      const value=document.createElement('strong');
      value.textContent=duration(seconds);line.append(value);modesPanel.append(line);
    });
    if (unknown>=1) modesPanel.insertAdjacentHTML('beforeend','<p>Older and synced reading may have no mode details.</p>');
    const completed=s.books.filter(b=>b.startProgress<.99 && b.endProgress>=.99).length;
    if (completed) modesPanel.insertAdjacentHTML('beforeend','<p>'+completed+' reached 99% or more.</p>');
    if (!rows.length) return;
    const periods=['Morning','Afternoon','Evening','Night'];
    const seconds=[0,0,0,0];
    for (const row of rows) {
      const hour=new Date(row.start).getHours();
      seconds[hour<5 || hour>=22?3:hour<12?0:hour<17?1:2]+=row.seconds;
    }
    const peak=seconds.indexOf(Math.max(...seconds));
    modesPanel.insertAdjacentHTML('beforeend','<p>Most active · '+periods[peak]+' · '+duration(seconds[peak])+'</p>');
    const heading=document.createElement('h4');
    heading.textContent='Session timeline · '+rows.length;
    host.append(heading);
    for (const r of rows) {
      const article=document.createElement('article');
      article.className='jw-session jw-tone-'+labels.indexOf(r.mode);
      const at=document.createElement('time');
      at.textContent=time(r.start);at.title=time(r.start)+' – '+time(r.end);
      const info=document.createElement('div');
      const title=document.createElement('strong');
      title.textContent=r.title;
      const details=document.createElement('p');
      details.textContent=[modes[r.mode],duration(r.seconds),Math.round(r.startProgress*100)+'% → '+Math.round(r.progress*100)+'%',...r.chapters.filter(c=>c!==r.title)].join(' · ');
      info.append(title,details);
      const passages=action('Day’s passages',()=>{
        const filter=root.querySelector<HTMLInputElement>('.jr-filters input')!;
        root.querySelector<HTMLSelectElement>('.jr-filters select')!.value='';
        filter.value=r.title;
        filter.dispatchEvent(new Event('input'));
        filter.scrollIntoView({block:'center'});
      });
      passages.hidden=true;
      passages.dataset.book=r.bookId;
      info.append(passages);
      const jump=(location:string)=>void h.open({...r,location,kind:'Session',text:''}).catch(()=>h.notify('Source unavailable in this library.'));
      if (r.startLocation && r.startLocation!==r.location) info.append(action('Session start',()=>jump(r.startLocation)));
      const open=action('Resume',()=>jump(r.location));
      article.append(at,info,open);
      host.append(article);
    }
    linkPassages();
  }
  let available=new Set<string>();
  function linkPassages(ids?:string[]) {
    if (ids) available=new Set(ids);
    root.querySelectorAll<HTMLButtonElement>('.jw-session [data-book]').forEach(b=>b.hidden=!available.has(b.dataset.book!));
  }
  function render(s:DaySummary) {
    const token=++revision;
    if (selected!==s.key || root.dataset.opened!=='yes') {
      month=s.key.slice(0,7);
      body.scrollTop=0;
    }
    selected=s.key;
    wordTotals={logged:0,scroll:0};
    available.clear();
    root.dataset.opened='yes';
    calendar();goalPanel(s);
    const area=document.createElement('section');
    area.className='jw-timeline';
    get('.journal-tiles').after(area);
    void digest(s.key,get('.journal-tiles'));
    get('.journal-tile b').textContent=duration(s.totalSeconds);
    get('.journal-books')?.querySelectorAll('li').forEach((li,i)=>{
      const b=s.books[i];
      const meta=li.querySelector<HTMLElement>(':scope > .journal-muted');
      if (meta) meta.textContent=duration(b.seconds)+' · '+progressText(b);
      li.querySelector('.journal-book-head')?.append(action('Open',()=>void h.open({bookId:b.id,day:s.key,
        title:b.title,text:'',kind:'Title'}).catch(()=>h.notify('Source unavailable in this library.'))));
    });
    timeline(s,[],area);
    void sessions(s.key).then(rows=>{if (token===revision) timeline(s,rows,area);})
      .catch(()=>{area.textContent='Session history unavailable.';});
  }
  view('day');
  return {render,refresh,wordCounts,linkPassages,duration,...tracker(h.notify),close(){
    root.dataset.opened='no';view('day');
  }};
}
