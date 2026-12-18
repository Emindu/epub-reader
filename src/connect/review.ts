export const intervals=[1,3,7,30] as const;
export const ratings=['Again','Hard','Good','Easy'] as const;
export type Rating=typeof ratings[number];
export type Review={at:number;rating:Rating;correct:boolean};
export type Progress={step:number;due:number;reviews:Review[]};

// Keep intervals on the local calendar across daylight saving changes.
export function schedule(step:number,rating:Rating,now:number) {
  if (rating==='Again') return {step:0,due:now+600000,label:'10 min'};
  const advance=rating==='Easy'?1:rating==='Hard'?-1:0;
  const index=Math.max(0,Math.min(step+advance,intervals.length-1));
  const days=intervals[index];
  const date=new Date(now);
  date.setDate(date.getDate()+days);
  date.setHours(0,0,0,0);
  return {step:rating==='Hard'?index:Math.min(index+1,intervals.length-1),
    due:date.getTime(),label:days+(days===1?' day':' days')};
}

export function updateProgress(progress:Progress,rating:Rating,now:number):Progress {
  const next=schedule(progress.step,rating,now);
  return {step:next.step,due:next.due,reviews:[...progress.reviews,{at:now,rating,correct:rating!=='Again'}]};
}

// Retention measures repeat attempts. Exclude initial learning and ungraded practice.
export function retention(cards:Progress[],from:number,until:number) {
  let correct=0,total=0;
  for (const p of cards) for (const r of p.reviews.slice(1)) {
    if (r.at<from || r.at>=until) continue;
    total++;
    if (r.correct) correct++;
  }
  return {correct,total,percent:total?Math.round(correct*100/total):null};
}
