import {button,element,type Hooks} from './common';
import type {extractor,Order,Run} from './flow';

export type Start={page:number;index?:number;text?:string;y?:number;x?:number;before?:string;occurrence?:number};
type Word={node:Text;start:number;end:number};
type Piece={run:Run;offset:number};
type Paragraph={node:Text;lines:Piece[]};
const normalize=(s:string)=>s.normalize('NFKC').replace(/[\s\u00ad-]/g,'').toLowerCase();

// The rendered PDF text nodes are different from the ones used for narration.
// Keep the surrounding text and page coordinates to disambiguate repeated words.
export function speechPoint(range:Range,page:number):Start|undefined {
  const node=range.startContainer;
  if (!(node instanceof Text)) return;
  const sheet=node.parentElement?.closest('.page[data-page-number]');
  const article=node.parentElement?.closest('.rs-paper article');
  const line=node.parentElement?.closest('p,h3,td');
  if (!sheet && !(article && line)) return;
  let at=range.startOffset;
  if (range.collapsed && at && (!node.data[at]||/\s/.test(node.data[at]))) at--;
  while(at<node.length && /\s/.test(node.data[at]))at++;
  if(at===node.length)return;
  while(at>0&&!/\s/.test(node.data[at-1]))at--;
  const point:Start={page,text:node.data.slice(at).split(/\s/)[0],before:node.data.slice(0,at)};
  if(sheet){
    const word=document.createRange();
    word.setStart(node,at);word.setEnd(node,at+1);
    const r=word.getBoundingClientRect(),bounds=sheet.getBoundingClientRect();
    point.page=Number(sheet.getAttribute('data-page-number'));
    point.x=(r.left-bounds.left)/bounds.width;point.y=(r.top-bounds.top)/bounds.height;
  } else if(article && line) {
    point.occurrence=[...article.querySelectorAll('p,h3,td')].filter(e=>e.textContent===node.data).indexOf(line);
    point.text=node.data;
  }
  return point;
}

export function narration(host:HTMLElement,h:Hooks,total:number,extract:ReturnType<typeof extractor>,
  order:()=>Order,current:()=>number,go:(n:number)=>void,signal:AbortSignal) {
  const key='read.pdf.listen.'+h.id;
  let saved:Start|undefined;
  try {
    const value=JSON.parse(localStorage.getItem(key)||'null');
    if (value?.page>=1 && value.page<=total && Number.isInteger(value.index)) saved=value;
  } catch { /* start at current page */ }
  let paragraphs:Paragraph[]=[],words:Word[]=[],page=0,width=1,height=1,first=-1,last=-1;
  let generation=0,frame=0;
  const layer=element('div','rp-narration');
  layer.setAttribute('aria-hidden','true');
  let pending=0;
  host.addEventListener('pointerdown',()=>clearTimeout(pending),{signal});
  host.addEventListener('click',e=>{
    if(!h.listening()||e.detail!==1||e.button||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    if(!(e.target instanceof Element)||!e.target.closest('.pdfViewer[data-mode="Select"] .textLayer span,.rs-paper article :is(p,h3,td)'))return;
    if(!window.getSelection()?.isCollapsed)return;
    let range=document.caretRangeFromPoint?.(e.clientX,e.clientY);
    if(!range){
      const pos=(document as Document & {caretPositionFromPoint?:(x:number,y:number)=>{offsetNode:Node;offset:number}|null})
        .caretPositionFromPoint?.(e.clientX,e.clientY);
      if(!pos)return;
      range=document.createRange();
      range.setStart(pos.offsetNode,pos.offset);range.collapse(true);
    }
    if(!range||!host.contains(range.startContainer))return;
    const point=speechPoint(range,current());
    if(!point)return;
    // Leave double clicks and drag selection available to the annotation toolbar.
    pending=window.setTimeout(()=>{
      if(h.listening()&&window.getSelection()?.isCollapsed)h.listen(point);
    },220);
  },{signal});
  function clear() {
    clearTimeout(pending);
    generation++;cancelAnimationFrame(frame);layer.remove();
    first=last=-1;page=0;paragraphs=[];words=[];
  }
  signal.addEventListener('abort',clear,{once:true});
  function finish() {
    saved=undefined;
    try {localStorage.removeItem(key);} catch { /* optional resume */ }
  }
  function controls(panel:HTMLElement) {
    panel.append(element('h4','','Read aloud'),button('Start at top of page',()=>h.listen({page:current(),index:0})));
    if (saved) panel.append(button('Resume narration · page '+saved.page,()=>{if(saved)h.listen(saved);}));
    panel.append(element('p','rp-caption','Select a passage and choose Read from here to continue across pages.'));
  }
  function match(start:Start) {
    if (start.text) {
      if(start.occurrence!=null){
        const block=paragraphs.filter(p=>p.node.data===start.text)[start.occurrence];
        const index=words.findIndex(w=>w.node===block?.node&&w.end>(start.before?.length||0));
        if(index>=0)return index;
      }
      if(start.x!=null && start.y!=null){
        let best=-1,score=Infinity;
        const before=normalize(start.before||''),token=normalize(start.text);
        for(const {node,lines} of paragraphs)for(const {run,offset} of lines){
          const dy=Math.abs((run.y-run.size*.91)/height-start.y);
          if(dy>Math.max(.012,run.size/height))continue;
          for(const part of run.text.matchAll(/\S+/g)){
            const pos=part.index!;
            const x=(run.x+(run.end-run.x)*pos/run.text.length)/width;
            const prefix=normalize(run.text.slice(0,pos));
            const d=dy*5+Math.abs(x-start.x)+(normalize(part[0]).includes(token)?0:.25)+(prefix.endsWith(before)?0:.1);
            if(d>=score)continue;
            score=d;best=words.findIndex(w=>w.node===node&&w.end>offset+pos);
          }
        }
        if(best>=0)return best;
      }
      const query=normalize(start.text).slice(0,48);
      let best=-1,score=Infinity;
      for (let i=0;i<paragraphs.length;i++) {
        const {node,lines}=paragraphs[i];
        const text=normalize(node.data);
        const at=text.indexOf(query);
        if (at<0) continue;
        const distance=start.y==null?0:Math.abs(lines[0].run.y/height-start.y);
        if (distance>=score) continue;
        score=distance;
        best=words.findIndex(w=>w.node===node&&normalize(node.data.slice(0,w.end)).length>at);
      }
      if (best>=0) return best;
      if (start.y!=null) {
        let near=0;
        for (const {node,lines} of paragraphs) for (const {run,offset} of lines) {
          const d=Math.abs((run.y-run.size)/height-start.y);
          if (d<score) {score=d;near=words.findIndex(w=>w.node===node&&w.end>offset);}
        }
        return Math.max(0,near);
      }
      throw Error('Could not locate that selection. Try a shorter phrase.');
    }
    return Math.min(words.length-1,Math.max(0,start.index??0));
  }
  async function load(start:Start,direction=1) {
    clear();
    const session=generation;
    for (let n=start.page;n>=1&&n<=total;n+=direction) {
      const sheet=await extract(n,order(),true);
      if (session!==generation||signal.aborted) return null;
      width=sheet.width;height=sheet.height;
      // Stable, detached text nodes keep speech independent of PDF.js page recycling.
      function add(text:string,lines:Piece[],heading=false) {
        if (!/[\p{L}\p{N}]/u.test(text)) return;
        const node=document.createTextNode(text);
        element(heading?'h3':'p').append(node);
        paragraphs.push({node,lines});
        for (const token of text.matchAll(/\S+/g))
          words.push({node,start:token.index!,end:token.index!+token[0].length});
      }
      for (const block of sheet.content) {
        if (block.kind==='table') {
          for (const row of block.cells) for (const run of row) add(run.text,[{run,offset:0}]);
        } else add(block.text,block.lines,block.kind==='heading');
      }
      if (!words.length) {
        if (start.text) throw Error('No readable text at the selected position.');
        continue;
      }
      page=n;
      const index=direction<0?words.length-1:n===start.page?match(start):0;
      if (page!==current()) go(page);
      return {words,index,page};
    }
    return null;
  }

  function draw() {
    layer.remove();layer.replaceChildren();
    if (first<0||page!==current()||signal.aborted) return;
    const a=words[first],b=words[last];
    const block=paragraphs.find(p=>p.node===a.node);
    if (!block) return;
    const flow=host.classList.contains('rs-active');
    const target=host.querySelector<HTMLElement>(flow?'.rs-paper article':'.page[data-page-number="'+page+'"]');
    const scroll=host.querySelector<HTMLElement>(flow?'.rs-paper':'.rp-scroll');
    if (!target||!scroll) return;
    const rect=target.getBoundingClientRect();
    function box(x:number,y:number,w:number,h:number) {
      const mark=element('i');
      Object.assign(mark.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'});
      layer.append(mark);
    }
    if (flow) {
      const matches=[...target.querySelectorAll('p,h3,td')].filter(e=>e.textContent===a.node.data);
      const occurrence=paragraphs.slice(0,paragraphs.indexOf(block)).filter(p=>p.node.data===a.node.data).length;
      const node=matches[occurrence]?.firstChild;
      if (!node) return;
      const range=document.createRange();
      range.setStart(node,a.start);range.setEnd(node,b.end);
      for (const r of range.getClientRects()) box(r.left-rect.left,r.top-rect.top,r.width,r.height);
    } else {
      for (const {run,offset} of block.lines) {
        const from=Math.max(0,a.start-offset),to=Math.min(run.text.length,b.end-offset);
        if (to<=from) continue;
        const step=(run.end-run.x)/run.text.length;
        box((run.x+step*from)*rect.width/width,(run.y-run.size*.91)*rect.height/height,
          (to-from)*step*rect.width/width,run.size*1.18*rect.height/height);
      }
    }
    target.append(layer);
    const mark=layer.firstElementChild?.getBoundingClientRect();
    const viewport=scroll.getBoundingClientRect();
    if (mark && (mark.top<viewport.top+12 || mark.bottom>viewport.bottom-16))
      scroll.scrollTop+=mark.top-viewport.top-viewport.height*.28;
    if (mark && (mark.left<viewport.left||mark.right>viewport.right))
      scroll.scrollLeft+=mark.left-viewport.left-18;
  }
  function redraw() {
    if (first<0) return;
    cancelAnimationFrame(frame);frame=requestAnimationFrame(draw);
  }
  function follow(from:number,to:number) {
    if (from===first || !words[from] || !words[to]) return;
    first=from;last=to;
    saved={page,index:first};
    try {localStorage.setItem(key,JSON.stringify(saved));} catch { /* session-only resume */ }
    if (page!==current()) go(page);
    redraw();
  }
  const observer=new ResizeObserver(redraw);
  observer.observe(host.querySelector('.rs-paper article')!);
  observer.observe(host.querySelector('.rp-scroll')!);
  signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  return {clear,load,follow,redraw,finish,controls,get page(){return page;},
    start:():Start=>saved?.page===current()?saved:{page:current()}};
}
