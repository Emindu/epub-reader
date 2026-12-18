import type {PDFDocumentProxy} from 'pdfjs-dist';
import {PDFViewer,PDFLinkService,PDFFindController,EventBus,ScrollMode,SpreadMode} from 'pdfjs-dist/web/pdf_viewer.mjs';
import viewerCss from 'pdfjs-dist/web/pdf_viewer.css?inline';
import {Library,PanelsTopLeft,ListTree,Bookmark,NotebookPen,Search,ChevronLeft,ChevronRight,X,Maximize,Minimize,Settings2} from 'lucide';
import {annotations} from './annotations';
import {installStudy} from './study';
import {narration} from './speech';
import {pdfAccess} from './access';
import {button,choice,clamp,element,type Hooks,type Outline} from './common';
import './reader.css';

export type StudyReader={addNote:ReturnType<typeof annotations>['addNote'];access:ReturnType<typeof pdfAccess>;voice:ReturnType<typeof narration>;go:(page:number)=>void;zoom:(percent:number)=>void;bookmarksChanged:()=>void;focus:()=>void;destroy:()=>void};
type Position={page:number;top:number;left:number;layout:string;zoom:string;theme:string;crop:string};

export function mount(container:HTMLElement,doc:PDFDocumentProxy,h:Hooks):StudyReader {
  const controller=new AbortController();
  const {signal}=controller;
  const key='read.pdf.position.'+h.id;
  let saved:Partial<Position>={};
  try {saved=JSON.parse(localStorage.getItem(key)||'{}') || {};} catch { /* start with defaults */ }
  const host=element('div','rp-host');
  // Keep the bundled viewer's generic page, button and root rules inside this reader.
  const style=element('style');
  style.textContent='@scope (.rp-host) {'+viewerCss.replace(/:root/g,':scope')+'}';
  const bar=element('div','rp-bar');
  const body=element('div','rp-body');
  const panel=element('aside','rp-panel');
  const stage=element('div','rp-stage');
  const scroll=element('div','rp-scroll');
  scroll.tabIndex=0;
  scroll.setAttribute('aria-label','PDF pages');
  const viewer=element('div','pdfViewer');
  scroll.append(viewer);stage.append(scroll);body.append(panel,stage);panel.hidden=true;
  host.append(style,bar,body);
  host.onclick=e=>e.stopPropagation();
  container.replaceChildren(host);
  const eventBus=new EventBus();
  const linkService=new PDFLinkService({eventBus,ignoreDestinationZoom:true});
  const findController=new PDFFindController({linkService,eventBus});
  const options={container:scroll,viewer,eventBus,linkService,findController,abortSignal:signal,
    removePageBorders:true,annotationEditorMode:-1,annotationMode:1,enableAutoLinking:false,
    maxCanvasPixels:12000000,enableDetailCanvas:false};
  const pdf=new PDFViewer(options);
  linkService.setViewer(pdf);
  linkService.setDocument(doc);
  let ready=false,page=h.page,tab='',timer=0;
  const tabs=new Map<string,HTMLButtonElement>();
  const navigation=element('div','rp-group');
  for (const [name,icon] of [['Pages',PanelsTopLeft],['Contents',ListTree],['Bookmarks',Bookmark],['Annotations',NotebookPen],['Find',Search]] as const) {
    const b=button(name,()=>open(tab===name?'':name),icon);
    tabs.set(name,b);navigation.append(b);
  }
  const number=element('input');
  number.type='number';number.min='1';number.max=String(doc.numPages);
  number.setAttribute('aria-label','Page number');
  number.value=String(page);
  number.onchange=()=>go(number.valueAsNumber||page);
  number.onkeydown=e=>{if(e.key==='Enter')number.blur();};
  const jump=element('div','rp-group');
  jump.append(button('Previous page',()=>go(page-1),ChevronLeft),number,element('span','','/ '+doc.numPages),
    button('Next page',()=>go(page+1),ChevronRight));
  const layout=choice('Page layout',{continuous:'Continuous',single:'Single page',double:'Two pages'},saved.layout||'',()=>arrange());
  const scale=choice('PDF zoom',{'page-width':'Fit width','page-fit':'Fit page','0.75':'75%','1':'100%','1.25':'125%','1.5':'150%','2':'200%',custom:'Custom…'},'page-width',value=>{
    if (value==='custom') {
      const input=element('input');
      input.type='number';input.min='25';input.max='400';input.value=String(Math.round(pdf.currentScale*100));
      input.setAttribute('aria-label','Custom zoom percentage');
      scale.hidden=true;scale.after(input);input.focus();input.select();
      input.onkeydown=e=>{if(e.key==='Enter')input.blur();};
      input.onblur=()=>{scale.hidden=false;input.remove();zoom(input.valueAsNumber||pdf.currentScale*100);};
    } else {zoomValue=value;arrange();}
  });
  let zoomValue=saved.zoom||'page-width';
  const theme=choice('PDF theme',{original:'Original',light:'Light',sepia:'Sepia',dark:'Dark'},saved.theme||'original',value=>{
    host.dataset.theme=value;remember();
  });
  host.dataset.theme=theme.value;
  const crop=choice('Crop margins',{'0':'Full margins','5':'Crop 5%','10':'Crop 10%'},saved.crop||'0',()=>arrange());
  const tools=element('div','rp-group');
  function toggleFocus() {
    host.classList.toggle('rp-focus');
    if (host.classList.contains('rp-focus')) open('');
  }
  const focus=button('Focus reading',toggleFocus,Maximize);
  const exit=button('Exit focus',()=>host.classList.remove('rp-focus'),Minimize);
  exit.classList.add('rp-exit');
  host.append(exit);
  const settings=button('PDF settings',()=>open(tab==='PDF settings'?'':'PDF settings'),Settings2);
  tabs.set('PDF settings',settings);
  bar.append(navigation,jump,layout,scale,tools,focus,settings);
  const notes=annotations(host,viewer,tools,h,signal,(p,y)=>go(p,y),()=>open('Annotations'),()=>{
    if (tab==='Annotations') open(tab);
    companion.related();
  },(p,text,area)=>companion.inspect(p,text,area));
  const companion=installStudy(host,stage,bar,doc,h,notes,signal,()=>page,go,()=>open(''));
  const voice=narration(host,h,doc.numPages,companion.extract,companion.order,()=>page,go,signal);
  const access=pdfAccess(host,h,doc.numPages,notes,companion.extract,()=>page,go,signal);
  bar.append(button('Research',async()=>{
    const {research}=await import('./research');
    if(signal.aborted||host.querySelector('.rx'))return;
    h.stopListening();
    research(host,h,doc,page,go,companion.refreshText,signal);
  },Library));

  const search=element('input');
  search.type='search';search.placeholder='Search this PDF';search.setAttribute('aria-label',search.placeholder);
  const count=element('span','rp-caption');
  function find(again=false,previous=false) {
    eventBus.dispatch('find',{source:host,type:again?'again':'',query:search.value,caseSensitive:false,
      entireWord:false,highlightAll:true,findPrevious:previous,matchDiacritics:false});
  }
  search.oninput=()=>find();
  search.onkeydown=e=>{if(e.key==='Enter')find(true,e.shiftKey);};
  for (const event of ['updatefindmatchescount','updatefindcontrolstate']) {
    eventBus.on(event,({matchesCount,state}:{matchesCount:{current:number;total:number};state:number})=>{
      count.textContent=!search.value?'':state===3?'Finding…':matchesCount.total?matchesCount.current+' / '+matchesCount.total:'No matches';
    },{signal});
  }
  const thumbs=new IntersectionObserver(entries=>{
    for (const entry of entries) {
      const target=entry.target as HTMLButtonElement;
      if (entry.isIntersecting && !target.querySelector('canvas')) {
        const canvas=element('canvas');
        target.prepend(canvas);
        void doc.getPage(Number(target.dataset.page)).then(async p=>{
          if (!canvas.isConnected) return;
          const viewport=p.getViewport({scale:260/p.getViewport({scale:1}).width});
          canvas.width=viewport.width;canvas.height=viewport.height;
          await p.render({canvas,viewport}).promise;
        }).catch(()=>canvas.remove());
      } else if (!entry.isIntersecting) target.querySelector('canvas')?.remove();
    }
  },{root:panel,rootMargin:'250px'});
  function thumbnail(n:number,label:string) {
    const b=button(label,()=>go(n));
    b.dataset.page=String(n);b.classList.add('rp-thumb');
    b.setAttribute('aria-current',String(n===page));
    panel.append(b);thumbs.observe(b);
  }
  function tree(items:Outline[],parent:HTMLElement) {
    for (const item of items) {
      const b=button(item.label,()=>go(Number(item.href.slice(9))));
      if (item.subitems?.length) {
        const group=element('details'),head=element('summary');
        head.textContent=item.label;
        group.append(head,button('Go to section',()=>b.click()));
        tree(item.subitems,group);parent.append(group);
      } else parent.append(b);
    }
  }
  function open(name:string) {
    if (name==='Find' || name==='Annotations') companion.original();
    if (tab==='Find' && name!==tab) eventBus.dispatch('findbarclose',{source:host});
    tab=name;
    tabs.forEach((b,k)=>b.setAttribute('aria-pressed',String(name===k)));
    thumbs.disconnect();panel.replaceChildren();panel.hidden=!name;
    if (!name) return;
    const heading=element('div','rp-heading');
    heading.append(element('strong','',name),button('Close panel',()=>open(''),X));
    panel.append(heading);
    if (name==='Pages') {
      for (let n=1;n<=doc.numPages;n++) thumbnail(n,'Page '+n);
      panel.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'});
    } else if (name==='Contents') {
      if (h.contents.length) tree(h.contents,panel);
      else panel.append(element('p','','This PDF has no outline.'),button('Browse pages',()=>open('Pages')));
    } else if (name==='Bookmarks') {
      panel.append(button('Toggle current bookmark',h.bookmark));
      for (const mark of h.bookmarks()) {
        if (!mark.cfi.startsWith('pdf-page-')) continue;
        const p=Number(mark.cfi.slice(9));
        thumbnail(p,'Page '+p+' · '+mark.text.slice(0,64));
      }
    } else if (name==='Annotations') notes.list(panel);
    else if (name==='Find') {
      const actions=element('div','rp-actions');
      actions.append(count,button('Previous match',()=>find(true,true),ChevronLeft),button('Next match',()=>find(true),ChevronRight));
      panel.append(search,actions);search.focus();search.select();if(search.value)find();
    } else {
      voice.controls(panel);
      panel.append(element('h4','','Paper'),theme,element('h4','','Margins'),crop,
        element('p','rp-caption','Cropping hides the same percentage from each edge. The PDF file stays unchanged.'),
        button('Open in original viewer',h.fallback),element('p','rp-caption','Change the default PDF reader in Settings → Appearance.'));
    }
  }
  function position():Position {
    const rect=pdf.getPageView(page-1)?.div.getBoundingClientRect();
    const box=scroll.getBoundingClientRect();
    return {page,top:rect?.height?(box.top-rect.top)/rect.height:0,left:rect?.width?(box.left-rect.left)/rect.width:0,
      layout:layout.value,zoom:zoomValue,theme:theme.value,crop:crop.value};
  }
  function persist() {
    if (!ready || !scroll.clientHeight) return;
    try {localStorage.setItem(key,JSON.stringify(position()));} catch { /* library still stores the page */ }
  }
  function remember() {
    clearTimeout(timer);timer=window.setTimeout(persist,200);
  }
  function restore(pos:Partial<Position>) {
    if (pos.page!==page) return;
    const r=pdf.getPageView(page-1)?.div.getBoundingClientRect();
    if (!r?.height) return;
    const box=scroll.getBoundingClientRect();
    scroll.scrollTop+=r.top-box.top+(pos.top||0)*r.height;
    if (pos.left!=null) scroll.scrollLeft+=r.left-box.left+pos.left*r.width;
  }
  function go(p:number,y?:number) {
    const next=clamp(Math.round(p),1,doc.numPages);
    if (!ready) {page=next;return;}
    pdf.currentPageNumber=next;
    if (y!=null) restore({page:next,top:y-.1});
    else if (Number(crop.value)) restore({page:next,top:Number(crop.value)/100});
    remember();
  }
  function showScale() {
    const percent=Math.round(pdf.currentScale*100);
    h.scale(percent);
    scale.querySelector('option[value=actual]')?.remove();
    if (Array.from(scale.options).some(o=>o.value===zoomValue)) scale.value=zoomValue;
    else {
      const actual=new Option(percent+'%','actual');
      actual.disabled=true;
      scale.add(actual);scale.value='actual';
    }
  }
  function arrange(pos?:Partial<Position>) {
    if (!ready) return;
    const anchor=pos||position();
    pdf.scrollMode=layout.value==='single'?ScrollMode.PAGE:ScrollMode.VERTICAL;
    pdf.spreadMode=layout.value==='double'?SpreadMode.ODD:SpreadMode.NONE;
    const inset=Number(crop.value);
    viewer.style.setProperty('--rp-crop',inset+'%');
    if (zoomValue==='page-width'||zoomValue==='page-fit') {
      // Leave a small gutter for the spread seam and page edges. Zoom a
      // cropped page around the visible paper rather than the hidden margins.
      const view=pdf.getPageView((anchor.page||page)-1);
      const width=(scroll.clientWidth-28)/(layout.value==='double'?2:1);
      const height=scroll.clientHeight-28;
      const fitWidth=width*view.scale/view.width;
      const fitPage=Math.min(fitWidth,height*view.scale/view.height);
      const fit=zoomValue==='page-width'?fitWidth:fitPage;
      pdf.currentScale=Math.max(.05,fit/(1-2*inset/100));
    } else pdf.currentScale=clamp(Number(zoomValue)||1,.25,4);
    go(anchor.page||page);
    if (anchor.top!=null) restore(anchor);
    if (zoomValue.startsWith('page-')) scroll.scrollLeft=(scroll.scrollWidth-scroll.clientWidth)/2;
    showScale();remember();
  }
  function zoom(percent:number) {
    zoomValue=String(clamp(percent,25,400)/100);arrange();
  }
  const resize=new ResizeObserver(()=>{
    if (ready && zoomValue.startsWith('page-') && scroll.clientWidth) arrange();
  });
  resize.observe(scroll);
  function fallback() {
    if (signal.aborted) return;
    h.notify('Unable to render this PDF. Opening the original viewer.');
    h.fallback();
  }
  const timeout=window.setTimeout(fallback,20000);
  eventBus.on('pagesinit',()=>{
    clearTimeout(timeout);
    ready=true;
    try {arrange(saved.page===page?saved:{page});}
    catch {fallback();}
  },{signal});
  eventBus.on('pagechanging',({pageNumber}:{pageNumber:number})=>{
    page=pageNumber;
    number.value=String(page);
    panel.querySelector('[aria-current=true]')?.setAttribute('aria-current','false');
    panel.querySelector('[data-page="'+page+'"]')?.setAttribute('aria-current','true');
    if (ready) {h.progress(page);remember();}
    companion.changed();
  },{signal});
  eventBus.on('pagerendered',({source,error}:{source:{div:HTMLElement};error?:Error})=>{
    if (error) {queueMicrotask(fallback);return;}
    notes.paint(source.div);
    voice.redraw();
  },{signal});
  eventBus.on('scalechanging',()=>{if(ready)showScale();},{signal});
  scroll.addEventListener('scroll',remember,{signal});
  window.addEventListener('pagehide',persist,{signal});
  document.addEventListener('keydown',e=>{
    if (!host.isConnected || document.querySelector('dialog[open],.modal-backdrop:not([hidden])') || !scroll.clientHeight) return;
    if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='f') {
      e.preventDefault();e.stopImmediatePropagation();host.classList.remove('rp-focus');open('Find');
    }
    if (e.key==='Escape') {
      if (host.classList.contains('rp-focus')) host.classList.remove('rp-focus');
      else if (tab) open('');
      else companion.escape();
      notes.reset();
    }
    if (e.target===scroll && ['PageDown','PageUp',' '].includes(e.key)) e.preventDefault();
  },{signal,capture:true});
  function destroy() {
    h.stopListening();
    persist();ready=false;
    clearTimeout(timeout);clearTimeout(timer);
    resize.disconnect();thumbs.disconnect();
    controller.abort();
    // PDF.js supports null to cancel rendering and release the current document.
    pdf.setDocument(null!);
    host.remove();
  }
  try {
    pdf.setDocument(doc);
    void pdf.pagesPromise.catch(fallback);
  } catch (err) {destroy();throw err;}
  return {addNote:notes.addNote,access,voice,go,zoom,destroy,focus:toggleFocus,bookmarksChanged:()=>{if(tab==='Bookmarks')open(tab);}};
}
