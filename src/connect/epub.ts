import type { Book, Rendition } from 'epubjs';
import { fragmentText } from './images';

type Frame = {document:Document; sectionIndex:number};
type Entry = {href:string;label:string;subitems?:Entry[]};
type Boundary = {index:number;id:string;label:string};

function decode(value:string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

// Navigation links may be relative to the nav file rather than the OPF.
function boundaries(book:Book, entries:Entry[]) {
  const items:Boundary[] = [];
  const paths = new Map<string,number>();
  book.spine.each((s:{href:string;index:number})=>paths.set(decode(s.href),s.index));
  function visit(entry:Entry,parentIndex?:number) {
    const [file,fragment=''] = (entry.href || '').split('#');
    const name = decode(file).replace(/^(\.\.?\/)+/,'');
    let index = paths.get(name);
    if (name && index===undefined) {
      const matches = [...paths].filter(([path])=>path.endsWith('/'+name) || name.endsWith('/'+path));
      if (matches.length===1) index=matches[0][1];
    }
    // A part may link to its own divider and contain several chapter files.
    // Keep nested headings within the parent's file together.
    if (index!==undefined && index!==parentIndex)
      items.push({index,id:decode(fragment),label:entry.label.trim()});
    entry.subitems?.forEach(child=>visit(child,index ?? parentIndex));
  }
  entries.forEach(entry=>visit(entry));
  return items.sort((a,b)=>a.index-b.index);
}

export function activeEpub(book:Book, rendition:Rendition, viewer:HTMLElement, toc:Entry[]) {
  const bounds = (viewer.querySelector('.epub-container') || viewer).getBoundingClientRect();
  const loc = rendition.location?.start;
  const frames = rendition.getContents() as unknown as Frame[];
  const visible = frames.flatMap(({document:doc,sectionIndex:index})=>{
    const frame = doc?.defaultView?.frameElement;
    if (!frame || !doc.body || getComputedStyle(frame).visibility==='hidden') return [];
    const r = frame.getBoundingClientRect();
    const width = Math.min(bounds.right,r.right)-Math.max(bounds.left,r.left);
    const height = Math.min(bounds.bottom,r.bottom)-Math.max(bounds.top,r.top);
    if (width<=1 || height<=1) return [];
    return [{root:doc.body,index,x:r.left,y:r.top,bounds,area:width*height}];
  });
  // Continuous mode preloads neighbouring iframes, sometimes with a pixel of overlap.
  const page = visible.sort((a,b)=>b.area-a.area || Number(b.index===loc?.index)-Number(a.index===loc?.index))[0];
  if (!page) throw new Error('EPUB page is still loading. Try again.');
  const {root,index} = page;
  const cfi = [loc,rendition.location?.end].find(p=>p?.index===index)?.cfi;
  const points = boundaries(book,toc);
  let position:Node|undefined;
  if (cfi && points.some(p=>p.index===index && p.id)) {
    try { position=rendition.getRange(cfi)?.startContainer; } catch { /* layout changing */ }
  }
  const startsHere = (p:Boundary)=>{
    if (p.index!==index) return p.index<index;
    if (!p.id) return true;
    const anchor = root.ownerDocument.getElementById(p.id);
    return !!anchor && !!position && (anchor.contains(position) ||
      !!(anchor.compareDocumentPosition(position)&Node.DOCUMENT_POSITION_FOLLOWING));
  };
  let at = points.length-1;
  while (at>=0 && !startsHere(points[at])) at--;
  const first = points.findIndex(p=>p.index===index);
  if (!position && first>=0 && at<first && points[first+1]?.index!==index) at=first;
  const start = points[at];
  const next = points[at+1];
  // With no enclosing TOC interval, never guess that front/back matter is a chapter.
  const mapped = start && (start.index===index || next && next.index>=index);
  const chapter = (mapped && start.label) || (next?.index!==index && root.querySelector('h1,h2')?.textContent?.trim()) || 'Section '+(index+1);

  async function readChapter() {
    const parts:string[] = [];
    const from = mapped ? start.index : index;
    const to = mapped && next ? next.index-(next.id?0:1) : index;
    for (let i=from;i<=to;i++) {
      const section = book.spine.get(i);
      if (!section || (i!==index && !section.linear)) continue;
      // Load detached XHTML for additional sections without turning pages or unloading the reader.
      const doc = i===index ? root.ownerDocument : await book.load(section.href) as Document;
      const body = doc.querySelector('body');
      if (!body) throw new Error('Missing EPUB section text.');
      const range = doc.createRange();
      range.selectNodeContents(body);
      if (mapped && i===from && start.id) {
        const anchor = doc.getElementById(start.id);
        if (!anchor) throw new Error('Chapter start missing in this EPUB. Try page scope.');
        if (anchor!==body) range.setStartBefore(anchor);
      }
      if (i===next?.index && next.id) {
        const end = doc.getElementById(next.id);
        if (!end) throw new Error('Chapter end missing in this EPUB. Try page scope.');
        if (end===body) break;
        range.setEndBefore(end);
      }
      parts.push(fragmentText(range.cloneContents()));
    }
    const text = parts.join('\n\n').trim();
    if (!text) throw new Error('No extractable text in this EPUB section.');
    return {text,basis:mapped && next?'toc':'spine'};
  }
  return {page,chapter,cfi,readChapter};
}
