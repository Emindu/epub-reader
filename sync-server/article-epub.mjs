import {zipSync,strToU8} from 'fflate';
import MarkdownIt from 'markdown-it';
import {fetchPublicImage,dataUrlImage} from './epub.mjs';

const clean=s=>String(s??'').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu,'');
const xml=s=>clean(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const md=new MarkdownIt({html:false,xhtmlOut:true});
// A picture is drawn only if it was packed into the file; otherwise its alt text
// stands in, so the reader never contacts the publisher. Both keep the same page
// structure, so saved positions and highlights fit either version of an article.
md.renderer.rules.image=(tokens,i,options,env)=>{
  const file=env.images?.get(tokens[i].attrGet('src'));
  return file?'<img src="'+file.path+'" alt="'+xml(tokens[i].content)+'"/>':xml(tokens[i].content);
};
md.validateLink=url=>/^https?:\/\//i.test(url)||/^data:image\/(?:jpeg|png|gif|webp);base64,/i.test(url);

// The Kindle waits for the whole file, so pictures share one deadline and one size budget.
const IMAGE_LIMITS={count:60,bytes:5*1024*1024,total:16*1024*1024,parallel:6,ms:25000};
async function packImages(tokens,fetchImage,ms){
  const sources=new Set();
  const walk=list=>{for(const t of list){if(t.type==='image')sources.add(t.attrGet('src'));if(t.children)walk(t.children);}};
  walk(tokens);
  const packed=new Map(),queue=[...sources].slice(0,IMAGE_LIMITS.count),deadline=Date.now()+ms;
  let total=0,timer,done=false;
  const work=async()=>{
    for(let src=queue.shift();src&&!done;src=queue.shift()){
      const left=deadline-Date.now();
      if(left<=0)return;
      const got=src.startsWith('data:')?dataUrlImage(src)
        :await fetchImage(src,{maxBytes:IMAGE_LIMITS.bytes,timeoutMs:Math.min(10000,left)}).catch(()=>null);
      if(done||!got||total+got.bytes.length>IMAGE_LIMITS.total)continue;
      total+=got.bytes.length;
      packed.set(src,{path:'images/img-'+(packed.size+1)+'.'+got.type.ext,mime:got.type.mime,bytes:got.bytes});
    }
  };
  await Promise.race([Promise.all(Array.from({length:IMAGE_LIMITS.parallel},work)),
    new Promise(resolve=>{timer=setTimeout(resolve,ms);})]);
  done=true;
  clearTimeout(timer);
  return packed;
}
const xhtml='http://www.w3.org/1999/xhtml';
const xmlHeader='<?xml version="1.0" encoding="UTF-8"?>';
export async function articleEpub(book,stream,{images=false,fetchImage=fetchPublicImage,imageMs=IMAGE_LIMITS.ms}={}){
  const parts=[];
  let bytes=0;
  for await(const chunk of stream){
    bytes+=chunk.length;
    if(bytes>2*1024*1024)throw Error('Article too large');
    parts.push(chunk);
  }
  const text=clean(Buffer.concat(parts).toString('utf8'));
  const env={},tokens=md.parse(text,env);
  if(images)env.images=await packImages(tokens,fetchImage,imageMs);
  const pictures=[...(env.images?.values()||[])];
  const title=xml(book.data.title||'Read article');
  const author=xml(book.data.author||'Read');
  const date=new Date(book.updatedAt).toISOString().replace(/\.\d+Z$/,'Z');
  const html=xmlHeader+'<html xmlns="'+xhtml+'"><head><title>'+title+'</title></head><body>'+
    clean(md.renderer.render(tokens,md.options,env))+'</body></html>';
  const nav=xmlHeader+'<html xmlns="'+xhtml+'" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>'+
    '<body><nav epub:type="toc"><ol><li><a href="article.xhtml">'+title+'</a></li></ol></nav></body></html>';
  const opf=xmlHeader+'<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">'+
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:read:'+book.id+'</dc:identifier>'+
    '<dc:title>'+title+'</dc:title><dc:creator>'+author+'</dc:creator><dc:language>und</dc:language>'+
    '<meta property="dcterms:modified">'+date+'</meta></metadata><manifest>'+
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'+
    '<item id="article" href="article.xhtml" media-type="application/xhtml+xml"/>'+
    pictures.map((p,i)=>'<item id="img'+(i+1)+'" href="'+p.path+'" media-type="'+p.mime+'"/>').join('')+'</manifest>'+
    '<spine><itemref idref="article"/></spine></package>';
  return Buffer.from(zipSync({
    mimetype:[strToU8('application/epub+zip'),{level:0}],
    'META-INF/container.xml':strToU8(xmlHeader+'<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf':strToU8(opf),'nav.xhtml':strToU8(nav),'article.xhtml':strToU8(html),
    ...Object.fromEntries(pictures.map(p=>[p.path,[p.bytes,{level:0}]])),
  },{level:4,mtime:new Date('2020-01-01T12:00:00Z')}));
}
