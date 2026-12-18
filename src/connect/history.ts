import { dayKey, shiftDay, type Journal, type DayReadText } from '../journal';
import { cleanImageLinks } from './images';
import { scrollPassages } from './scroll';

export const percent = (fraction:number) => Math.round(fraction * 10000) / 100;

export function history(journal:Journal, {date=dayKey(), days=1, offset=0}) {
  const from = shiftDay(date,1-days);
  const rows = Array.from({length:days},(_,i)=>shiftDay(from,i)).flatMap(day =>
    Object.values(journal[day]?.books ?? {}).sort((a,b)=>a.firstAt-b.firstAt || a.id.localeCompare(b.id))
      .map(b=>({
        day,title:b.title,author:b.author,format:b.format,activeSeconds:b.seconds,
        firstAt:new Date(b.firstAt).toISOString(),lastAt:new Date(b.lastAt).toISOString(),
        startPercent:percent(b.startProgress),endPercent:percent(b.endProgress),chapters:b.sections,
      })));
  const entries = rows.slice(offset,offset+40);
  return {from,to:date,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,
    totalActiveSeconds:rows.reduce((sum,b)=>sum+b.activeSeconds,0),totalEntries:rows.length,
    entries,nextOffset:offset+entries.length<rows.length ? offset+entries.length : null};
}

export async function passages(view:(day:string)=>DayReadText, {date=dayKey(),offset=0,title}:{
  date?:string; offset?:number; title?:string;
},includeScroll:boolean) {
  const text = Object.values(view(date)).filter(b=>!title || b.title===title).map(b=>
    [b.title,...b.sections.map(s=>[s.label,...s.parts].join('\n'))].join('\n\n')).join('\n\n');
  const scroll=includeScroll ? await scrollPassages(date,title) : null;
  const combined=[text,scroll?.text && 'Visible during normal reading (estimated)\n'+scroll.text].filter(Boolean).join('\n\n');
  return {date,includesScrolling:!!scroll?.text,scrollLimitReached:!!scroll?.capped,
    ...chunk(cleanImageLinks(combined),offset)};
}

export function chunk(full:string, offset:number, limit=16000) {
  let end = Math.min(offset+limit,full.length);
  if (end<full.length && /[\uD800-\uDBFF]/.test(full[end-1])) end--;
  return {text:full.slice(offset,end),offset,totalCharacters:full.length,
    nextOffset:end<full.length ? end : null,truncated:end<full.length};
}
