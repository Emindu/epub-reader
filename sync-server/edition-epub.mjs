// A dated edition (the daily paper, the day's top threads) -> EPUB 3. Every chapter is its
// own page in the table of contents, and the last one says that this is the end.
import { parseDocument } from 'htmlparser2';
import { escAttr, escText, guessLang, textOf, toXhtml, xmlSafe, zip } from './epub.mjs';

export const esc = text => escText(xmlSafe(String(text ?? '')));
/** Untrusted HTML -> XHTML with only plain reading tags, no pictures, links made absolute. */
export const cleanHtml = (html, base) => toXhtml(parseDocument(html).children, { base, images: new Map(), headings: [] });

const CSS = `body{margin:0 3%;line-height:1.45}h1{font-size:1.35em;line-height:1.2;margin:.4em 0;text-align:left}
h2{font-size:1.1em;margin:1.2em 0 .3em}p{margin:.6em 0}a{color:inherit}pre{white-space:pre-wrap;font-size:.8em}
blockquote{margin:.8em 0 .8em 1em}.masthead{text-align:center;font-size:1.9em;margin:.2em 0 0}
.date{text-align:center;border-top:2px solid;border-bottom:1px solid;padding:.25em 0;margin:.3em 0 1em}
.by{font-size:.85em;margin:.2em 0 1em}.section{font-size:.9em;font-weight:bold;border-top:1px solid;padding-top:.3em;margin:1.2em 0 .3em}
.list{margin:.45em 0}.list a{text-decoration:none}.lead{font-size:1.15em;font-weight:bold}
.comment{margin:1em 0;border-top:1px solid;padding-top:.5em}.reply{margin:.6em 0 0 1.2em;border-left:2px solid;padding-left:.7em}
.who{font-size:.85em;font-weight:bold;margin:0 0 .3em}.end{text-align:center;margin-top:30%}`;
const HEAD = '<?xml version="1.0" encoding="utf-8"?>\n';

/** @param {{ id: string, title: string, author: string, chapters: { title: string, body: string }[], modified: number }} edition */
export function editionEpub({ id, title, author, chapters, modified }) {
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
    `</manifest><spine toc="ncx">${chapters.map((_, n) => `<itemref idref="c${n}"/>`).join('')}</spine></package>`;
  const files = {
    'content.opf': opf, 'nav.xhtml': nav, 'toc.ncx': ncx, 'style.css': CSS,
    ...Object.fromEntries(chapters.map((c, n) => [file(n), page(c.title, c.body, guessLang(textOf(parseDocument(c.body))))])),
  };
  return zip([
    { name: 'mimetype', data: Buffer.from('application/epub+zip'), store: true },
    { name: 'META-INF/container.xml', data: Buffer.from(`${HEAD}<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`) },
    ...Object.entries(files).map(([name, data]) => ({ name: `OEBPS/${name}`, data: Buffer.from(data, 'utf8') })),
  ]);
}
