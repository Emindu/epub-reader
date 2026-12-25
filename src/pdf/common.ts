import {createElement,type IconNode} from 'lucide';

export type Outline={href:string;label:string;subitems?:Outline[]};
export interface Hooks {
  downloadFigure?:(url:string,page:number)=>void;
  id:string;title:string;page:number;contents:Outline[];
  chapter:(page:number)=>string;
  /** Where a measured box is seen, when the pages are not shown where they are laid out. */
  seen?:(box:DOMRect)=>DOMRect;
  progress:(page:number)=>void;scale:(percent:number)=>void;
  notify:(text:string)=>void; fallback:()=>void;
  bookmarks:()=>{cfi:string;text:string}[];bookmark:()=>void;
  copy:(text:string)=>Promise<boolean>;
  exportFile:(name:string,text:string)=>Promise<string|null>;
  speak:(text:string)=>void;dictionary:(text:string,x:number,y:number)=>void;
  dictionaryMode?:()=> 'on-demand' | 'automatic' | 'off';
  listen:(start:import('./speech').Start)=>void;
  listening:()=>boolean;
  stopListening:()=>void;
  papers:()=>{id:string;title:string}[];
  readPaper:(id:string)=>Promise<Uint8Array>;
  ask:(text:string)=>void;
  engine:()=>string;
  study:(passage:string,question:string)=>Promise<string>;
}
export function element<K extends keyof HTMLElementTagNameMap>(tag:K,cls='',text='') {
  const node=document.createElement(tag);
  node.className=cls;
  node.textContent=text;
  return node;
}
export function button(label:string,run:()=>void,icon?:IconNode) {
  const b=element('button','rp-button');
  b.type='button';
  b.dataset.notText='';
  b.title=label;
  b.setAttribute('aria-label',label);
  if (icon) {
    const svg=createElement(icon);
    svg.setAttribute('width','17');svg.setAttribute('height','17');
    svg.setAttribute('stroke-width','1.7');
    b.append(svg);
  } else b.textContent=label;
  b.onclick=run;
  return b;
}
export function choice(label:string,options:Record<string,string>,initial:string,change:(value:string)=>void) {
  const select=element('select');
  select.title=label;
  select.setAttribute('aria-label',label);
  for (const [value,text] of Object.entries(options)) select.add(new Option(text,value));
  if (Object.prototype.hasOwnProperty.call(options,initial)) select.value=initial;
  select.onchange=()=>change(select.value);
  return select;
}
export function clamp(x:number,min:number,max:number) {
  return Math.min(max,Math.max(min,x));
}
