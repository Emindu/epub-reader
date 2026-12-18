import './recall.css';
import './recall.css';
import {recallPrompt} from '../../mcp-server/schema.ts';
import {dayKey,formatDayLong,parseDayKey,shiftDay} from '../journal';
import {action,type MemoryHooks} from './memory';
import {deckChanges,deleteDeck,grade,listDecks,type Deck} from './recallStore';
import {ratings,retention,schedule,type Rating} from './review';

type Task={deck:Deck;index:number};
const kinds={choice:'Multiple choice',open:'Written recall',flashcard:'Flashcard'};
const tasks=(decks:Deck[])=>decks.flatMap(deck=>deck.cards.map((_,index)=>({deck,index})));
const progress=({deck,index}:Task)=>deck.progress[index];
const due=(items:Task[])=>items.filter(item=>progress(item).due<=Date.now()).sort((a,b)=>progress(a).due-progress(b).due);
const when=(time:number)=>dayKey(new Date(time))===dayKey()?
  'today at '+new Date(time).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'}):new Date(time).toLocaleDateString();
function node<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls='') {
  const el=document.createElement(tag);
  el.textContent=text;
  el.className=cls;
  return el;
}
function primary(label:string,run:()=>void) {
  const b=action(label,run);
  b.className='jw-primary';
  return b;
}

export function installRecall(host:HTMLElement,tab:HTMLButtonElement,h:MemoryHooks) {
  let day=dayKey(),decks:Deck[]=[],revision=0,studying=false;
  let timer:number|undefined;
  const body=host.closest<HTMLElement>('.journal-body')!;
  function badge() {
    window.clearTimeout(timer);
    const items=tasks(decks);
    const n=due(items).length;
    tab.textContent=n?'Recall · '+n:'Recall';
    const next=Math.min(...items.map(item=>progress(item).due).filter(t=>t>Date.now()));
    const midnight=parseDayKey(shiftDay(dayKey(),1)).getTime();
    timer=window.setTimeout(()=>{
      badge();
      if (!host.hidden && !studying) dashboard();
    },Math.max(250,Math.min(next,midnight)-Date.now()+100));
  }
  async function refresh() {
    const token=++revision;
    try {
      const data=await listDecks();
      if (token!==revision) return;
      decks=data;
      badge();
      if (!host.hidden && !studying) dashboard();
    } catch {if (!studying) host.textContent='Could not open the local recall database.';}
  }
  deckChanges.addEventListener('change',()=>{if (!studying) void refresh();});

  function generation() {
    const box=node('section','','rq-create');
    const status=node('p','','rq-muted');
    status.setAttribute('role','status');
    function access() {
      const p=h.permissions();
      status.textContent=!p.enabled?'Turn on Read Connect to generate a deck.':!p.logs?
        'Enable reading history and journal passages.':!p.recall?'Enable saving recall questions in Read Connect.':
        p.scroll?'Ready · Includes estimated scrolling passages.':'Ready · Scrolling passages excluded.';
    }
    access();
    const copy=action('Copy Claude prompt',async()=>{
      const text=recallPrompt(day);
      try {
        await navigator.clipboard.writeText(text);
        status.textContent='Paste the prompt into Claude Desktop and send it. Keep Read open while Claude saves your deck.';
      } catch {
        const field=node('textarea');
        field.readOnly=true;
        field.value=text;
        field.setAttribute('aria-label','Claude recall prompt');
        status.replaceChildren(field);field.select();
      }
    });
    const buttons=node('div','','rq-actions');
    buttons.append(copy,action('Read Connect',async()=>{await h.connection();access();}));
    box.append(node('strong','Create with Claude'),node('p','Use shared passages from '+formatDayLong(day)+'. Choose another day on the calendar.'),buttons,status);
    return box;
  }

  function dashboard() {
    const items=tasks(decks),pending=due(items);
    const today=dayKey();
    const latest=items.flatMap(t=>progress(t).reviews).filter(r=>dayKey(new Date(r.at))===today);
    const intro=node('section','','rq-intro');
    const label=node('div');
    label.append(node('small','All dates · '+latest.length+' reviewed today'),node('h2',pending.length?
      pending.length+(pending.length===1?' card due':' cards due'):items.length?'All caught up':'Daily recall'));
    intro.append(label);
    if (pending.length) intro.append(primary('Review due cards',()=>start(pending,false)));
    else if (items.length) intro.append(node('p','Next review '+when(Math.min(...items.map(i=>progress(i).due)))));
    host.replaceChildren(intro,generation());
    if (!decks.length) {
      host.append(node('p','Your first deck will appear here. Review multiple-choice questions, write answers in your own words and flip flashcards. Once saved, decks work offline.','rq-muted'));
      return;
    }
    const stats=node('section','','rq-trend');
    stats.append(node('h4','Recall over time'));
    const bars=node('div','','rq-bars');
    for (let w=3;w>=0;w--) {
      const first=shiftDay(today,-6-7*w);
      const result=retention(items.map(progress),parseDayKey(first).getTime(),parseDayKey(shiftDay(first,7)).getTime());
      const cell=node('div');
      const bar=node('progress');
      bar.max=100;bar.value=result.percent ?? 0;
      const period=w===0?'Last 7 days':parseDayKey(first).toLocaleDateString(undefined,{month:'short',day:'numeric'});
      bar.setAttribute('aria-label',period);
      cell.append(node('small',period),bar,node('strong',result.percent===null?'—':result.percent+'%'),
        node('small',result.total?result.correct+' of '+result.total:'No repeats'));
      bars.append(cell);
    }
    stats.append(bars,node('p','Successful repeat reviews, including self-ratings. First attempts and practice are excluded.','rq-muted'));
    host.append(stats);
    const selected=decks.filter(d=>d.date===day);
    host.append(node('h4','Decks · '+formatDayLong(day)));
    if (!selected.length) host.append(node('p','No decks saved for this date.','rq-muted'));
    function row(deck:Deck) {
      const all=tasks([deck]),ready=due(all);
      const article=node('article');
      const info=node('div');
      const next=Math.min(...deck.progress.map(p=>p.due));
      info.append(node('strong',deck.title),node('p',[deck.date,all.length+(all.length===1?' card':' cards'),
        ready.length?ready.length+' due':'Next review '+when(next)].join(' · '),'rq-muted'));
      const actions=node('div','','rq-actions');
      if (ready.length) actions.append(primary('Review',()=>start(ready,false)));
      actions.append(action('Practice',()=>start(all,true)),action('Delete',async()=>{
        if (!confirm('Delete “'+deck.title+'” and its review history? The journal and vocabulary will stay intact.')) return;
        try {await deleteDeck(deck.contextId);} catch {h.notify('Could not delete this deck.');}
      }));
      article.append(info,actions);
      host.append(article);
    }
    selected.forEach(row);
    const other=decks.filter(d=>d.date!==day);
    if (other.length) {host.append(node('h4','Other dates'));other.forEach(row);}
    host.append(node('p','Practice does not change due dates. AI-generated answers can contain mistakes. Check the linked sources.','rq-muted'));
  }

  function start(queue:Task[],practice:boolean) {
    studying=true;
    const token=++revision;
    let index=0,remembered=0;
    function exit() {
      studying=false;
      body.scrollTop=0;
      void refresh();
    }
    function draw() {
      if (token!==revision) return;
      body.scrollTop=0;
      if (index===queue.length) {
        studying=false;
        const done=node('section','','rq-study');
        done.append(node('h2',practice?'Practice complete':'Review complete'),
          node('p',practice?'Your review schedule is unchanged.':remembered+' of '+queue.length+' recalled. '+(queue.length-remembered)+' marked to try again.'),
          primary('Back to Recall',exit));
        host.replaceChildren(done);
        badge();
        return;
      }
      const item=queue[index],{deck}=item;
      const card=deck.cards[item.index];
      const panel=node('section','','rq-study');
      const head=node('div','','rq-intro');
      head.append(node('small',(practice?'Practice':'Review')+' · '+(index+1)+' of '+queue.length),action('End session',exit));
      const bar=node('progress');
      bar.max=queue.length;bar.value=index;
      bar.setAttribute('aria-label','Completed cards');
      const controls=node('div','','rq-controls');
      const question=node('h2',card.question);
      question.tabIndex=-1;
      panel.append(head,bar,node('p',kinds[card.kind]+' · '+deck.title+' · '+deck.date,'rq-muted'),question,controls);
      host.replaceChildren(panel);
      question.focus({preventScroll:true});
      const answer=node('textarea');
      answer.placeholder='Write your answer before revealing the example…';
      answer.setAttribute('aria-label','Your answer');
      let revealed=false;
      function reveal(choice?:string) {
        if (revealed) return;
        revealed=true;
        const wrong=choice!==undefined && choice!==card.answer;
        controls.replaceChildren();
        if (answer.value.trim()) controls.append(node('small','Your answer'),node('p',answer.value));
        if (choice) controls.append(node('strong',wrong?'Incorrect · '+choice:'Correct'));
        const model=node('div','','rq-answer');
        model.append(node('small',card.kind==='open'?'Example answer':'Answer'),node('p',card.answer));
        if (card.explanation) model.append(node('p',card.explanation));
        for (const id of new Set(card.sources)) {
          const source=deck.refs[id];
          const link=action([source.title,source.chapter!==source.title && source.chapter,source.estimated && 'Estimated'].filter(Boolean).join(' · '),
            ()=>void h.open({...source,kind:'Recall',day:deck.date,text:''}).catch(()=>h.notify('Source unavailable in this library.')));
          model.append(link);
        }
        controls.append(model);
        if (practice) {
          controls.append(primary('Continue practice',()=>{index++;draw();}));
          return;
        }
        const buttons=node('div','','rq-actions');
        let saving=false;
        async function rate(rating:Rating) {
          if (saving || token!==revision) return;
          saving=true;
          try {
            deck.progress[item.index]=await grade(deck,item.index,rating);
            if (rating!=='Again') remembered++;
            index++;
            badge();
            draw();
          } catch {
            saving=false;
            h.notify('Review could not be saved. Reopen Recall and try again.');
          }
        }
        controls.append(node('p',wrong?'Try this question again in 10 minutes.':
          'How well did you remember? Choose Again if you missed it.','rq-muted'));
        for (const r of ratings) {
          if (wrong && r!=='Again') continue;
          const b=action(r,()=>void rate(r));
          b.append(node('small',schedule(progress(item).step,r,Date.now()).label));
          buttons.append(b);
        }
        controls.append(buttons);
      }
      if (card.choices) {
        for (const choice of card.choices) controls.append(action(choice,()=>reveal(choice)));
      } else {
        if (card.kind==='open') controls.append(answer,node('small','Compare your answer locally. Typed text is discarded after this card.'));
        controls.append(primary(card.kind==='open'?'Compare answer':'Flip card',()=>reveal()));
      }
    }
    draw();
  }
  void refresh();
  return {
    show(date:string) {day=date;studying=false;host.replaceChildren();void refresh();},
    hide() {if (studying) {studying=false;revision++;void refresh();}host.replaceChildren();},
  };
}
