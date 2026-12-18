import {digestPrompt} from '../../mcp-server/schema.ts';
import {action,type MemoryHooks} from './memory';
import {deleteDigest,digestChanges,digestText,headings,listDigests,type Digest} from './digests';

function element<K extends keyof HTMLElementTagNameMap>(tag:K,text:string) {
  const node=document.createElement(tag);
  node.textContent=text;
  return node;
}

function content(d:Digest,h:MemoryHooks) {
  const body=document.createElement('div');
  body.className='jd-content';
  body.append(element('p',d.summary),element('small',d.coverage));
  for (const key of ['takeaways','concepts','readingSummaries','connections','disagreements','questions','nextReading'] as const) {
    const rows=d[key];
    if (!rows?.length) continue;
    const group=document.createElement('section');
    group.append(element('h4',headings[key]));
    for (const row of rows) {
      const block=document.createElement('div');
      if (typeof row==='string') block.append(element('p',row));
      else {
        if ('term' in row) block.append(element('strong',String(row.term)));
        if (key==='readingSummaries') block.append(element('strong',d.refs[row.sources[0]].title));
        block.append(element('p',row.text));
        for (const id of new Set(row.sources)) {
          const r=d.refs[id];
          const label=[r.title,r.chapter!==r.title && r.chapter,r.estimated && 'Estimated'].filter(Boolean).join(' · ');
          const link=action(id+' · '+label,()=>{
            void h.open({...r,day:d.date,kind:'Daily digest',text:''})
              .catch(()=>h.notify('This source is no longer in the library.'));
          });
          link.title=r.location?'Go to saved reading position':'Open source book or chapter';
          block.append(link);
        }
      }
      group.append(block);
    }
    body.append(group);
  }
  return body;
}

export function installDigestPanel(h:MemoryHooks) {
  const card=document.createElement('section');
  card.className='jd-card';
  card.innerHTML='<div class="jd-heading"><h3>Daily digest</h3><button type="button" class="jw-link jd-expand" aria-expanded="false">How to create</button></div>'+
    '<p class="jd-preview"></p><div class="jd-body" hidden></div>'+
    '<div class="jd-actions"><button type="button" class="jw-primary jd-prompt">Copy Claude prompt</button>'+
    '<button type="button" class="jw-link jd-connect">Read Connect</button></div>'+
    '<p class="jd-status" role="status"></p>';
  const get=(s:string)=>card.querySelector<HTMLElement>(s)!;
  const preview=get('.jd-preview'),body=get('.jd-body'),status=get('.jd-status'),expand=get('.jd-expand');
  let day='',versions:Digest[]=[],revision=0;
  function show(d?:Digest) {
    body.querySelector('.jd-content')?.remove();
    body.querySelector('.jd-version-actions')?.remove();
    preview.textContent=d?.summary || 'Turn the day’s reading into key takeaways, concepts and connections with Claude.';
    if (!d) {
      const help=element('div','');
      help.className='jd-content';
      help.append(element('p','Enable Read Connect, reading history, journal passages and digest saving. Scrolling access is optional.'),
        element('p','Copy the prompt and send it in Claude Desktop with Read Connect enabled. Keep Read open. The saved digest will appear here.'),
        element('small','Only shared reading passages and their source details are used. Your private reflections stay in Read. AI summaries can contain mistakes.'));
      body.append(help);
      return;
    }
    const controls=document.createElement('div');
    controls.className='jd-version-actions';
    controls.append(action('Copy digest',async()=>{
      try {await navigator.clipboard.writeText(digestText(d));status.textContent='Digest copied.';}
      catch {status.textContent='Clipboard unavailable.';}
    }),action('Delete version',async()=>{
      if (!confirm('Delete this digest version for '+d.date+'? Your passages and reflections will remain.')) return;
      try {await deleteDigest(d.id);} catch {status.textContent='Could not delete this version.';}
    }));
    body.append(content(d,h),controls);
  }
  function toggle(open:boolean) {
    body.hidden=!open;
    preview.hidden=open && versions.length>0;
    expand.setAttribute('aria-expanded',String(open));
    expand.textContent=open?'Collapse':versions.length?'Review digest':'How to create';
  }
  function access() {
    const p=h.permissions();
    status.textContent=!p.enabled?'Read Connect is off.':!p.logs?'Enable history and journal passages in Read Connect.':
      !p.digests?'Enable daily digest saving in Read Connect.':
      p.scroll?'Ready · Includes estimated scrolling passages.':'Ready · Scrolling passages are excluded.';
  }
  expand.onclick=()=>toggle(body.hidden);
  get('.jd-connect').onclick=async()=>{await h.connection();access();};
  get('.jd-prompt').onclick=async()=>{
    const prompt=digestPrompt(day);
    try {
      await navigator.clipboard.writeText(prompt);
      status.textContent='Prompt copied. Paste it into Claude Desktop and send it with Read Connect enabled.';
    } catch {
      const text=document.createElement('textarea');
      text.value=prompt;text.readOnly=true;text.setAttribute('aria-label','Claude prompt');
      status.replaceChildren(text);text.select();
    }
  };
  async function render(date:string,host:HTMLElement) {
    const token=++revision;
    const wasOpen=date===day && !body.hidden;
    if (date!==day) {
      day=date;
      body.replaceChildren();versions=[];preview.textContent='';toggle(false);
    }
    host.after(card);
    access();
    try {
      const all=await listDigests(date);
      if (token!==revision) return;
      versions=all;
      body.replaceChildren();
      if (versions.length) {
        const select=document.createElement('select');
        select.setAttribute('aria-label','Digest version');
        versions.forEach((d,i)=>select.add(new Option('Version '+(versions.length-i)+' · '+new Date(d.saved).toLocaleString(),d.id)));
        select.onchange=()=>show(versions[select.selectedIndex]);
        body.append(select);
        get('.jd-prompt').textContent='Copy prompt to refresh';
      } else get('.jd-prompt').textContent='Copy Claude prompt';
      show(versions[0]);toggle(wasOpen);
    } catch {
      if (token===revision) status.textContent='Unable to load saved digests on this desktop.';
    }
  }
  digestChanges.addEventListener('change',()=>{
    const tiles=card.parentElement?.querySelector<HTMLElement>('.journal-tiles');
    if (tiles) void render(day,tiles);
  });
  return render;
}
