import {zipSync,strToU8} from 'fflate';
import MarkdownIt from 'markdown-it';

const clean=s=>String(s??'').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu,'');
const xml=s=>clean(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const md=new MarkdownIt({html:false,xhtmlOut:true});
// Do not fetch external images from a publisher or embed tracking pixels.
md.renderer.rules.image=(tokens,i)=>xml(tokens[i].content);
md.validateLink=url=>/^https?:\/\//i.test(url);
const xhtml='http://www.w3.org/1999/xhtml';
const xmlHeader='<?xml version="1.0" encoding="UTF-8"?>';
export async function articleEpub(book,stream){
  const parts=[];
  let bytes=0;
  for await(const chunk of stream){
    bytes+=chunk.length;
    if(bytes>2*1024*1024)throw Error('Article too large');
    parts.push(chunk);
  }
  const text=clean(Buffer.concat(parts).toString('utf8'));
  const title=xml(book.data.title||'Read article');
  const author=xml(book.data.author||'Read');
  const date=new Date(book.updatedAt).toISOString().replace(/\.\d+Z$/,'Z');
  const html=xmlHeader+'<html xmlns="'+xhtml+'"><head><title>'+title+'</title></head><body>'+
    clean(md.render(text))+'</body></html>';
  const nav=xmlHeader+'<html xmlns="'+xhtml+'" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>'+
    '<body><nav epub:type="toc"><ol><li><a href="article.xhtml">'+title+'</a></li></ol></nav></body></html>';
  const opf=xmlHeader+'<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">'+
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:read:'+book.id+'</dc:identifier>'+
    '<dc:title>'+title+'</dc:title><dc:creator>'+author+'</dc:creator><dc:language>und</dc:language>'+
    '<meta property="dcterms:modified">'+date+'</meta></metadata><manifest>'+
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'+
    '<item id="article" href="article.xhtml" media-type="application/xhtml+xml"/></manifest>'+
    '<spine><itemref idref="article"/></spine></package>';
  return Buffer.from(zipSync({
    mimetype:[strToU8('application/epub+zip'),{level:0}],
    'META-INF/container.xml':strToU8(xmlHeader+'<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf':strToU8(opf),'nav.xhtml':strToU8(nav),'article.xhtml':strToU8(html),
  },{level:4,mtime:new Date('2020-01-01T12:00:00Z')}));
}
