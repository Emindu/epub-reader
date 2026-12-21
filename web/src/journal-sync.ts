import { dayKey, shiftDay } from './platform/journal';
import type { Segment, History, Time } from './journal-activity';

type Run = Omit<Segment,'id'|'remote'>;
type Detail = Time & { book:string; runs:Run[] };
type Remote = Record<string,Detail[]>;
const preference = 'read.web.activityAccount';
export function sharesActivity(uid?:string) {
  return !!uid && localStorage.getItem(preference)===uid;
}
export function shareActivity(uid:string, enabled:boolean) {
  if (enabled) localStorage.setItem(preference,uid);
  else localStorage.removeItem(preference);
}

// One snapshot per originating device and day. Never feed the merged view back into sync.
export function activitySnapshots(history:History, segments:Segment[], keys:Map<string,string>) {
  const cutoff = shiftDay(dayKey(),-89);
  const snapshots = new Map<string,Map<string,Detail>>();
  for (const [day,times] of Object.entries(history)) {
    if (day < cutoff) continue;
    const byId = new Map<string,Detail>();
    for (const [id,t] of Object.entries(times)) {
      const book = keys.get(id);
      if (book) byId.set(id,{book,reading:t.reading,listening:t.listening,idle:t.idle,lastAt:t.lastAt,runs:[]});
    }
    if (byId.size) snapshots.set(day,byId);
  }
  for (const {id,start,end,mode} of segments) {
    snapshots.get(dayKey(new Date(start)))?.get(id)?.runs.push({start,end,mode});
  }
  return snapshots;
}

export function boundedDay(books:object, entries?:Map<string,Detail>) {
  const data:{books:object;webActivity?:Detail[]} = {books};
  if (!entries?.size) return data;
  const rows = Array.from(entries.values());
  // Preserve legacy journal records even when the optional intervals won't fit.
  const size = () => new TextEncoder().encode(JSON.stringify(data)).length;
  data.webActivity = rows;
  if (size()>63000) {
    data.webActivity = rows.map(row=>({...row,runs:[]}));
    if (size()>63000) delete data.webActivity;
  }
  return data;
}

export function remoteActivity() {
  let owner:string|undefined;
  let cache:Remote = {};
  function switchAccount(uid?:string) {
    if (owner===uid) return;
    owner=uid;
    cache={};
    if (uid) try { cache=JSON.parse(localStorage.getItem('read.web.activityRemote.'+uid)||'{}')||{}; } catch {}
  }
  function receive(uid:string,key:string,rows:unknown) {
    switchAccount(uid);
    if (Array.isArray(rows)) cache[key]=rows;
    else delete cache[key];
  }
  function save() {
    const cutoff=shiftDay(dayKey(),-89);
    for (const key in cache) if (key.slice(0,10)<cutoff) delete cache[key];
    if (owner) localStorage.setItem('read.web.activityRemote.'+owner,JSON.stringify(cache));
  }
  function combine(uid:string|undefined,ids:Map<string,string>,local:History,runs:Segment[]) {
    switchAccount(uid);
    if (!sharesActivity(uid)) return {history:local,segments:runs};
    const history=structuredClone(local);
    const segments=[...runs];
    const cutoff=shiftDay(dayKey(),-89);
    for (const [key,rows] of Object.entries(cache)) {
      const day=key.slice(0,10);
      if (day<cutoff || !/^\d{4}-\d\d-\d\d$/.test(day) || !Array.isArray(rows)) continue;
      for (const row of rows) {
        const id=ids.get(row?.book);
        if (!id || ![row.reading,row.listening,row.idle,row.lastAt].every(v=>Number.isSafeInteger(v)&&v>=0)) continue;
        const time=((history[day]??={})[id]??={reading:0,listening:0,idle:0,lastAt:0});
        time.reading+=row.reading;
        time.listening+=row.listening;
        time.idle+=row.idle;
        time.lastAt=Math.max(time.lastAt,row.lastAt);
        if (Array.isArray(row.runs)) for (const r of row.runs) {
          if (r && ['reading','listening','idle'].includes(r.mode) && Number.isSafeInteger(r.start) &&
              Number.isSafeInteger(r.end) && r.start>0 && r.end>r.start && r.end-r.start<93600000)
            segments.push({id,start:r.start,end:r.end,mode:r.mode,remote:true,day});
        }
      }
    }
    return {history,segments};
  }
  return {receive,combine,save};
}
