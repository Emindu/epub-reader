import {unzipSync} from 'fflate';
import {Parser} from 'htmlparser2';
import {posix} from 'node:path';

function parse(text,handlers){
  new Parser(handlers,{xmlMode:true,decodeEntities:true}).end(text);
}
const clean=text=>text.replace(/\s+/gu,' ').trim();

// Preserve the publication's spine order. Archive contents stay in memory,
// and external links, images and document scripts are never loaded.
function epub(bytes,append){
  let total=0;
  const files=unzipSync(bytes,{filter:entry=>{
    if(!/\.(xml|opf|x?html?|htm)$/i.test(entry.name))return false;
    total+=entry.originalSize;
    if(total>32*1024*1024)throw Error('Archive too large');
    return true;
  }});
  const read=name=>new TextDecoder().decode(files[name]);
  let path;
  parse(read('META-INF/container.xml'),{onopentag(tag,a){
    if(tag.endsWith('rootfile'))path??=a['full-path'];
  }});
  if(!path||!files[path])throw Error('Missing package');
  const paths=new Map(),order=[];
  parse(read(path),{onopentag(tag,a){
    if(tag.endsWith('item')&&a.href)paths.set(a.id,posix.join(posix.dirname(path),decodeURIComponent(a.href.split('#')[0])));
    if(tag.endsWith('itemref'))order.push(a.idref);
  }});
  const seen=new Set();
  for(const [i,id] of order.entries()){
    const file=paths.get(id);
    if(!file||seen.has(file)||!files[file])continue;
    seen.add(file);
    let ignore=0,heading=false,label='',text='';
    const skip=/^(head|script|style|svg|noscript)$/;
    parse(read(file),{
      onopentag(tag){
        if(skip.test(tag))ignore++;
        if(!label&&/^h[1-3]$/.test(tag))heading=true;
        if(/^(br|p|li|div|h[1-6])$/.test(tag))text+=' ';
      },
      ontext(s){if(!ignore){text+=s;if(heading)label+=s;}},
      onclosetag(tag){
        if(skip.test(tag))ignore--;
        if(/^h[1-3]$/.test(tag))heading=false;
        if(/^(p|li|div|h[1-6])$/.test(tag))text+=' ';
      }
    });
    append('Section '+(i+1)+(clean(label)?' · '+clean(label).slice(0,95):''),text);
  }
}
async function pdf(bytes,append){
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task=getDocument({data:Uint8Array.from(bytes),disableFontFace:true,isEvalSupported:false,useSystemFonts:false,verbosity:0});
  try{
    const doc=await task.promise;
    if(doc.numPages>2500)throw Error('Too many pages');
    for(let i=1;i<=doc.numPages;i++){
      const page=await doc.getPage(i);
      const {items}=await page.getTextContent();
      append('Page '+i,items.map(item=>item.str||'').join(' '));
      page.cleanup();
    }
  }finally{await task.destroy();}
}
export async function extract(bytes,format){
  const chunks=[];
  function append(chapter,text){
    text=clean(text);
    for(let start=0;start<text.length;){
      let end=Math.min(start+600,text.length);
      if(end<text.length){
        const at=text.lastIndexOf(' ',end);
        if(at>start+400)end=at;
      }
      chunks.push({chapter,text:text.slice(start,end)});
      if(chunks.length>12000)throw Error('Book too large');
      if(end===text.length)break;
      start=end-40;
    }
  }
  if(format==='pdf')await pdf(bytes,append);
  else if(format==='epub')epub(bytes,append);
  else if(['txt','md'].includes(format)){
    let label='Opening',body=[];
    for(const line of bytes.toString('utf8').split(/\r?\n/)){
      if(/^#{1,4}\s/.test(line)){
        append(label,body.join(' '));label=line.replace(/^#+\s+/,'').slice(0,120);body=[];
      }
      body.push(line);
    }
    append(label,body.join(' '));
  }
  if(!chunks.length)throw Error('No searchable text');
  return chunks;
}
