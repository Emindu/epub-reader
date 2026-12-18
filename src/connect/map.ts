import type { MindMap } from '../../mcp-server/schema.ts';

export type Source = { bookId:string; title:string; chapter:string; location:string };
export type SavedMap = MindMap & {id:string; saved:number; sources:Record<string,Source>};

// Local-only structured data. Never render assistant-provided HTML, SVG or code.
function dbRequest<T>(operation:(store:IDBObjectStore)=>IDBRequest<T>):Promise<T> {
  return new Promise((resolve,reject) => {
    const open = indexedDB.open('read-connect',1);
    open.onupgradeneeded = () => open.result.createObjectStore('maps',{keyPath:'id'});
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('maps','readwrite');
      const req = operation(tx.objectStore('maps'));
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}
export const saveMap = (map:SavedMap) => dbRequest(s => s.put(map));
export const deleteMap = (id:string) => dbRequest(s => s.delete(id));
export const listMaps = async ():Promise<SavedMap[]> => (await dbRequest(s=>s.getAll())).sort((a,b)=>b.saved-a.saved);

type Item = MindMap['nodes'][number];
type Point = {x:number; y:number; color:number};
const colors = ['#ad633f','#407b79','#8264ac','#4873a2','#95712d','#9d5676'];
function svg<K extends keyof SVGElementTagNameMap>(name:K, attrs:Record<string,string|number>) {
  const element = document.createElementNS('http://www.w3.org/2000/svg',name);
  for (const [k,v] of Object.entries(attrs)) element.setAttribute(k,String(v));
  return element;
}
export function drawMap(host:HTMLElement, map:SavedMap, visit:(source:Source)=>void, back:()=>void) {
  host.innerHTML = `<header><button data-back>‹ Maps</button><h2></h2><button data-minus aria-label="Zoom out">−</button>
    <button data-fit>Fit</button><button data-plus aria-label="Zoom in">+</button>
    <button data-reset>Expand all</button><button data-export>SVG ↓</button></header>
    <div class="rc-plane"><svg role="group" aria-label="Interactive mind map"></svg></div>
    <footer><div><strong></strong><p></p></div><button data-fold></button><button data-visit>Open passage ↗</button></footer>`;
  const find = (s:string) => host.querySelector<HTMLElement>(s)!;
  const plane = find('.rc-plane');
  const canvas = host.querySelector('svg')!;
  const root = map.nodes.find(n=>!n.parent)!;
  const children = (node:Item) => map.nodes.filter(n=>n.parent===node.id);
  const collapsed = new Set<string>();
  const points = new Map<Item,Point>();
  const fold = find('[data-fold]');
  const visitButton = find('[data-visit]');
  let selected = root, scale = 1, left = 0, top = 0, width = 0, height = 0;
  find('h2').textContent = map.title;
  find('[data-back]').onclick = back;
  function transform() {
    canvas.style.transform = `translate(${left}px,${top}px) scale(${scale})`;
  }
  function fit() {
    scale = Math.min(1.25,(plane.clientWidth-32)/width,(plane.clientHeight-32)/height);
    left = (plane.clientWidth-width*scale)/2;
    top = (plane.clientHeight-height*scale)/2;
    transform();
  }
  function zoom(factor:number,x=plane.clientWidth/2,y=plane.clientHeight/2) {
    const next = Math.max(.025,Math.min(3,scale*factor));
    left = x-(x-left)*next/scale;
    top = y-(y-top)*next/scale;
    scale = next;
    transform();
  }
  find('[data-fit]').onclick = fit;
  find('[data-plus]').onclick = () => zoom(1.25);
  find('[data-minus]').onclick = () => zoom(.8);
  find('[data-reset]').onclick = () => { collapsed.clear(); render(); };
  plane.onwheel = e => {
    e.preventDefault();
    const rect = plane.getBoundingClientRect();
    zoom(e.deltaY>0 ? .88 : 1.14,e.clientX-rect.left,e.clientY-rect.top);
  };
  plane.onpointerdown = e => {
    if ((e.target as Element).closest('g')) return;
    plane.setPointerCapture(e.pointerId);
  };
  plane.onpointermove = e => {
    if (!plane.hasPointerCapture(e.pointerId)) return;
    left += e.movementX; top += e.movementY; transform();
  };
  function select(node:Item) {
    selected = node;
    find('footer strong').textContent = node.label;
    find('footer p').textContent = node.note || 'Drag to pan. Scroll to zoom. Select a branch to collapse it.';
    fold.hidden = !children(node).length;
    fold.textContent = collapsed.has(node.id) ? 'Expand' : 'Collapse';
    const source = node.source && map.sources[node.source];
    visitButton.hidden = !source;
    if (source) {
      visitButton.title = source.title + ' · ' + source.chapter;
      visitButton.onclick = () => visit(source);
    }
    for (const g of canvas.querySelectorAll('g')) {
      const active = g.dataset.id === node.id;
      g.setAttribute('aria-pressed',String(active));
      g.querySelector('rect')!.setAttribute('stroke-width',active?'3':'1');
    }
  }
  fold.onclick = () => {
    if (collapsed.has(selected.id)) collapsed.delete(selected.id);
    else collapsed.add(selected.id);
    render();
  };
  function render() {
    points.clear();
    let row = 0;
    width = 0;
    function place(node:Item,depth:number,color:number):number {
      const sub = collapsed.has(node.id) ? [] : children(node);
      const rows = sub.map((c,i)=>place(c,depth+1,depth?color:i%colors.length));
      const y = rows.length ? (rows[0]+rows[rows.length-1])/2 : 44+row++*94;
      const x = depth*244+8;
      points.set(node,{x,y,color});
      width = Math.max(width,x+204);
      return y;
    }
    place(root,0,0);
    height = row*94;
    canvas.replaceChildren();
    canvas.setAttribute('width',String(width));
    canvas.setAttribute('height',String(height));
    for (const [node,p] of points) {
      const parent = node.parent && map.nodes.find(n=>n.id===node.parent);
      if (!parent) continue;
      const a = points.get(parent)!;
      canvas.append(svg('path',{d:`M${a.x+196} ${a.y} C${p.x-24} ${a.y},${p.x-24} ${p.y},${p.x} ${p.y}`,fill:'none',stroke:colors[p.color],'stroke-width':2}));
    }
    const palette = getComputedStyle(host);
    for (const [node,p] of points) {
      const g = svg('g',{transform:`translate(${p.x},${p.y})`,tabindex:0,role:'button','aria-label':node.label,'data-id':node.id});
      const accent = colors[p.color];
      g.append(svg('rect',{x:0,y:-35,width:196,height:70,rx:12,stroke:accent,
        fill:node===root?accent:palette.getPropertyValue('--surface').trim()}));
      const lines = node.label.match(/.{1,21}(?:\s|$)|.{1,21}/gu) || [];
      lines.slice(0,3).forEach((line,i)=>{
        const text = svg('text',{x:98,y:5+(i-(Math.min(3,lines.length)-1)/2)*17,
          'text-anchor':'middle',fill:node===root?'white':palette.getPropertyValue('--text').trim(),
          'font-family':'Segoe UI, sans-serif','font-size':13,'font-weight':500});
        text.textContent = line.trim() + (i===2 && lines.length>3?'…':'');
        g.append(text);
      });
      if (collapsed.has(node.id) || node.source) {
        const flag = svg('text',{x:178,y:-20,fill:node===root?'white':accent,'font-size':12});
        flag.textContent = collapsed.has(node.id)?'+':'↗';
        g.append(flag);
      }
      g.onclick = () => select(node);
      g.onkeydown = e => { if (e.key==='Enter' || e.key===' ') { e.preventDefault(); select(node); } };
      canvas.append(g);
    }
    select(selected); fit();
  }
  find('[data-export]').onclick = () => {
    const copy = canvas.cloneNode(true) as SVGSVGElement;
    copy.removeAttribute('style');
    const link = document.createElement('a');
    link.download = 'mind-map.svg';
    link.href = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)],{type:'image/svg+xml'}));
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),3000);
  };
  render();
}
