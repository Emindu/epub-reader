import { dayKey, dayRange, parseDayKey, shiftDay, formatDayLong, type Journal } from './platform/journal';
import type { createJournalActivity, JournalItem } from './journal-activity';

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const duration = (ms: number) => ms < 60000 ? Math.floor(ms / 1000) + 's' :
  (ms >= 3600000 ? Math.floor(ms / 3600000) + 'h ' : '') + Math.floor(ms / 60000) % 60 + 'm';

function add<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text = '', cls = '') {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  parent.append(el);
  return el;
}

let bucket = 'Added';
let period = '7 days';

export function renderExplore(root: HTMLElement, panel: string, date: string, journal: Journal,
  library: JournalItem[], activity: ReturnType<typeof createJournalActivity>, select: (day: string) => void) {
  root.replaceChildren();
  const [start, end] = dayRange(date);
  const onDay = (at = 0) => at >= start && at < end;
  const books = journal[date]?.books || {};
  const items = new Map(library.map(item => [item.id, item]));
  const seconds = (key: string) => Object.values(journal[key]?.books || {}).reduce((n,b) => n + b.seconds, 0);
  const redraw = () => renderExplore(root, panel, date, journal, library, activity, select);
  function choices(options: string[], value: string, change: (v: string) => void) {
    const controls = add(root, 'div', '', 'jx-options');
    for (const option of options) {
      const button = add(controls, 'button', option);
      button.setAttribute('aria-pressed', String(option === value));
      button.onclick = () => { change(option); redraw(); };
    }
  }
  function row(id: string, label: string, detail: string) {
    const item = items.get(id);
    const button = add(root, 'button', '', 'jx-row');
    button.disabled = !item;
    button.onclick = () => activity.open(id);
    add(button, 'span', label);
    const copy = add(button, 'div');
    add(copy, 'strong', item?.title || books[id]?.title || 'Removed title');
    add(copy, 'small', detail);
    if (item) add(button, 'span', '→');
  }

  if (panel === 'timeline') {
    add(root, 'h3', 'Reading timeline');
    const runs = activity.segments.filter(r => r.day ? r.day === date : onDay(r.start));
    const events = runs.map(r => ({ id:r.id, at:r.start, detail:
      r.mode[0].toUpperCase() + r.mode.slice(1) + ' · ' + duration(r.end-r.start) + ' · Until ' + clock(r.end) + (r.remote ? ' · Other device' : '') }));
    for (const item of library) {
      if (onDay(item.addedAt)) events.push({id:item.id, at:item.addedAt, detail:'Added to library'});
      if (item.finishedAt && onDay(item.finishedAt)) events.push({id:item.id, at:item.finishedAt, detail:'Marked finished'});
    }
    for (const event of events.sort((a,b) => a.at-b.at)) row(event.id, clock(event.at), event.detail);
    if (!events.length) add(root, 'p', 'No timed events for this date.');
    add(root, 'p', 'Times use this browser’s clock. Up to 2,000 intervals are retained locally. Other devices contribute when detailed sync is enabled. Daily totals below include synced and older entries.', 'journal-muted');
    const local = activity.history[date] || {};
    for (const id of new Set([...Object.keys(books), ...Object.keys(local)])) {
      const b = books[id];
      const t = local[id];
      row(id, 'Daily total', b ? [duration(b.seconds*1000), ...b.sections].join(' · ') :
        duration(t.reading + t.listening) + ' active across devices');
    }
    return;
  }

  if (panel === 'inbox') {
    const previous = new Set<string>();
    for (const [key, day] of Object.entries(journal)) {
      if (key < date) Object.keys(day.books).forEach(id => previous.add(id));
    }
    const unfinished = library.filter(i => !i.finishedAt && i.progress < 1);
    const groups: Record<string, JournalItem[]> = {
      Added: library.filter(i => onDay(i.addedAt)),
      Started: library.filter(i => books[i.id] && !previous.has(i.id) && books[i.id].startProgress === 0),
      Finished: library.filter(i => onDay(i.finishedAt)),
      Continue: unfinished.filter(i => i.lastOpenedAt),
      Unread: unfinished.filter(i => !i.lastOpenedAt && !i.progress),
      'Inactive 7+ days': unfinished.filter(i => i.lastOpenedAt && i.lastOpenedAt <= Date.now()-7*86400000),
    };
    choices(Object.keys(groups), bucket, v => bucket = v);
    const dated = ['Added','Started','Finished'].includes(bucket);
    const list = groups[bucket];
    add(root, 'h3', (dated ? formatDayLong(date) : 'Current library') + ' · ' + list.length);
    if (bucket === 'Started') add(root, 'p', 'First recorded reading from the beginning.', 'journal-muted');
    if (!list.length) add(root, 'p', 'No matching titles.');
    const stamp = (i: JournalItem) => bucket === 'Added' ? i.addedAt : bucket === 'Finished' ? i.finishedAt! :
      bucket === 'Started' ? books[i.id].firstAt : i.lastOpenedAt || i.addedAt;
    for (const i of list.sort((a,b) => stamp(b)-stamp(a))) {
      row(i.id, i.sourceUrl ? 'Article' : i.format?.toUpperCase() || 'Book',
        [i.author, new Date(stamp(i)).toLocaleDateString(), i.finishedAt ? 'Finished' : Math.round(i.progress*100)+'% now'].filter(Boolean).join(' · '));
    }
    return;
  }

  if (panel === 'calendar') {
    const month = parseDayKey(date);
    month.setDate(1);
    const head = add(root, 'div', '', 'jx-month');
    const navigate = (delta: number) => {
      const button = add(head, 'button', delta < 0 ? '‹' : '›');
      button.setAttribute('aria-label', delta < 0 ? 'Previous month' : 'Next month');
      const next = new Date(month.getFullYear(),month.getMonth()+delta,1);
      button.disabled = dayKey(next) > dayKey();
      button.onclick = () => {
        // Browse months without changing the selected journal day.
        month.setTime(next.getTime());
        draw();
      };
    };
    const grid = add(root, 'div', '', 'jx-calendar');
    function draw() {
      head.replaceChildren();
      grid.replaceChildren();
      navigate(-1);
      add(head, 'h3', month.toLocaleDateString(undefined,{month:'long',year:'numeric'}));
      navigate(1);
      for (const name of ['Mon','Tue','Wed','Thu','Fri','Sat','Sun']) add(grid,'small',name);
      for (let i=0;i<(month.getDay()+6)%7;i++) add(grid,'span');
      for (const d = new Date(month); d.getMonth() === month.getMonth(); d.setDate(d.getDate()+1)) {
        const key = dayKey(d);
        const ms = seconds(key)*1000;
        const button = add(grid,'button',String(d.getDate()));
        button.dataset.date = key;
        button.disabled = key > dayKey();
        button.setAttribute('aria-pressed', String(date === key));
        button.setAttribute('aria-label', formatDayLong(key)+' · '+duration(ms));
        button.style.setProperty('--heat', ms ? Math.min(42, 10 + ms/120000)+'%' : '0%');
        add(button,'small', ms ? duration(ms) : journal[key]?.reflection ? 'Note' : '–');
        button.onclick = () => select(key);
      }
    }
    draw();
    add(root,'p','Darker days have more journal time. Choose a day to open its timeline.','journal-muted');
    return;
  }

  choices(['7 days','30 days','90 days'], period, v => period = v);
  const length = parseInt(period);
  const keys = Array.from({length}, (_,i) => shiftDay(date,i-length+1));
  const from = dayRange(keys[0])[0];
  const values = keys.map(seconds);
  const total = values.reduce((a,b)=>a+b,0);
  const peak = Math.max(1,...values);
  add(root,'h3',formatDayLong(keys[0])+' – '+formatDayLong(date));
  add(root,'p',duration(total*1000)+' journal time · '+values.filter(Boolean).length+' active days · '+duration(total*1000/length)+' daily average');
  const chart = add(root,'div','','jx-bars');
  keys.forEach((key,i) => {
    const bar = add(chart,'button');
    bar.title = formatDayLong(key)+' · '+duration(values[i]*1000);
    bar.setAttribute('aria-label',bar.title);
    bar.style.setProperty('--level',(values[i] ? Math.max(2,values[i]/peak*100) : 0)+'%');
    bar.onclick = () => select(key);
  });
  add(root,'p','Daily journal time, oldest first. Choose a bar to open that day.','journal-muted');
  const daily = keys.map(key => {
    const totals = {reading:0,listening:0,idle:0};
    for (const t of Object.values(activity.history[key] || {})) {
      totals.reading += t.reading;
      totals.listening += t.listening;
      totals.idle += t.idle;
    }
    return totals;
  });
  add(root,'h3','Device activity');
  const modes = ['reading','listening','idle'] as const;
  const legend = add(root,'div','','jx-options');
  for (const mode of modes) {
    add(legend,'span',duration(daily.reduce((sum,d)=>sum+d[mode],0))+' '+mode,'jx-'+mode);
  }
  const localPeak = Math.max(1,...daily.map(t=>t.reading+t.listening+t.idle));
  const localChart = add(root,'div','','jx-bars jx-local');
  daily.forEach((t,i) => {
    const bar = add(localChart,'button');
    bar.title = formatDayLong(keys[i])+' · '+modes.map(mode=>duration(t[mode])+' '+mode).join(' · ');
    bar.setAttribute('aria-label', bar.title);
    for (const mode of modes) add(bar,'span','','jx-'+mode).style.height = t[mode]/localPeak*100+'%';
    bar.onclick = () => select(keys[i]);
  });
  add(root,'p','Breakdowns include other devices when detailed sync is enabled. Older journal time may have no breakdown.', 'journal-muted');
  const hours = Array<number>(24).fill(0);
  for (const r of activity.segments) {
    if (r.mode === 'idle' || (r.day ? !keys.includes(r.day) : r.start < from || r.start >= end)) continue;
    for (let at=r.start; at<r.end;) {
      const d = new Date(at);
      const hour = d.getHours();
      const until = Math.min(r.end,d.setMinutes(60,0,0));
      hours[hour] += until-at;
      at = until;
    }
  }
  const best = hours.indexOf(Math.max(...hours));
  if (hours[best]) add(root,'p','Most active hour from recorded intervals · '+String(best).padStart(2,'0')+':00 · '+duration(hours[best]));
  const articles = library.filter(i=>i.sourceUrl);
  const within = (at=0) => at >= from && at < end;
  add(root,'h3','Articles');
  add(root,'p',articles.filter(i=>within(i.addedAt)).length+' saved · '+articles.filter(i=>within(i.finishedAt)).length+
    ' finished · '+articles.filter(i=>!i.finishedAt && i.progress<1).length+' currently unfinished');
}
