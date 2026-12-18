import {passage} from '../connect/passage';
import {chunk} from '../connect/history';
import {cleanImageLinks} from '../connect/images';
import type {Hooks,Outline} from './common';
import type {annotations} from './annotations';
import type {extractor} from './flow';

function headings(items:Outline[]):{page:number;name:string}[] {
  return items.flatMap(t=>[{page:Number(t.href.slice(9)),name:t.label},...headings(t.subitems||[])]);
}

export function pdfAccess(host:HTMLElement,h:Hooks,total:number,notes:ReturnType<typeof annotations>,
  extract:ReturnType<typeof extractor>,current:()=>number,go:(n:number)=>void,signal:AbortSignal) {
  const outline=headings(h.contents).sort((a,b)=>a.page-b.page);
  function context() {
    const page=current();
    const previous=outline.filter(t=>t.page<=page);
    const heading=previous[previous.length-1];
    const last=(outline.find(t=>t.page>page)?.page??total+1)-1;
    return {title:h.title,page,totalPages:total,chapter:heading?.name||h.chapter(page),
      startPage:heading?.page,endPage:heading?last:undefined};
  }
  function view() {
    const flow=host.classList.contains('rs-active');
    const scroll=host.querySelector<HTMLElement>(flow?'.rs-paper':'.rp-scroll')!;
    const root=host.querySelector<HTMLElement>(flow?'.rs-paper article':'.page[data-page-number="'+current()+'"] .textLayer');
    return {scroll,root:host.querySelector('.rx[open]') || (flow&&!root?.matches('[data-readable]'))?null:root,flow};
  }
  function stamp() {
    const {scroll,root,flow}=view();
    return root && scroll.clientHeight?JSON.stringify([h.id,current(),flow,scroll.scrollTop,scroll.scrollLeft,scroll.clientWidth,scroll.clientHeight,scroll.scrollHeight,root.textContent?.length]):null;
  }
  function visible(selection=false) {
    const {scroll,root}=view();
    if (!root || !scroll.clientHeight) return {text:'',truncated:false};
    return passage({root,x:0,y:0,bounds:scroll.getBoundingClientRect()},selection?'selection':'page');
  }
  const check=(p:number)=>{
    if (signal.aborted) throw Error('The document changed.');
    if (p<1||p>total) throw Error('Choose a page between 1 and '+total+'.');
  };
  async function pageText(n:number) {
    check(n);
    return cleanImageLinks((await extract(n,'auto',false)).text);
  }
  async function pages(startPage:number,endPage=startPage,offset=0) {
    check(startPage);check(endPage);
    if (endPage<startPage) throw Error('Page range is reversed.');
    const rows=[];
    let remaining=16000,n=startPage;
    for (;n<=endPage && remaining>1 && rows.length<12;n++) {
      const text=await pageText(n);
      if (offset>text.length) throw Error('Page offset out of range.');
      const part=chunk(text,offset,remaining);
      rows.push({page:n,text:part.text,offset});
      remaining-=part.text.length;
      if (part.nextOffset!=null) return {pages:rows,endPage,nextPage:n,nextOffset:part.nextOffset};
      offset=0;
    }
    return {pages:rows,endPage,nextPage:n<=endPage?n:null,nextOffset:0};
  }
  async function search(query:string,startPage=1) {
    check(startPage);
    const matches=[];
    let n=startPage;
    for (;n<=total && n<startPage+25;n++) {
      const text=await pageText(n);
      const i=text.toLowerCase().indexOf(query.toLowerCase());
      if (i>=0) matches.push({page:n,excerpt:text.slice(Math.max(0,i-100),i+query.length+180)});
    }
    return {matches,nextPage:n<=total?n:null};
  }
  function marks(page?:number,offset=0) {
    if (page) check(page);
    const all=notes.items().filter(m=>!page||m.page===page);
    return {annotations:all.slice(offset,offset+10).map(({page,kind,text,note,created})=>({
      page,kind,text:text.slice(0,2000),truncated:text.length>2000,note,created})),nextOffset:offset+10<all.length?offset+10:null};
  }
  return {context,stamp,visible,pages,search,marks,navigate(n:number){check(n);go(n);return {page:n};}};
}
