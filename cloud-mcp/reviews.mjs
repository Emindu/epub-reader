import {z} from 'zod';
import {digest} from './auth.mjs';
import {explore,search,reference,resolveSource} from './knowledge.mjs';

const id=z.string().regex(/^[a-f0-9]{64}$/);
export const card=z.strictObject({
  source:reference,question:z.string().trim().min(1).max(400),answer:z.string().trim().min(1).max(1200)
});
export async function cite(db,uid,data){
  const passage=await resolveSource(db,uid,data.source);
  if(!passage)throw Error('Source unavailable');
  const {title,chapter,text}=passage;
  return {...data,citation:{title,chapter,text}};
}
const command=z.discriminatedUnion('action',[
  search.extend({action:z.literal('search')}),
  z.strictObject({action:z.literal('list')}),
  z.strictObject({action:z.literal('accept'),id,markId:z.string().uuid()}),
  z.strictObject({action:z.literal('add'),card}),
  z.strictObject({action:z.literal('remove'),id}),
  z.strictObject({action:z.literal('grade'),id,attempts:z.number().int().nonnegative(),
    rating:z.enum(['Again','Hard','Good','Easy'])})
]);
const ordered=cards=>cards.slice().sort((a,b)=>a.due-b.due||a.id.localeCompare(b.id));
export async function due(reviews,uid,{includeAnswers=false,offset=0}){
  const {cards}=await reviews.read(uid);
  const ready=ordered(cards).filter(c=>c.due<=Date.now());
  return {total:cards.length,due:ready.length,nextOffset:ready.length>offset+10?offset+10:null,
    cards:ready.slice(offset,offset+10).map(({question,deck,id,answer,citation})=>
      includeAnswers?{id,question,deck,answer,citation}:{id,question,deck})};
}

// Cloud scheduling uses elapsed days so the same instant is due on every device.
function grade(c,rating,now){
  const index=Math.max(0,Math.min(3,c.step+(rating==='Easy'?1:rating==='Hard'?-1:0)));
  const again=rating==='Again';
  c.step=again?0:rating==='Hard'?index:Math.min(3,index+1);
  c.due=now+(again?600000:[1,3,7,30][index]*86400000);
  c.attempts++;
  if(!again)c.correct++;
}

// Installed behind Firebase verification. MCP tokens cannot approve or grade.
export function knowledgeRoutes(app,{db,grants,reviews}){
  app.post('/live/knowledge',async(req,res)=>{
    const parsed=command.safeParse(req.body);
    if(!parsed.success)return res.sendStatus(400);
    const {uid}=req,{action,...args}=parsed.data;
    if(action==='search')return res.json(await explore(db,uid,args));
    const {generation,cards}=await reviews.read(uid);
    const now=Date.now();
    if(action==='accept'||action==='add'){
      let additions,deck;
      if(action==='accept'){
        const draft=await grants.get('inbox/'+digest(uid)+'/drafts/'+args.id);
        if(draft?.kind!=='create_recall_deck'||draft.markId!==args.markId||draft.expires<=now)return res.sendStatus(409);
        additions=draft.data.cards;deck=draft.data.title;
      }else{
        const c=await cite(db,uid,args.card);
        additions=[c];deck=c.citation.title;
      }
      for(const entry of additions){
        const key=digest(JSON.stringify([entry.source,entry.question,entry.answer]));
        if(!cards.some(c=>c.id===key))cards.push({...entry,id:key,deck,due:now,step:0,attempts:0,correct:0});
      }
      if(cards.length>500)return res.sendStatus(413);
    }else if(action!=='list'){
      const index=cards.findIndex(c=>c.id===args.id);
      const c=cards[index];
      if(!c)return res.sendStatus(409);
      if(action==='remove')cards.splice(index,1);
      else{
        if(c.attempts!==args.attempts||c.due>now)return res.sendStatus(409);
        grade(c,args.rating,now);
      }
    }
    if(action!=='list'){
      try{await reviews.write(uid,generation,cards);}
      catch(e){if([409,412].includes(e.code))return res.sendStatus(409);throw e;}
    }
    res.json({cards:ordered(cards),now});
  });
}
