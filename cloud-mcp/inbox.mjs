import {card,cite} from './reviews.mjs';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {digest} from './auth.mjs';

const title=z.string().trim().min(1).max(180);
const node=z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/);
const text=z.string().trim().min(1).max(16000);
const types={
  create_daily_reflection:['Propose a dated web Journal reflection using synced evidence. Queues a Markdown document for review. The reader must save it and append it in Journal → Knowledge.',{day:z.string().date(),markdown:text}],
  create_recall_deck:['Propose study questions grounded in passages. Use source IDs from search_reading_memory and write answers supported by each excerpt.',{
    title,cards:z.array(card).min(1).max(12)
  }],
  send_document:['Send a Markdown or plain text document to Read. No HTML, scripts or images.',{title,markdown:text}],
  create_study_note:['Send a standalone study note to the library, optionally citing a source.',{title,note:text,source:title.optional()}],
  create_annotation:['Propose a note at the exact location returned by get_reading_context. Use the title and location verbatim. The reader must review it at that position.',{
    title:z.string().min(1).max(1000),location:z.string().min(1).max(4000),book:z.string().max(600).optional(),
    note:z.string().trim().min(1).max(4000),quote:z.string().max(1500).optional()
  }],
  create_mind_map:['Send an interactive mind map. Omit parent for exactly one root and reference node IDs for all other parents.',{
    title,nodes:z.array(z.strictObject({id:node,label:z.string().trim().min(1).max(90),parent:node.optional(),note:z.string().max(1200).optional()})).min(1).max(100)
  }],
  create_reading_plan:['Send an ordered, personalized reading checklist. Use minutes and YYYY-MM-DD dates when helpful.',{
    title,goal:z.string().trim().min(1).max(800),steps:z.array(z.strictObject({
      task:z.string().trim().min(1).max(480),minutes:z.number().int().min(1).max(1440).optional(),date:z.string().date().optional()
    })).min(1).max(90)
  }]
};
function tree(nodes){
  const ids=new Map(nodes.map(n=>[n.id,n]));
  if(ids.size!==nodes.length||nodes.filter(n=>!n.parent).length!==1)return false;
  for(let n of nodes){
    for(let depth=0;n.parent;depth++){
      if(depth>=10||!ids.has(n.parent))return false;
      n=ids.get(n.parent);
    }
  }
  return true;
}
const receipt=(message,isError=false)=>({isError,content:[{type:'text',text:message}]});
export function registerInbox(server,send){
  for(const [kind,[description,schema]] of Object.entries(types)){
    server.registerTool(kind,{
      description:description+' Creates a draft only. Ask the reader to review it in Read Connect Inbox. Never claim it was saved to the library.',
      inputSchema:z.strictObject(schema),
      annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false,idempotentHint:true}
    },async data=>{
      if(data.nodes&&!tree(data.nodes))return receipt('Invalid map. Check the root, parents, unique IDs and maximum depth of ten.',true);
      if(JSON.stringify(data).length>24000)return receipt('Draft too long. Shorten it and retry.',true);
      try{
        const sent=kind==='create_daily_reflection'
          ?await send('send_document',{title:'Daily reflection '+data.day,markdown:data.markdown})
          :await send(kind,data);
        if(!sent)return receipt('Inbox disabled. Enable receiving drafts in Read under Settings → Sync → Read Connect Inbox.',true);
        return receipt('Draft queued for review in Read Connect Inbox. It has not been applied.');
      }catch{return receipt('Cannot queue draft. Refresh the inbox and review pending items before retrying.',true);}
    });
  }
}

// Dedicated prefix in the private grant bucket. No client chooses an object
// path, target UID or filename. The sync database remains read-only.
export function inbox(app,grants,db){
  const root=uid=>'inbox/'+digest(uid)+'/';
  const permission=uid=>root(uid)+'permission';
  const prefix=uid=>root(uid)+'drafts/';
  async function enabled(uid){
    const grant=await grants.get(permission(uid));
    return grant?.expires>Date.now();
  }
  async function list(uid){
    const keys=await grants.list(prefix(uid));
    const records=await Promise.all(keys.map(async key=>{
      const draft=await grants.get(key);
      if(!draft)return;
      if(draft.expires<=Date.now()){await grants.remove(key);return;}
      return draft;
    }));
    return records.filter(Boolean).sort((a,b)=>b.created-a.created);
  }
  // Mounted after the Firebase-only /live middleware, never exposed as MCP tools.
  app.post('/live/inbox',async(req,res)=>{
    const {uid,body}=req;
    if(body?.action==='enable'){
      if(!await enabled(uid)){
        await grants.remove(permission(uid));
        await grants.put(permission(uid),{expires:Date.now()+30*86400000});
      }
    }else if(body?.action==='disable')await grants.remove(permission(uid));
    else if(body?.action==='remove'&&typeof body.id==='string'&&/^[a-f0-9]{64}$/.test(body.id)){
      await grants.remove(prefix(uid)+body.id);
    }else if(body?.action!=='list')return res.sendStatus(400);
    res.json({enabled:await enabled(uid),drafts:await list(uid)});
  });
  return async(uid,client,kind,data)=>{
    if(!await enabled(uid))return false;
    const id=digest(JSON.stringify([client,kind,data]));
    const drafts=await list(uid);
    if(drafts.some(d=>d.id===id))return true;
    if(drafts.length>=12)throw Error('Full');
    if(kind==='create_recall_deck')data={...data,cards:await Promise.all(data.cards.map(c=>cite(db,uid,c)))};
    const created=Date.now();
    await grants.put(prefix(uid)+id,{id,markId:randomUUID(),kind,client,data,created,expires:created+7*86400000});
    return true;
  };
}
