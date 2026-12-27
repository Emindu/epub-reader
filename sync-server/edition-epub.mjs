// A dated edition (the daily paper, the day's top threads) -> EPUB 3. Every chapter is its
// own page in the table of contents, and the last one says that this is the end.
import { parseDocument } from 'htmlparser2';
import { escAttr, escText, guessLang, textOf, toXhtml, xmlSafe, zip } from './epub.mjs';

export const esc = text => escText(xmlSafe(String(text ?? '')));
/** Untrusted HTML -> XHTML with only plain reading tags, no pictures, links made absolute. */
export const cleanHtml = (html, base) => toXhtml(parseDocument(html).children, { base, images: new Map(), headings: [] });

const PICTURES = { count: 12, bytes: 1.5 * 1024 * 1024, total: 6 * 1024 * 1024, timeoutMs: 10_000, least: 400 };
/** As cleanHtml, but with the pictures: { html, files, online } where each file is { path, bytes, type }
 *  and `online` is the same text with the pictures still at their web addresses. `used` counts the
 *  bytes of one edition, because this service has little memory. */
export async function cleanHtmlWithPictures(html, base, prefix, getImage, used = { bytes: 0 }) {
  const wanted = [];
  const images = { get(node) {
    try {
      const src = new URL((node.attribs?.src || '').trim(), base).href;
      if (!/^https?:/.test(src)) return null;
      return `@${wanted.includes(src) ? wanted.indexOf(src) : wanted.push(src) - 1}@`;
    } catch { return null; }
  } };
  const marked = toXhtml(parseDocument(html).children, { base, images, headings: [] });
  const files = [], paths = [];
  let next = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < Math.min(wanted.length, PICTURES.count)) {
      const n = next++, got = await getImage(wanted[n], { maxBytes: PICTURES.bytes, timeoutMs: PICTURES.timeoutMs });
      if (!got || got.bytes.length < PICTURES.least) continue;        // unreachable, or a tracking dot
      if (used.bytes + got.bytes.length > PICTURES.total) continue;
      used.bytes += got.bytes.length;
      paths[n] = `images/${prefix}-${n + 1}.${got.type.ext}`;
      files.push({ path: paths[n], ...got });
    }
  }));
  const online = marked.replace(/<img src="@(\d+)@"/g, (_, n) => `<img src="${escAttr(wanted[n])}"`);
  return { files, online, html: marked.replace(/<img src="@(\d+)@"([^>]*)\/>/g, (_, n, rest) => {
    if (paths[n]) return `<img src="${paths[n]}"${rest}/>`;
    const alt = / alt="([^"]+)"/.exec(rest)?.[1];
    return alt ? `<span class="who">[Picture: ${alt}]</span>` : '';
  }) };
}

const CSS = `body{margin:0 3%;line-height:1.45}h1{font-size:1.35em;line-height:1.2;margin:.4em 0;text-align:left}
h2{font-size:1.1em;margin:1.2em 0 .3em}p{margin:.6em 0}a{color:inherit}pre{white-space:pre-wrap;font-size:.8em}
blockquote{margin:.8em 0 .8em 1em}.masthead{text-align:center;font-size:1.9em;margin:.2em 0 0}
.date{text-align:center;border-top:2px solid;border-bottom:1px solid;padding:.25em 0;margin:.3em 0 1em}
.by{font-size:.85em;margin:.2em 0 1em}.section{font-size:.9em;font-weight:bold;border-top:1px solid;padding-top:.3em;margin:1.2em 0 .3em}
.list{margin:.45em 0}.list a{text-decoration:none}.lead{font-size:1.15em;font-weight:bold}
.comment{margin:1em 0;border-top:1px solid;padding-top:.5em}.reply{margin:.6em 0 0 1.2em;border-left:2px solid;padding-left:.7em}
img{max-width:100%;height:auto}figure{margin:1em 0}figcaption{font-size:.85em}
table{border-collapse:collapse;font-size:.85em}td,th{border:1px solid;padding:.2em .4em}
.who{font-size:.85em;font-weight:bold;margin:0 0 .3em}.end{text-align:center;margin-top:30%}`;
const HEAD = '<?xml version="1.0" encoding="utf-8"?>\n';

/** @param {{ id: string, title: string, author: string, chapters: { title: string, body: string }[], modified: number, pictures?: { path: string, bytes: Buffer, type: { mime: string } }[] }} edition */
export function editionEpub({ id, title, author, chapters, modified, pictures = [] }) {
  const page = (name, body, lang = 'en') => `${HEAD}<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">` +
    `<head><meta charset="utf-8"/><title>${esc(name)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body>${body}</body></html>`;
  const file = n => `part-${n}.xhtml`;
  const nav = page(title, `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>${chapters.map((c, n) => `<li><a href="${file(n)}">${esc(c.title)}</a></li>`).join('')}</ol></nav>`);
  const ncx = `${HEAD}<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${escAttr(id)}"/></head>` +
    `<docTitle><text>${esc(title)}</text></docTitle><navMap>${chapters.map((c, n) => `<navPoint id="p${n}" playOrder="${n + 1}"><navLabel><text>${esc(c.title)}</text></navLabel><content src="${file(n)}"/></navPoint>`).join('')}</navMap></ncx>`;
  const opf = `${HEAD}<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">` +
    `<dc:identifier id="uid">${esc(id)}</dc:identifier><dc:title>${esc(title)}</dc:title><dc:creator>${esc(author)}</dc:creator><dc:language>en</dc:language>` +
    `<meta property="dcterms:modified">${new Date(modified).toISOString().replace(/\.\d+Z$/, 'Z')}</meta></metadata><manifest>` +
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>` +
    `<item id="css" href="style.css" media-type="text/css"/>${chapters.map((_, n) => `<item id="c${n}" href="${file(n)}" media-type="application/xhtml+xml"/>`).join('')}` +
    pictures.map((p, n) => `<item id="img${n}" href="${p.path}" media-type="${p.type.mime}"/>`).join('') +
    `</manifest><spine toc="ncx">${chapters.map((_, n) => `<itemref idref="c${n}"/>`).join('')}</spine></package>`;
  const files = {
    'content.opf': opf, 'nav.xhtml': nav, 'toc.ncx': ncx, 'style.css': CSS,
    ...Object.fromEntries(chapters.map((c, n) => [file(n), page(c.title, c.body, guessLang(textOf(parseDocument(c.body))))])),
  };
  return zip([
    { name: 'mimetype', data: Buffer.from('application/epub+zip'), store: true },
    { name: 'META-INF/container.xml', data: Buffer.from(`${HEAD}<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`) },
    ...Object.entries(files).map(([name, data]) => ({ name: `OEBPS/${name}`, data: Buffer.from(data, 'utf8') })),
    ...pictures.map(p => ({ name: `OEBPS/${p.path}`, data: p.bytes, store: true })),
  ]);
}
