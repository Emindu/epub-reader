import {Highlighter,Underline,Pencil,Scan,StickyNote,MousePointer2,Copy,Volume2,Languages,MessageCircle,Trash2,BookOpen} from 'lucide';
import {button,clamp,element,type Hooks} from './common';
import {speechPoint} from './speech';
import {markStore} from './storage';

type Point=[number,number];
type Box=[number,number,number,number];
type Kind='Highlight'|'Underline'|'Drawing'|'Area'|'Note';
export type Mark={
  id:string;book:string;page:number;kind:Kind;color:string;text:string;note:string;
  boxes:Box[];points?:Point[];aspect?:number;image?:string;created:number;
};
const colors=['#edb727','#59bb8d','#e87596','#559de1','#9973dd'];
const names=['Gold','Mint','Rose','Blue','Violet'];
function access(book:string,change?:Mark|string) {
  return markStore<Mark[]>(change?'readwrite':'readonly',store=>{
    if(typeof change==='string')store.delete(change);
    else if(change)store.put(change);
    return store.index('book').getAll(book);
  }).then(rows=>rows.sort((a,b)=>a.created-b.created));
}

function shape(mark:Mark) {
  const wrap=element('div','rp-shape');
  wrap.style.color=mark.color;
  if (mark.points) {
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 1000 1000');
    svg.setAttribute('preserveAspectRatio','none');
    const line=document.createElementNS(svg.namespaceURI,'polyline');
    line.setAttribute('points',mark.points.map(([x,y])=>x*1000+','+y*1000).join(' '));
    line.setAttribute('stroke','currentColor');line.setAttribute('stroke-width','3');
    line.setAttribute('stroke-linecap','round');line.setAttribute('fill','none');
    svg.append(line);wrap.append(svg);
  }
  for (const [x,y,w,h] of mark.boxes) {
    const box=element('i','rp-'+mark.kind);
    Object.assign(box.style,{left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'});
    wrap.append(box);
  }
  return wrap;
}

function crop(page:HTMLElement,[x,y,w,h]:Box) {
  const canvas=page.querySelector('canvas');
  if (!canvas?.width) throw Error('Page is still loading.');
  const output=element('canvas');
  const width=w*canvas.width,height=h*canvas.height;
  const ratio=Math.min(1,1600/Math.max(width,height));
  output.width=Math.max(1,Math.round(width*ratio));
  output.height=Math.max(1,Math.round(height*ratio));
  output.getContext('2d')!.drawImage(canvas,x*canvas.width,y*canvas.height,width,height,0,0,output.width,output.height);
  return output.toDataURL('image/png');
}

export function annotations(host:HTMLElement,viewer:HTMLElement,tools:HTMLElement,h:Hooks,signal:AbortSignal,
  go:(page:number,top:number)=>void,showNotes:()=>void,refresh:()=>void,
  study:(page:number,text:string,area?:Mark)=>void) {
  let marks:Mark[]=[],color=colors[0],mode='Select';
  const pop=element('div','rp-pop');
  pop.hidden=true;
  pop.onmousedown=e=>e.preventDefault();
  host.append(pop);
  const modes=new Map<string,HTMLButtonElement>();
  const palette=element('div','rp-palette');
  palette.onmousedown=e=>e.preventDefault();
  const swatches=colors.map((c,i)=>{
    const b=button(names[i],()=>{
      color=c;
      swatches.forEach(s=>s.setAttribute('aria-pressed',String(s===b)));
    });
    b.textContent='';
    b.style.background=c;
    b.setAttribute('aria-pressed',String(c===color));
    palette.append(b);
    return b;
  });
  function select(next:string) {
    mode=next;
    viewer.dataset.mode=mode;
    modes.forEach((b,k)=>b.setAttribute('aria-pressed',String(mode===k)));
    pop.hidden=true;
  }
  for (const [label,icon] of [['Select',MousePointer2],['Drawing',Pencil],['Area',Scan],['Margin note',StickyNote]] as const) {
    const b=button(label,()=>select(mode===label?'Select':label),icon);
    modes.set(label,b);tools.append(b);
  }
  tools.append(palette);
  select('Select');

  function paint(page:HTMLElement) {
    page.querySelectorAll('.rp-shape,.rp-pin').forEach(n=>n.remove());
    for (const m of marks) if (m.page===Number(page.dataset.pageNumber)) {
      page.append(shape(m));
      if (m.note || m.kind==='Note') {
        const pin=button(m.note || 'Edit note',()=>edit(m),StickyNote);
        pin.classList.add('rp-pin');
        pin.style.top=clamp(m.boxes[0]?.[1]??m.points?.[0]?.[1]??0,0,.95)*100+'%';
        pin.style.background=m.color;
        page.append(pin);
      }
    }
  }
  function redraw(rows:Mark[]) {
    if (signal.aborted) return;
    marks=rows;
    viewer.querySelectorAll<HTMLElement>('.page[data-loaded]').forEach(paint);
    refresh();
  }
  const reload=()=>void access(h.id).then(redraw).catch(()=>h.notify('Could not open local PDF annotations.'));
  reload();
  window.addEventListener('read-pdf-synced',reload,{signal});
  async function save(change:Mark|string) {
    try {redraw(await access(h.id,change));window.dispatchEvent(new Event('read-pdf-changed'));return true;}
    catch {h.notify('Could not save the annotation locally.');return false;}
  }
  function make(page:HTMLElement,kind:Kind,boxes:Box[],text=''):Mark {
    return {id:crypto.randomUUID(),book:h.id,page:Number(page.dataset.pageNumber),kind,color,text,note:'',boxes,created:Date.now()};
  }
  function edit(mark:Mark) {
    const dialog=element('dialog','rp-dialog');
    const note=element('textarea');
    note.value=mark.note;
    note.placeholder='Write a note…';note.maxLength=8000;
    note.setAttribute('aria-label','PDF note');
    const bar=element('div','rp-actions');
    bar.append(button('Cancel',()=>dialog.close()),button('Save note',()=>{
      if (!note.value.trim() && mark.kind==='Note') {note.focus();return;}
      void save({...mark,note:note.value.trim()});
      dialog.close();
    }));
    dialog.append(element('strong','','Page '+mark.page+' · '+mark.kind),element('p','',mark.text.slice(0,260)),note,bar);
    dialog.onclose=()=>dialog.remove();
    host.append(dialog);dialog.showModal();note.focus();
  }
  function showSelection() {
    clearTimeout(selectionTimer);
    const selection=window.getSelection();
    pop.hidden=true;
    if (mode!=='Select' || !selection?.rangeCount || selection.isCollapsed ||
      !viewer.contains(selection.anchorNode) || !viewer.contains(selection.focusNode)) return;
    const range=selection.getRangeAt(0);
    const text=selection.toString().trim();
    if (!text) return;
    const groups:{page:HTMLElement;boxes:Box[];text:string}[]=[];
    for (const page of viewer.querySelectorAll<HTMLElement>('.page[data-loaded]')) {
      const layer=page.querySelector('.textLayer');
      if (!layer || !range.intersectsNode(layer)) continue;
      const slice=range.cloneRange();
      if (!layer.contains(range.startContainer)) slice.setStart(layer,0);
      if (!layer.contains(range.endContainer)) slice.setEnd(layer,layer.childNodes.length);
      const r=page.getBoundingClientRect();
      const boxes:Box[]=[];
      for (const rect of slice.getClientRects()) {
        if (rect.width<1 || rect.height<1 || rect.height>r.height*.4) continue;
        const box:Box=[(rect.left-r.left)/r.width,(rect.top-r.top)/r.height,rect.width/r.width,rect.height/r.height];
        if (!boxes.some(b=>b.every((v,i)=>Math.abs(v-box[i])<.0001))) boxes.push(box);
      }
      if (boxes.length) groups.push({page,boxes,text:slice.toString().trim()});
    }
    if (!groups.length) return;
    const start=speechPoint(range,Number(groups[0].page.dataset.pageNumber));
    function mark(kind:Kind) {
      for (const group of groups) {
        const m=make(group.page,kind,group.boxes,group.text);
        if (kind==='Note') {m.text=text;edit(m);break;}
        void save(m);
      }
      selection!.removeAllRanges();
    }
    const measured=range.getBoundingClientRect();
    const bounds=h.seen?.(measured)??measured;
    const x=bounds.left+bounds.width/2;
    const dictionaryMode=h.dictionaryMode?.();
    pop.replaceChildren();
    for (const [label,icon,run] of [
      ['Highlight',Highlighter,()=>mark('Highlight')],['Underline',Underline,()=>mark('Underline')],
      ['Note',StickyNote,()=>mark('Note')],
      ['Speak',Volume2,()=>h.speak(text)],['Ask AI',MessageCircle,()=>h.ask(text)],
      ['Read from here',BookOpen,()=>{selection.removeAllRanges();h.listen(start??{page:Number(groups[0].page.dataset.pageNumber),text:groups[0].text,y:groups[0].boxes[0][1]});}],
      ['Study selection',BookOpen,()=>study(Number(groups[0].page.dataset.pageNumber),text)],
      ['Copy',Copy,async()=>h.notify(await h.copy(text)?'Copied':'Could not copy selection.')],
    ] as const) pop.append(button(label,()=>{pop.hidden=true;run();},icon));
    if ((!dictionaryMode || dictionaryMode !== 'off') && (!dictionaryMode || /^[a-z]+(?:['’-][a-z]+)*$/i.test(text))) {
      const define=()=>{pop.hidden=true; /\s/.test(text)?h.notify('Select a single word.'):h.dictionary(text,x,bounds.bottom);};
      pop.insertBefore(button(dictionaryMode?'Define':'Dictionary',define,Languages),pop.children[3]);
      if(dictionaryMode==='automatic') h.dictionary(text,x,bounds.bottom);
    }
    pop.hidden=false;
    const frame=host.getBoundingClientRect();
    pop.style.left=clamp(x-frame.left-pop.offsetWidth/2,6,frame.width-pop.offsetWidth-6)+'px';
    pop.style.top=clamp(bounds.top-frame.top>54?bounds.top-frame.top-48:bounds.bottom-frame.top+6,4,frame.height-48)+'px';
  }
  // Only the web host supplies dictionaryMode. Touch handles can move
  // without another pointerup on the PDF layer.
  let selectionTimer = 0;
  if (h.dictionaryMode) {
    document.addEventListener('selectionchange', ()=>{
      clearTimeout(selectionTimer);
      const selection=window.getSelection();
      if (!selection || selection.isCollapsed || !viewer.contains(selection.anchorNode)) return;
      selectionTimer=window.setTimeout(()=>{if(!signal.aborted)showSelection();},200);
    },{signal});
    document.addEventListener('pointerdown',()=>clearTimeout(selectionTimer),{signal});
  }
  viewer.addEventListener('pointerup',()=>requestAnimationFrame(()=>{if(!signal.aborted)showSelection();}),{signal});
  viewer.addEventListener('keyup',showSelection,{signal});
  viewer.parentElement!.addEventListener('scroll',()=>{pop.hidden=true;},{signal});
  document.addEventListener('pointerdown',e=>{
    if (!(e.target instanceof Node && (pop.contains(e.target)||palette.contains(e.target)))) pop.hidden=true;
  },{signal});
  viewer.addEventListener('pointerdown',e=>{
    if (mode==='Select'||e.button!==0 || !e.isPrimary) return;
    const page=(e.target as Element).closest<HTMLElement>('.page[data-loaded]');
    if (!page) return;
    e.preventDefault();
    const r=page.getBoundingClientRect();
    const point=(ev:PointerEvent):Point=>[clamp((ev.clientX-r.left)/r.width,0,1),clamp((ev.clientY-r.top)/r.height,0,1)];
    const [x,y]=point(e);
    if (mode==='Margin note') {
      edit(make(page,'Note',[[x,y,0,0]]));select('Select');return;
    }
    const m=make(page,mode==='Drawing'?'Drawing':'Area',[]);
    if (m.kind==='Drawing') {m.points=[[x,y]];m.aspect=r.width/r.height;}
    let preview=shape(m);
    page.append(preview);
    page.setPointerCapture(e.pointerId);
    page.onpointermove=ev=>{
      const [a,b]=point(ev);
      if (m.points) m.points.push([a,b]);
      else m.boxes=[[Math.min(x,a),Math.min(y,b),Math.abs(x-a),Math.abs(y-b)]];
      const next=shape(m);
      preview.replaceWith(next);preview=next;
    };
    function clear() {
      preview.remove();
      page!.onpointermove=page!.onpointerup=page!.onpointercancel=page!.onlostpointercapture=null;
    }
    page.onpointercancel=page.onlostpointercapture=clear;
    page.onpointerup=()=>{
      clear();
      if (m.points) {
        if (m.points.length>1) void save(m);
      } else if (m.boxes.length && m.boxes[0][2]*r.width>5 && m.boxes[0][3]*r.height>5) {
        try {m.image=crop(page,m.boxes[0]);}
        catch {h.notify('Wait for the page to render and try again.');return;}
        void save(m);select('Select');showNotes();
      }
    };
  },{signal});
  function list(panel:HTMLElement) {
    panel.append(button('Export Markdown',async()=>{
      const lines=['# '+h.title,''];
      for (const m of marks) {
        lines.push('## '+h.chapter(m.page)+' · p. '+m.page+' · '+m.kind,'');
        if (m.text) lines.push('> '+m.text.replace(/\n/g,'\n> '),'');
        if (m.image) lines.push('![Area]('+m.image+')','');
        if (m.points) {
          const page=element('canvas');
          const aspect=m.aspect||.75;
          page.width=Math.round(1200*Math.min(1,aspect));
          page.height=Math.round(1200*Math.min(1,1/aspect));
          const ctx=page.getContext('2d')!;
          ctx.strokeStyle=m.color;ctx.lineWidth=3;ctx.lineJoin='round';
          for (const [x,y] of m.points) ctx.lineTo(x*page.width,y*page.height);
          ctx.stroke();lines.push('![Drawing]('+page.toDataURL()+')','');
        }
        if (m.note) lines.push(m.note,'');
      }
      try {
        if (await h.exportFile('PDF annotations.md',lines.join('\n'))) h.notify('Annotations exported.');
      } catch {h.notify('Could not export annotations.');}
    }));
    panel.append(element('p','rp-caption','Stored locally · '+marks.length+(marks.length===1?' annotation':' annotations')));
    if (!marks.length) panel.append(element('p','','Select text on a page, draw with the pen or drag an area to save a figure.'));
    let chapter='';
    for (const m of marks) {
      const title=h.chapter(m.page);
      if (title!==chapter) {chapter=title;panel.append(element('h4','',title));}
      const row=element('article');
      row.style.borderLeftColor=m.color;
      const link=button('Page '+m.page+' · '+m.kind,()=>go(m.page,m.boxes[0]?.[1]??m.points?.[0]?.[1]??0));
      if (m.image) {
        const img=element('img');img.src=m.image;img.alt='Area on page '+m.page;link.append(img);
      }
      row.append(link);
      if (m.image) row.append(button('Study figure',()=>study(m.page,'',m)));
      if (m.text) row.append(element('blockquote','',m.text));
      if (m.note) row.append(element('p','',m.note));
      row.append(button(m.note?'Edit note':'Add note',()=>edit(m)),button('Delete annotation',()=>{
        if (confirm('Delete this annotation and its note?')) void save(m.id);
      },Trash2));
      panel.append(row);
    }
  }
  return {paint,list,reset:()=>select('Select'),items:()=>marks,
    addNote:(page:number,note:string,text:string,id:string=crypto.randomUUID())=>save({id,book:h.id,page,kind:'Note',color,
      boxes:[[.5,.08,0,0]],text,note,created:Date.now()})};
}
