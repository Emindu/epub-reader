import {drawMap,type SavedMap} from './map';
import {ratings,schedule} from './review';

type Passage={kind:string;source:string;title:string;chapter:string;text:string;matched?:string;via?:string[]};
type Results={mode?:string;hits:Passage[];books:number;passages:number;skippedAttachments:number;nextCursor:string|null;
  topics:{term:string;count:number;sources:Passage[]}[]};
export type Recall={question:string;answer:string;citation:Pick<Passage,'title'|'chapter'|'text'>};
type Card=Recall & {id:string;deck:string;step:number;attempts:number;correct:number;due:number};
type Queue={now:number;cards:Card[]};
type Request=<T>(body:unknown)=>Promise<T>;
type Run=(task:()=>Promise<void>)=>Promise<void>;
export const sharing='Saved cards and source excerpts sync across devices. Connected AI clients can request due cards and their answers.';

export function node<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls=''){
  const n=document.createElement(tag);
  n.textContent=text;n.className=cls;
  return n;
}
export function button(label:string,click:()=>void,cls=''){
  const b=node('button',label,cls);
  b.type='button';b.onclick=click;
  return b;
}
export function answer(c:Recall){
  const block=node('div','','ci-answer');
  block.append(node('pre',c.answer),node('small',[c.citation.title,c.citation.chapter].filter(Boolean).join(' · ')),node('p',c.citation.text));
  return block;
}

export function knowledge(host:HTMLElement,status:HTMLElement,request:Request,run:Run){
  const controls=node('form','','ci-controls'),input=node('input','','ci-query'),results=node('div');
  input.type='search';input.maxLength=300;input.placeholder='Search a concept across books';
  input.setAttribute('aria-label','Search reading memory');
  const submit=node('button','Search','ci-primary');
  const mode=node('select');mode.setAttribute('aria-label','Search mode');
  mode.append(new Option('Automatic','auto'),new Option('Classic','classic'));
  controls.append(input,mode,submit);
  controls.onsubmit=e=>{e.preventDefault();search(input.value.trim());};
  host.append(controls,node('p','Explore synced passages, notes, highlights and vocabulary. Related results share terms with direct matches.'),results);
  function search(query:string,cursor?:string){
    void run(async()=>{
      const data=await request<Results>({action:'search',mode:mode.value,query:query||undefined,cursor});
      status.textContent='';
      results.replaceChildren(node('small',(data.mode==='hybrid'?'Semantic + keyword · ':data.mode==='fallback'?'Classic fallback · ':'Classic · ')+data.books+' books · '+data.passages+' passages in reading history batch'+
        (data.skippedAttachments?' · '+data.skippedAttachments+' PDF attachments skipped':'')));
      if(data.topics.length){
        const topics=node('div','','ci-controls');
        topics.append(button('Open graph',()=>{
          const canvas=node('div','','ci-map');
          const nodes:SavedMap['nodes']=[{id:'root',label:query||'Shared ideas'}];
          data.topics.forEach((topic,i)=>{
            const id='topic'+i;
            nodes.push({id,parent:'root',label:topic.term,note:topic.count+' books · Select a title to see its passage.'});
            topic.sources.forEach((p,j)=>nodes.push({id:id+'-'+j,parent:id,label:p.title,note:[p.chapter,p.text].filter(Boolean).join(' — ')}));
          });
          results.hidden=true;host.append(canvas);
          drawMap(canvas,{title:'Reading connections',id:'graph',saved:Date.now(),sources:{},nodes},()=>{},()=>{
            canvas.remove();results.hidden=false;
          });
          canvas.querySelector('[data-back]')!.textContent='‹ Results';
        }));
        for(const t of data.topics.filter(t=>!t.term.startsWith('Similarity ')))topics.append(button(t.term+' · '+t.count,()=>{
          input.value=t.term;search(t.term,cursor);
        }));
        results.append(topics);
      }
      if(!data.hits.length)results.append(node('p','No matches in this batch. Try another term or clear the search.'));
      for(const p of data.hits){
        const row=node('article','','ci-evidence');
        row.append(node('strong',p.title),node('small',[p.chapter,p.kind==='library'?'Library text · reading unconfirmed':query&&p.matched==='related'?'Related via '+p.via?.join(', '):''].filter(Boolean).join(' · ')),node('p',p.text));
        const add=button('Make card',()=>{
          const form=node('form','','ci-editor');
          const question=node('textarea'),response=node('textarea');
          question.placeholder='Question';question.maxLength=400;response.placeholder='Answer';response.maxLength=1200;
          for(const field of [question,response]){
            field.required=true;field.setAttribute('aria-label',field.placeholder);
          }
          form.append(question,response,node('small',sharing),node('button','Save card','ci-primary'),button('Cancel',()=>form.replaceWith(add)));
          form.onsubmit=e=>{
            e.preventDefault();
            void run(async()=>{
              await request({action:'add',card:{source:p.source,question:question.value,answer:response.value}});
              form.replaceWith(add);status.textContent='Card saved. Open Review to practice.';
            });
          };
          add.replaceWith(form);question.focus();
        });
        row.append(add);results.append(row);
      }
      if(data.nextCursor)results.append(button('Next batch',()=>{input.value=query;search(query,data.nextCursor!);}));
      host.closest('dialog')?.scrollTo(0,0);
    });
  }
  search('');
}

export function review(host:HTMLElement,status:HTMLElement,request:Request,run:Run){
  const panel=node('div');
  host.append(panel);
  function update(body:unknown){
    void run(async()=>{
      const {cards,now}=await request<Queue>(body);
      status.textContent='';
      const due=cards.filter(c=>c.due<=now);
      const attempts=cards.reduce((n,c)=>n+c.attempts,0);
      const correct=cards.reduce((n,c)=>n+c.correct,0);
      const summary=node('div','','ci-controls');
      summary.append(node('strong',due.length+' due · '+cards.length+' saved'),node('small',attempts?correct+' recalled in '+attempts+' attempts':''),button('Refresh',refresh));
      panel.replaceChildren(summary);
      const c=due[0];
      if(c){
        panel.append(node('small',c.deck),node('h3',c.question));
        const reveal=button('Show answer',()=>{
          const choices=node('div','','ci-controls');
          for(const rating of ratings)choices.append(button(rating+' · '+schedule(c.step,rating,now).label,
            ()=>update({action:'grade',rating,id:c.id,attempts:c.attempts}),rating==='Good'?'ci-primary':''));
          reveal.replaceWith(answer(c),choices);
        },'ci-primary');
        const controls=node('div','','ci-controls');controls.append(reveal);panel.append(controls);
      }else panel.append(node('p',cards.length?'Next review on '+new Date(cards[0].due).toLocaleString():'Make a card in Knowledge or save a recall deck from Pending.'));
      panel.append(node('p',sharing));
      if(cards.length){
        const all=node('details');all.append(node('summary','Manage saved cards'));
        for(const card of cards){
          const item=node('div','','ci-controls');
          item.append(node('small',card.question+' · '+new Date(card.due).toLocaleString()),button('Remove',()=>{
            if(confirm('Remove this card from all devices?'))update({action:'remove',id:card.id});
          }));
          all.append(item);
        }
        panel.append(all);
      }
    });
  }
  function refresh(){update({action:'list'});}
  refresh();
}
