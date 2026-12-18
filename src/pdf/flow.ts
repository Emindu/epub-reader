import {Util,type PDFDocumentProxy} from 'pdfjs-dist';

export type Run={x:number;y:number;end:number;size:number;text:string};
type Row={y:number;cells:Run[]};
export type Block={kind:'heading'|'paragraph';text:string;lines:{run:Run;offset:number}[]}|{kind:'table';rows:string[][];cells:Run[][]};
export type Order='auto'|'single'|'double';
export type Sheet={width:number;height:number;rows:Row[]};
const recognized=new WeakMap<PDFDocumentProxy,Map<number,Sheet>>();
export function setRecognized(doc:PDFDocumentProxy,page:number,sheet?:Sheet) {
  if (!recognized.has(doc)) recognized.set(doc,new Map());
  if (sheet) recognized.get(doc)!.set(page,sheet);
  else recognized.get(doc)!.delete(page);
}
export type Region=[number,number,number,number];

async function readSheet(doc:PDFDocumentProxy,n:number):Promise<Sheet> {
  const page=await doc.getPage(n);
  const view=page.getViewport({scale:1});
  const runs:Run[]=[];
  for (const item of (await page.getTextContent()).items) {
    if (!('str' in item) || !item.str.trim()) continue;
    const matrix=Util.transform(view.transform,item.transform);
    const size=Math.hypot(matrix[2],matrix[3])||item.height||10;
    runs.push({x:matrix[4],y:matrix[5],end:matrix[4]+item.width*view.scale,size,text:item.str.trim()});
  }
  const rows:Row[]=[];
  for (const run of runs.sort((a,b)=>a.y-b.y||a.x-b.x)) {
    let row=rows[rows.length-1];
    if (!row || run.y-row.y>Math.max(2,run.size*.29)) {
      row={y:run.y,cells:[]};rows.push(row);
    }
    row.cells.push(run);
  }
  for (const row of rows) {
    const cells:Run[]=[];
    for (const item of row.cells.sort((a,b)=>a.x-b.x)) {
      const last=cells[cells.length-1];
      const gap=last?item.x-last.end:Infinity;
      if (last && gap<Math.max(6,item.size*.9)) {
        last.text+=(gap>item.size*.12?' ':'')+item.text;
        last.end=Math.max(last.end,item.end);
        last.size=Math.max(last.size,item.size);
      } else cells.push({...item});
    }
    row.cells=cells;
  }
  return {width:view.width,height:view.height,rows};
}

const rowText=(r:Row)=>r.cells.map(c=>c.text).join(' ');
function marginKey(sheet:Sheet,r:Row) {
  const y=r.y/sheet.height;
  if (y>.09 && y<.92) return '';
  return (y<.5?'top':'bottom')+rowText(r).toLowerCase().replace(/\d+/g,'#').replace(/\s+/g,'');
}

function tableLength(rows:Row[],start:number) {
  const first=rows[start].cells;
  if (first.length<2) return 0;
  let end=start+1;
  for (;end<rows.length;end++) {
    const row=rows[end];
    if (row.y-rows[end-1].y>first[0].size*2.6 || row.cells.length!==first.length ||
        row.cells.some((c,i)=>Math.min(Math.abs(c.x-first[i].x),Math.abs(c.end-first[i].end))>first[0].size)) break;
  }
  if (end-start<2) return 0;
  // Avoid treating parallel lines of prose as a two-column table.
  if (first.length===2 && !rows.slice(start,end).some(r=>r.cells.some(c=>/^[($€£+-]?\d/.test(c.text))) &&
      rows.slice(start,end).some(r=>r.cells.some(c=>c.text.length>22))) return 0;
  return end-start;
}

function blocks(rows:Row[],width:number,order:Order):Block[] {
  const out:Block[]=[];
  // Use a character-weighted median. Many short numeric cells should not
  // turn every sentence in the main text into a heading.
  const samples=rows.flatMap(r=>r.cells).sort((a,b)=>a.size-b.size);
  let remaining=samples.reduce((sum,c)=>sum+c.text.length,0)/2;
  const body=samples.find(c=>(remaining-=c.text.length)<=0)?.size||12;
  const middle=width/2;
  const left=(c:Run)=>c.end<middle+width*.012;
  const right=(c:Run)=>c.x>=middle-width*.012;
  const columns=order==='double' || (order==='auto' && (
    rows.filter(r=>r.cells.some(left)&&r.cells.some(right)).length>=3 ||
    (rows.filter(r=>r.cells.some(left)).length>=3 && rows.filter(r=>r.cells.some(right)).length>=3 &&
    rows.filter(r=>r.cells.some(c=>!left(c)&&!right(c))).length<=rows.length*.35)));
  function paragraphs(lines:Run[]) {
    let prev:Run|undefined;
    for (const line of lines) {
      const heading=line.size>=body*1.18 || /^(chapter|section|part)\s+[\divx]+\b/i.test(line.text);
      const last=out[out.length-1];
      if (!prev || heading || last?.kind!=='paragraph' || line.y-prev.y>body*1.65 ||
          line.x-prev.x>body*1.2 || /^(?:[•▪–]|\d+[.)])\s/.test(line.text)) {
        out.push({kind:heading?'heading':'paragraph',text:line.text,lines:[{run:line,offset:0}]});
      } else {
        last.text=/[a-z]-$/.test(last.text)&&/^[a-z]/.test(line.text)?last.text.slice(0,-1):last.text+' ';
        last.lines.push({run:line,offset:last.text.length});
        last.text+=line.text;
      }
      prev=line;
    }
  }
  let a:Run[]=[],b:Run[]=[];
  const flush=()=>{paragraphs(a);paragraphs(b);a=[];b=[];};
  for (let i=0;i<rows.length;i++) {
    const row=rows[i];
    const count=order==='double'?0:tableLength(rows,i);
    if (count) {
      flush();
      const cells=rows.slice(i,i+count).map(r=>r.cells);
      out.push({kind:'table',rows:cells.map(row=>row.map(c=>c.text)),cells});
      i+=count-1;
    } else if (columns && row.cells.every(c=>left(c)||right(c))) {
      for (const cell of row.cells) (cell.x<middle? a:b).push(cell);
    } else {
      if (columns) flush();
      a.push({...row.cells[0],text:rowText(row)});
      if (columns) flush();
    }
  }
  flush();
  return out;
}

export function extractor(doc:PDFDocumentProxy) {
  const cache=new Map<number,Promise<Sheet>>();
  function get(page:number) {
    const scanned=recognized.get(doc)?.get(page);
    if (scanned) return Promise.resolve(scanned);
    if (!cache.has(page)) {
      if (cache.size>=10) cache.delete(cache.keys().next().value!);
      cache.set(page,readSheet(doc,page));
    }
    return cache.get(page)!;
  }
  return async(page:number,order:Order,clean:boolean,area?:Region)=>{
    const sheet=await get(page);
    const repeated=new Set<string>();
    if (clean&&!area) {
      const neighbors=[page-1,page+1,page-2,page+2].filter(n=>n>0&&n<=doc.numPages);
      const samples=await Promise.all(neighbors.map(n=>get(n).catch(()=>null)));
      const totals=new Map<string,number>();
      for (const s of samples) if (s) {
        for (const key of new Set(s.rows.map(r=>marginKey(s,r)))) if (key) totals.set(key,(totals.get(key)||0)+1);
      }
      for (const [key,count] of totals) if (count>=Math.min(2,neighbors.length)) repeated.add(key);
    }
    let rows=sheet.rows;
    if (area) {
      const [x,y,w,h]=area;
      rows=rows.filter(r=>r.y>=y*sheet.height && r.y<=(y+h)*sheet.height)
        .map(r=>({...r,cells:r.cells.filter(c=>c.end>x*sheet.width && c.x<(x+w)*sheet.width)})).filter(r=>r.cells.length);
    } else if (clean) {
      rows=rows.filter(r=>{
        const key=marginKey(sheet,r);
        return !key || (!repeated.has(key) && !/^(?:page\s*)?\d+(?:\s*(?:of|\/)\s*\d+)?$/i.test(rowText(r)));
      });
    }
    const content=blocks(rows,sheet.width,area?'single':order);
    const text=content.map(b=>b.kind==='table'?b.rows.map(row=>row.join('\t')).join('\n'):b.text).join('\n\n');
    return {content,text,width:sheet.width,height:sheet.height};
  };
}

// Cache only search text, never PDF.js page objects or rendered layouts. OCR
// replaces the sheet object, so recognizing or clearing a page invalidates it.
export function searchText(){
  const cache=new Map<string,{text:string;scan?:Sheet}>();
  const limit=4_000_000;
  let size=0;
  return async(id:string,doc:PDFDocumentProxy,extract:ReturnType<typeof extractor>,page:number)=>{
    const key=id+':'+page;
    const scan=recognized.get(doc)?.get(page);
    const saved=cache.get(key);
    if(saved&&saved.scan===scan)return saved.text;
    const {text}=await extract(page,'auto',false);
    const previous=cache.get(key);
    if(previous){cache.delete(key);size-=previous.text.length;}
    if(text.length<=limit){
      // Keep the first pages hot even when a sequential scan exceeds the budget.
      if(size+text.length<=limit&&cache.size<4000){
        cache.set(key,{text,scan});
        size+=text.length;
      }
    }
    return text;
  };
}
