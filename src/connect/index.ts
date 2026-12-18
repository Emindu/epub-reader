import './connect.css';
import {configureFigures,revokeFigure,takeFigure} from '../pdf/figure';
import { history, passages, chunk } from './history';
import { installScrollCapture, clearScroll, scrollChanges } from './scroll';
import { digestTools } from './digests';
import { journalPanel } from './journalPanel';
import type {MemoryHooks} from './memory';
import type { Journal, DayReadText } from '../journal';
export { percent } from './history';
export { passage } from './passage';
export { documentText, cleanImageLinks } from './images';
export { activeEpub } from './epub';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { createElement, Network } from 'lucide';
import { marked } from 'marked';
import { requestSchema, validateKnowledge, validateRecall, validateTree, type ContextScope } from '../../mcp-server/schema.ts';
import {saveKnowledge} from './knowledge';
import {saveDeck} from './recallStore';
import { deleteMap, drawMap, listMaps, saveMap, type SavedMap, type Source } from './map';

interface Hooks {
  pdf:()=>import('../pdf/reader').StudyReader['access']|undefined;
  workspace:Omit<MemoryHooks,'journal'|'readText'|'notify'|'connection'|'permissions'>;
  scrollPosition:()=>string|null;
  journal:()=>Journal;
  readText:(day:string)=>DayReadText;
  openId:()=>string|undefined;
  context: (scope:ContextScope) => Promise<(Source & {
    author:string; progress:number; format:string; text?:string; truncated?:boolean; page?:number;
  }) | null>;
  document: (title:string,markdown:string) => Promise<string>;
  visit: (source:Source) => Promise<void>;
  notify:(message:string)=>void;
}

const key = 'read.connect.permissions.v1';
const defaults = { enabled:false, metadata:false, passage:false, chapters:false, pdfNotes:false,pdfNavigate:false,pdfPages:false, history:false, logs:false, scroll:false, digests:false, recall:false, knowledge:false, documents:false, maps:false, show:false };
type Permission = keyof typeof defaults;
function readPrefs() {
  const prefs = {...defaults};
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    for (const k of Object.keys(prefs) as Permission[]) prefs[k] = saved[k] === true;
  } catch { /* fail closed */ }
  return prefs;
}

// Documents travel through the normal Markdown reader and may sync. Reject unsafe
// source at import, without changing how any previously imported book is rendered.
function checkedMarkdown(input:string) {
  const content = marked.parse(input,{async:false});
  const template = document.createElement('template');
  template.innerHTML = content;
  for (const node of template.content.querySelectorAll('*')) {
    if (!/^(H[1-6]|P|STRONG|EM|DEL|BLOCKQUOTE|PRE|CODE|UL|OL|LI|A|HR|BR|TABLE|THEAD|TBODY|TR|TH|TD|INPUT)$/.test(node.tagName))
      throw new Error('Send Markdown without HTML, images or embedded media.');
    for (const attr of node.attributes) {
      const ok = (node.tagName==='A' && (attr.name==='title' || (attr.name==='href' && /^https?:\/\//i.test(attr.value)))) ||
        (node.tagName==='CODE' && attr.name==='class' && /^language-[\w+-]+$/.test(attr.value)) ||
        (node.tagName==='OL' && attr.name==='start') ||
        (['TD','TH'].includes(node.tagName) && attr.name==='align') ||
        (node.tagName==='INPUT' && ['type','disabled','checked'].includes(attr.name) && node.getAttribute('type')==='checkbox' && node.hasAttribute('disabled'));
      if (!ok) throw new Error('Unsupported Markdown attribute or link. Use HTTP or HTTPS links only.');
    }
  }
  return input;
}

export function installConnect(hooks:Hooks) {
  const prefs = readPrefs();
  const digests=digestTools(hooks.journal,hooks.readText);
  scrollChanges.addEventListener('purge',digests.reset);
  const sources = new Map<string,Source>();
  const dialog = document.createElement('dialog');
  dialog.id = 'read-connect';
  dialog.setAttribute('aria-label','Read Connect');
  dialog.innerHTML = `
    <nav><strong>Read Connect</strong><button data-tab="maps">Mind maps</button><button data-tab="settings">Connection</button>
      <button data-close aria-label="Close Read Connect">×</button></nav>
    <section class="rc-settings">
      <h2>Connect an assistant</h2>
      <p>Allow local MCP clients to work with Read while this app is open. Your AI provider may process shared text in the cloud.</p>
      <label><input type="checkbox" name="enabled"> Enable Read Connect <span role="status"></span></label>
      <fieldset><legend>Access for local clients</legend>
        <label><input type="checkbox" name="metadata"> Current title, author, chapter and progress</label>
        <label><input type="checkbox" name="passage"> Share the selected text, page or chapter excerpt</label>
        <label><input type="checkbox" name="chapters"> Allow full chapters and text documents</label>
        <label><input type="checkbox" name="pdfPages"> Read and search page ranges and sections of the open PDF</label>
        <label><input type="checkbox" name="pdfNotes"> Share annotations and private notes from the open PDF</label>
        <label><input type="checkbox" name="pdfNavigate"> Allow navigation in the open PDF</label>
        <label><input type="checkbox" name="history"> Share reading history, time, chapters and progress</label>
        <label><input type="checkbox" name="logs"> Share journal passages from selections, focus and read-aloud</label>
        <label><input type="checkbox" name="scroll"> Capture and share visible text during normal reading</label>
        <p>Shares all retained scrolling passages, including those saved in Daily journal. Manage retention in Daily journal.</p>
        <p><button type="button" data-clear-scroll>Clear scrolling history</button></p>
        <label><input type="checkbox" name="digests"> Save daily digests in the desktop Journal</label>
        <p>Uses shared journal passages. Digests remain on this desktop until you delete them.</p>
        <label><input type="checkbox" name="knowledge"> Save knowledge maps in Daily Journal</label>
        <p>Maps remain until deleted. Personal observations stay on this desktop.</p>
        <label><input type="checkbox" name="recall"> Save recall questions and flashcards in Daily Journal</label>
        <p>Uses shared journal passages. Reviews and scores stay on this desktop.</p>
        <label><input type="checkbox" name="documents"> Add Markdown documents to the library</label>
        <p>New documents follow your library sync settings.</p>
        <label><input type="checkbox" name="maps"> Save mind maps on this device</label>
        <label><input type="checkbox" name="show"> Allow incoming maps to open immediately</label>
      </fieldset>
      <details><summary>Claude Desktop and ChatGPT setup</summary>
        <p>From the project folder, run <code>node mcp-server/setup.mjs</code> to print your local configuration. Use Node 22.18 or later. Connect using stdio, then ask your assistant to call read_status.</p>
        <p>All local clients running under your user account share these permissions. Switch off Read Connect to disconnect them.</p>
      </details>
      <p class="rc-last"></p>
    </section>
    <section class="rc-maps" hidden></section>`;
  document.body.append(dialog);
  const get = (s:string) => dialog.querySelector<HTMLElement>(s)!;
  const settings = get('.rc-settings');
  const maps = get('.rc-maps');
  const status = get('[role="status"]');
  const field = (name:Permission) => dialog.querySelector<HTMLInputElement>('input[name="'+name+'"]')!;
  let online = false;
  let tab = 'settings';
  let ready = false;
  let generation = 0;
  const canCapture=()=>online && prefs.enabled && prefs.history && prefs.logs && prefs.scroll;
  const capture=installScrollCapture(hooks.scrollPosition,()=>hooks.context('page'),
    ()=>hooks.notify('Could not access scrolling history on this desktop.'));
  const localKey='read.journal.captureScrolling';
  const localCapture=()=>localStorage.getItem(localKey)==='true';
  const refreshCapture=()=>capture(localCapture() || canCapture());
  get('[data-clear-scroll]').onclick=async ()=>{
    if (!window.confirm('Delete all scrolling passages on this desktop? Your regular journal will stay intact.')) return;
    capture(false);
    try {
      await clearScroll();
      hooks.notify('Scrolling history cleared.');
    } catch { hooks.notify('Could not clear scrolling history.'); }
    finally { refreshCapture(); }
  };
  const cursors = new Map<string,{current:NonNullable<Awaited<ReturnType<Hooks['context']>>>;offset:number}>();
  function paint() {
    for (const k of Object.keys(prefs) as Permission[]) field(k).checked = prefs[k];
    field('passage').disabled = !prefs.metadata;
    field('chapters').disabled = !prefs.passage;
    field('pdfPages').disabled=field('pdfNotes').disabled=!prefs.passage;
    field('pdfNavigate').disabled=!prefs.metadata;
    field('logs').disabled = !prefs.history;
    field('scroll').disabled = !prefs.logs;
    field('digests').disabled = !prefs.logs;
    field('knowledge').disabled = !prefs.logs;
    field('recall').disabled = !prefs.logs;
    field('show').disabled = !prefs.maps;
    status.textContent = online ? 'Ready' : 'Off';
    dialog.dataset.online = String(online);
    document.querySelectorAll('.rc-launch').forEach(el => el.classList.toggle('rc-on',online));
  }
  function view(name:string) {
    tab = name;
    settings.hidden = name!=='settings';
    maps.hidden = name!=='maps';
    for (const b of dialog.querySelectorAll('nav [data-tab]')) {
      b.setAttribute('aria-pressed',String(b.getAttribute('data-tab')===tab));
    }
    if (!dialog.open) dialog.showModal();
  }
  function display(map:SavedMap) {
    view('maps');
    maps.classList.add('rc-canvas');
    drawMap(maps,map,source => {
      dialog.close();
      void hooks.visit(source).catch(()=>hooks.notify('This passage is no longer available.'));
    },()=>void list());
  }
  async function list() {
    view('maps');
    maps.classList.remove('rc-canvas');
    maps.innerHTML = '<h2>Mind maps</h2><p>Saved on this desktop. Select a map to explore its branches.</p>';
    try {
      const items = await listMaps();
      if (maps.classList.contains('rc-canvas')) return;
      if (!items.length) maps.insertAdjacentHTML('beforeend','<p class="rc-empty">Ask your assistant to create a mind map of what you’re reading.</p>');
      for (const map of items) {
        const row = document.createElement('div');
        row.className = 'rc-row';
        const open = document.createElement('button');
        open.textContent = map.title;
        open.onclick = () => display(map);
        const meta = document.createElement('small');
        meta.textContent = map.nodes.length+' nodes · '+new Date(map.saved).toLocaleDateString();
        const del = document.createElement('button');
        del.textContent = 'Delete';
        del.onclick = async () => {
          if (!confirm('Delete “'+map.title+'” from this device?')) return;
          await deleteMap(map.id);
          row.remove();
        };
        row.append(open,meta,del);
        maps.append(row);
      }
    } catch { maps.textContent = 'Could not load local maps.'; }
  }
  get('[data-close]').onclick = () => dialog.close();
  get('[data-tab="maps"]').onclick = () => void list();
  get('[data-tab="settings"]').onclick = () => view('settings');
  dialog.addEventListener('keydown',e=>e.stopPropagation());
  dialog.addEventListener('keyup',e=>e.stopPropagation());
  function launch() { if (online) void list(); else view('settings'); }
  for (const [selector,cls,caption] of [
    ['.sidebar-nav','sidebar-nav-item','Read Connect'],
    ['.desk-menu','desk-button','Read Connect'],
    ['#settings-appearance .desk-paper','desk-button','Read Connect settings'],
    ['.min-library-head','desk-button',''],
  ]) {
    const host = document.querySelector(selector);
    if (!host) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls+' rc-launch';
    b.title = 'Read Connect';
    b.setAttribute('aria-label','Read Connect');
    const icon = createElement(Network);
    icon.setAttribute('width','17');
    icon.setAttribute('height','17');
    b.append(icon);
    if (caption) {
      const span = document.createElement('span');
      span.textContent = caption;
      b.append(span);
    }
    b.onclick = () => selector.startsWith('#settings') ? view('settings') : launch();
    host.append(b);
  }

  configureFigures(book=>online && prefs.metadata && prefs.passage && hooks.openId()===book);
  function requireAccess(allowed:boolean) {
    if (!online || !allowed) throw new Error('Permission disabled in Read Connect → Connection.');
  }
  async function handle(input:unknown) {
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success) throw new Error('Invalid Read Connect request.');
    const {tool,args} = parsed.data;
    const session = generation;
    requireAccess(true);
    get('.rc-last').textContent = 'Last request · '+tool+' · '+new Date().toLocaleTimeString();
    if (tool==='read_status') return {online, permissions:prefs};
    if (tool==='get_pdf_figure'||tool==='get_pdf_region') {
      requireAccess(prefs.metadata && prefs.passage);
      return takeFigure(args.token);
    }
    if (tool==='get_pdf_context'||tool==='get_pdf_selection'||tool==='get_pdf_annotations'||tool==='get_pdf_pages'||
        tool==='get_pdf_chapter'||tool==='navigate_pdf'||tool==='search_pdf') {
      requireAccess(prefs.metadata && (tool==='navigate_pdf'?prefs.pdfNavigate:prefs.passage));
      const pdf=hooks.pdf();
      if (!pdf) throw Error('Open a PDF in the desktop study reader.');
      if (tool==='navigate_pdf') return pdf.navigate(args.page);
      if (tool==='get_pdf_annotations') {requireAccess(prefs.pdfNotes);return pdf.marks(args.page,args.offset);}
      if (tool==='get_pdf_selection') return pdf.visible(true);
      const ctx=pdf.context();
      if (tool==='get_pdf_context') return {...ctx,...pdf.visible()};
      const allowed=()=>session===generation && hooks.pdf()===pdf && prefs.passage && prefs.pdfPages;
      requireAccess(allowed());
      let result;
      if (tool==='search_pdf') result=await pdf.search(args.query,args.startPage);
      else if (tool==='get_pdf_pages') result=await pdf.pages(args.startPage,args.endPage,args.offset);
      else {
        if (!ctx.startPage || !ctx.endPage) throw Error('No outline section here. Use get_pdf_pages with a page range.');
        if (args.startPage && args.startPage<ctx.startPage) throw Error('Requested page is outside this section.');
        result={...ctx,...await pdf.pages(args.startPage||ctx.startPage,ctx.endPage,args.offset)};
      }
      requireAccess(allowed());
      return result;
    }
    if (tool==='get_daily_digest_context') {
      requireAccess(prefs.history && prefs.logs);
      const data=await digests.context(args,canCapture());
      requireAccess(session===generation && prefs.history && prefs.logs);
      return data;
    }
    if (tool==='save_knowledge_map') {
      const allowed=()=>online && session===generation && prefs.history && prefs.logs && prefs.knowledge;
      requireAccess(allowed());
      validateKnowledge(args);
      const {refs,valid,passage}=digests.references(args.contextId,args.date,args.concepts.flatMap(c=>c.sources));
      const result=await saveKnowledge(args,refs,passage,()=>allowed() && valid());
      hooks.notify('Knowledge map saved for '+result.date);
      return result;
    }
    if (tool==='save_recall_deck') {
      const allowed=()=>online && session===generation && prefs.history && prefs.logs && prefs.recall;
      requireAccess(allowed());
      validateRecall(args);
      const {refs,valid}=digests.references(args.contextId,args.date,args.cards.flatMap(card=>card.sources));
      const result=await saveDeck(args,refs,()=>allowed() && valid());
      hooks.notify('Recall deck saved for '+result.date);
      return result;
    }
    if (tool==='save_daily_digest') {
      const allowed=()=>online && session===generation && prefs.history && prefs.logs && prefs.digests;
      requireAccess(allowed());
      const result=await digests.save(args,allowed);
      hooks.notify('Daily digest saved for '+result.date);
      return result;
    }
    if (tool==='get_reading_history') {
      requireAccess(prefs.history);
      return history(hooks.journal(),args);
    }
    if (tool==='get_reading_passages') {
      requireAccess(prefs.history && prefs.logs);
      const includeScroll=canCapture();
      const result=await passages(hooks.readText,args,includeScroll);
      requireAccess(session===generation && prefs.history && prefs.logs && (!includeScroll || canCapture()));
      return result;
    }
    if (tool==='get_reading_context' || tool==='get_current_chapter') {
      const scope = tool==='get_current_chapter' ? 'chapter' : args.scope || (args.cursor?'chapter':'metadata');
      if (args.cursor && scope!=='chapter') throw new Error('Only chapter requests accept a cursor.');
      const full = tool==='get_current_chapter' || !!args.cursor;
      const allowed = () => prefs.metadata && (scope==='metadata' || prefs.passage) && (!full || prefs.chapters);
      requireAccess(allowed());
      const previous = args.cursor && cursors.get(args.cursor);
      if (args.cursor && (!previous || previous.current.bookId!==hooks.openId()))
        throw new Error('Chapter cursor expired or book changed. Request the chapter again.');
      const current = previous ? previous.current : await hooks.context(scope);
      requireAccess(allowed() && session===generation);
      if (!current) return {reading:false};
      if (tool==='get_current_chapter' && current.format==='pdf') throw new Error('Use get_pdf_chapter for outline sections or get_pdf_pages for page ranges.');
      const {bookId,location,...publicContext} = current;
      const source = crypto.randomUUID();
      sources.set(source,{bookId,location,title:current.title,chapter:current.chapter});
      if (sources.size>256) sources.delete(sources.keys().next().value!);
      if (scope==='chapter' && current.format!=='pdf') {
        const {nextOffset,...part} = chunk(current.text || '',previous ? previous.offset : 0,prefs.chapters ? 16000 : 24000);
        const nextCursor = nextOffset && prefs.chapters ? crypto.randomUUID() : null;
        if (nextCursor && nextOffset) {
          cursors.set(nextCursor,{current,offset:nextOffset});
          if (cursors.size>8) cursors.delete(cursors.keys().next().value!);
        }
        return {reading:true,scope,source,...publicContext,...part,nextCursor,
          ...(nextOffset && !nextCursor ? {notice:'Enable full chapters in Read Connect to continue.'} : {})};
      }
      return {reading:true,scope,source,...publicContext};
    }
    if (tool==='send_document') {
      requireAccess(prefs.documents);
      const id = await hooks.document(args.title,checkedMarkdown(args.markdown));
      hooks.notify('Added “'+args.title+'” to your library');
      return {saved:true,id,title:args.title};
    }
    requireAccess(prefs.maps);
    validateTree(args);
    const refs:Record<string,Source> = {};
    for (const node of args.nodes) {
      if (!node.source) continue;
      const ref = sources.get(node.source);
      if (!ref) throw new Error('Unknown source. Request current reading context again or omit the source.');
      refs[node.source] = ref;
    }
    const map:SavedMap = {...args,id:crypto.randomUUID(),saved:Date.now(),sources:refs};
    await saveMap(map);
    const show = !!args.show && online && session===generation && prefs.show;
    if (show) display(map);
    else {
      hooks.notify('Mind map saved in Read Connect');
      if (dialog.open && tab==='maps' && !maps.classList.contains('rc-canvas')) void list();
    }
    return {saved:true,id:map.id,title:map.title,nodes:map.nodes.length,shown:show};
  }
  async function start() {
    revokeFigure();
    digests.reset();
    capture(false);
    generation++;
    cursors.clear();
    sources.clear();
    online = false;
    field('enabled').disabled = true;
    try {
      if (prefs.enabled && !ready) {
        await listen<{id:number;request:unknown}>('read-connect-request', async ({payload}) => {
          let result;
          try { result = {data:await handle(payload.request)}; }
          catch (error) { result = {error:error instanceof Error ? error.message : 'Read could not complete the request.'}; }
          await invoke('connect_reply',{id:payload.id,result});
        });
        ready = true;
      }
      const token = Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
      await invoke('connect_start',{token:prefs.enabled ? token : null});
      online = prefs.enabled;
      paint();
    } catch {
      prefs.enabled = false;
      paint();
      status.textContent = 'Unavailable · restart the desktop app';
    } finally { field('enabled').disabled = false; refreshCapture(); }
  }
  for (const k of Object.keys(prefs) as Permission[]) {
    field(k).onchange = async () => {
      prefs[k] = field(k).checked;
      if (!prefs.metadata) { prefs.passage = false; sources.clear(); }
      if (!prefs.passage) prefs.chapters = false;
      if (!prefs.passage) prefs.pdfPages=prefs.pdfNotes=false;
      if (!prefs.metadata) prefs.pdfNavigate=false;
      if (!prefs.passage) revokeFigure();
      if (!prefs.chapters) cursors.clear();
      if (!prefs.history) prefs.logs = false;
      if (!prefs.logs) prefs.scroll = false;
      if (!prefs.logs) prefs.digests = false;
      if (!prefs.logs) prefs.knowledge = false;
      if (!prefs.logs) prefs.recall = false;
      if (k==='history' || k==='logs' || k==='scroll' || (k==='digests' && !prefs.digests) || (k==='knowledge' && !prefs.knowledge) || (k==='recall' && !prefs.recall)) digests.reset();
      if (!prefs.maps) prefs.show = false;
      if (k==='enabled') await start();
      else if (k==='history' || k==='logs' || k==='scroll') refreshCapture();
      paint();
      localStorage.setItem(key,JSON.stringify(prefs));
    };
  }
  paint();
  if (prefs.enabled) void start();
  else refreshCapture();
  return journalPanel(localCapture,canCapture,enabled=>{
    localStorage.setItem(localKey,String(enabled));
    refreshCapture();
  },hooks.notify,{...hooks.workspace,journal:hooks.journal,readText:hooks.readText,notify:hooks.notify,
    permissions:()=>({enabled:online,logs:prefs.history && prefs.logs,scroll:canCapture(),digests:prefs.digests,recall:prefs.recall,knowledge:prefs.knowledge}),
    connection:()=>new Promise<void>(resolve=>{
      dialog.addEventListener('close',()=>resolve(),{once:true});
      view('settings');
    })});
}
