// Markdown (a saved web article or a Markdown document) -> EPUB 3, for e-readers.
//
// KOReader reads EPUB far better than Markdown, and a saved article's images are
// links to the web, which an e-reader offline can't follow. So the OPDS feed hands
// out Markdown books as EPUB made on the fly: the Markdown is rendered with marked,
// cleaned down to a whitelist of tags and attributes, written out as XHTML, and every
// image is fetched and packed into the file.
//
// Images are fetched by this service, so the fetch is guarded like any server-side
// request to a URL taken from user content: http(s) on the default ports only, every
// resolved address must be public (no loopback, private, link-local/metadata ranges),
// redirects are followed by hand and re-checked, and there are limits on time, size
// and count. A failed image is replaced by its alt text; the book is still made.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';
import { marked } from 'marked';
import { parseDocument } from 'htmlparser2';

const IMAGE_LIMITS = { count: 60, bytes: 5 * 1024 * 1024, total: 40 * 1024 * 1024, timeoutMs: 10_000, redirects: 4, parallel: 6 };

/* ------------------------------------------------------------ safe image fetch */

export function isPrivateAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (family === 6) {
    const l = address.toLowerCase();
    if (l === '::' || l === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^f[cd]/.test(l) || /^fe[89ab]/.test(l) || /^ff/.test(l) || l.startsWith('64:ff9b:') || l.startsWith('2001:db8');
  }
  return true;
}

/** dns.lookup that refuses names resolving to non-public addresses (checked at connect time, so no rebinding). */
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some(a => isPrivateAddress(a.address))) {
      return callback(Object.assign(new Error('address not public'), { code: 'EBLOCKED' }));
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}

/** True for a URL this service may fetch: http(s), default port, and not a private IP literal. */
export function fetchableUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.port && u.port !== (u.protocol === 'https:' ? '443' : '80')) return null;
  if (u.username || u.password) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isPrivateAddress(host)) return null;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) return null;
  return u;
}

/** GET a file from the public web. Resolves to { bytes, contentType, url } or null; never throws. */
export async function fetchPublic(raw, { maxBytes, timeoutMs, accept = '*/*', retryPlain = false }) {
  let named = true;
  let url = fetchableUrl(raw);
  const deadline = Date.now() + timeoutMs;
  for (let hop = 0; url && hop <= IMAGE_LIMITS.redirects; hop++) {
    const res = await new Promise(resolve => {
      const lib = url.protocol === 'https:' ? https : http;
      const req = lib.get(url, {
        lookup: publicLookup,
        timeout: Math.max(1, deadline - Date.now()),
        headers: { ...(named && { 'User-Agent': 'Mozilla/5.0 (compatible; ReadSync/1.0; e-reader export)' }), Accept: accept },
      }, resp => resolve(resp));
      req.on('timeout', () => { req.destroy(); resolve(null); });
      req.on('error', () => resolve(null));
    });
    if (!res) return null;
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      try { url = fetchableUrl(new URL(res.headers.location, url).href); } catch { return null; }
      continue;
    }
    // Some sites crash (HTTP 5xx) on a program name they do not know; a refusal (4xx) is final.
    if (res.statusCode >= 500 && retryPlain && named) { res.resume(); named = false; continue; }
    if (res.statusCode !== 200) { res.resume(); return null; }
    if (Number(res.headers['content-length']) > maxBytes) { res.destroy(); return null; }
    const chunks = [];
    let size = 0;
    const ok = await new Promise(resolve => {
      const timer = setTimeout(() => { res.destroy(); resolve(false); }, Math.max(1, deadline - Date.now()));
      res.on('data', c => { size += c.length; if (size > maxBytes) { res.destroy(); clearTimeout(timer); resolve(false); } else chunks.push(c); });
      res.on('end', () => { clearTimeout(timer); resolve(true); });
      res.on('error', () => { clearTimeout(timer); resolve(false); });
    });
    if (!ok) return null;
    return { bytes: Buffer.concat(chunks), contentType: String(res.headers['content-type'] || ''), url: url.href };
  }
  return null;
}

/** GET an image from the public web. Resolves to { bytes, type } or null; never throws. */
export async function fetchPublicImage(raw, { maxBytes = IMAGE_LIMITS.bytes, timeoutMs = IMAGE_LIMITS.timeoutMs } = {}) {
  const got = await fetchPublic(raw, { maxBytes, timeoutMs, accept: 'image/*' });
  const type = got && imageType(got.bytes);
  return type ? { bytes: got.bytes, type } : null;
}

/** The image's real type from its first bytes (headers lie); only types e-readers show. */
export function imageType(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', mime: 'image/png' };
  if (b.length > 6 && /^GIF8[79]a/.test(b.subarray(0, 6).toString('latin1'))) return { ext: 'gif', mime: 'image/gif' };
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

export function dataUrlImage(src) {
  const m = /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(src);
  if (!m) return null;
  const bytes = Buffer.from(m[1], 'base64');
  const type = imageType(bytes);
  return type && bytes.length <= IMAGE_LIMITS.bytes ? { bytes, type } : null;
}

/* ------------------------------------------------------------ HTML -> clean XHTML */

const VOID = new Set(['br', 'hr', 'img', 'col']);
const KEEP = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'img', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
  'em', 'strong', 'b', 'i', 'u', 's', 'del', 'ins', 'sub', 'sup', 'br', 'hr', 'table', 'thead', 'tbody', 'tfoot', 'tr',
  'th', 'td', 'caption', 'colgroup', 'col', 'figure', 'figcaption', 'div', 'span', 'dl', 'dt', 'dd', 'mark', 'small',
  'abbr', 'cite', 'q', 'kbd', 'samp', 'var', 'section', 'article', 'aside', 'header', 'footer']);
/** Removed with everything inside them. Any other unknown tag is unwrapped (its text kept). */
const DROP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'form', 'input', 'button', 'select',
  'textarea', 'svg', 'math', 'video', 'audio', 'source', 'track', 'canvas', 'template', 'link', 'meta', 'head', 'title', 'base']);
const ATTRS = { a: ['href', 'title'], img: ['src', 'alt', 'title'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan', 'scope'],
  col: ['span'], colgroup: ['span'], ol: ['start'], abbr: ['title'], q: ['cite'] };
const COMMON = ['lang', 'dir'];

export const escText = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escAttr = t => escText(t).replace(/"/g, '&quot;');
/** Characters XML 1.0 forbids (control codes, lone surrogates) would make the file unreadable. */
export const xmlSafe = t => t.replace(/[^\u0009\u000a\u000d -퟿-�\u{10000}-\u{10ffff}]/gu, '');

function safeHref(href, base) {
  if (href.startsWith('#')) return null;      // in-page anchors: ids are not kept
  try {
    const u = new URL(href, base || undefined);
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:' ? u.href : null;
  } catch { return null; }
}

/**
 * Renders a cleaned DOM to XHTML. `onImage(src)` returns the packed image's path
 * (or null to fall back to its alt text); `headings` collects h1-h3 for the table of contents.
 */
export function toXhtml(nodes, ctx) {
  let out = '';
  for (const node of nodes) {
    if (node.xhtml !== undefined) { out += node.xhtml; continue; }          // made by this service, already clean
    if (node.type === 'text') { out += escText(xmlSafe(node.data)); continue; }
    if (node.type !== 'tag' && node.type !== 'script' && node.type !== 'style') continue;   // comments, directives, CDATA
    const name = node.name.toLowerCase();
    if (DROP.has(name)) continue;
    if (!KEEP.has(name)) { out += toXhtml(node.children || [], ctx); continue; }
    const attrs = [];
    for (const key of [...(ATTRS[name] || []), ...COMMON]) {
      let v = node.attribs?.[key];
      if (v === undefined) continue;
      if (key === 'href') { v = safeHref(v, ctx.base); if (!v) continue; }
      if (key === 'src') continue;            // set below
      if ((key === 'colspan' || key === 'rowspan' || key === 'span' || key === 'start') && !/^\d{1,4}$/.test(v)) continue;
      attrs.push(` ${key}="${escAttr(xmlSafe(v))}"`);
    }
    // Set by this service (lesson-epub.mjs), never by the parser.
    for (const [key, v] of Object.entries(node.own || {})) attrs.push(` ${key}="${escAttr(xmlSafe(v))}"`);
    if (name === 'img') {
      const path = ctx.images.get(node);
      if (!path) {
        const alt = (node.attribs?.alt || '').trim();
        if (alt) out += `<span class="img-alt">[${escText(xmlSafe(alt))}]</span>`;
        continue;
      }
      if (node.attribs?.alt === undefined) attrs.push(' alt=""');
      out += `<img src="${escAttr(path)}"${attrs.join('')}/>`;
      continue;
    }
    if (/^h[1-3]$/.test(name)) {
      const id = `h${ctx.headings.length + 1}`;
      attrs.push(` id="${id}"`);
      ctx.headings.push({ id, level: Number(name[1]), text: textOf(node).trim() });
    }
    if (VOID.has(name)) { out += `<${name}${attrs.join('')}/>`; continue; }
    out += `<${name}${attrs.join('')}>${toXhtml(node.children || [], ctx)}</${name}>`;
  }
  return out;
}

export const textOf = node => node.type === 'text' ? node.data : (node.children || []).map(textOf).join('');

function* imgNodes(nodes) {
  for (const n of nodes) {
    if (n.type !== 'tag') continue;
    const name = n.name.toLowerCase();
    if (DROP.has(name)) continue;
    if (name === 'img') yield n;
    else yield* imgNodes(n.children || []);
  }
}

/* ------------------------------------------------------------ zip */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
export function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** A zip with `mimetype` first and stored, as EPUB requires; text is deflated, images stored. */
export function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data, store } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const body = store ? data : zlib.deflateRawSync(data, { level: 9 });
    const method = store ? 0 : 8;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8); local.writeUInt32LE(0x00210000, 10);   // fixed time/date: 1980-01-01
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(method, 10); cen.writeUInt32LE(0x00210000, 12); cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cenSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cenSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

/* ------------------------------------------------------------ EPUB */

const CSS = `body{margin:0 4%;line-height:1.5}img{max-width:100%;height:auto}figure{margin:1em 0}
figcaption{font-size:.85em;opacity:.8}blockquote{margin:1em 1.5em;font-style:italic}
pre{white-space:pre-wrap;font-size:.85em}table{border-collapse:collapse}td,th{border:1px solid #888;padding:.2em .4em}
.img-alt{font-style:italic;opacity:.7}`;

export const guessLang = text => (text.match(/[඀-෿]/g) || []).length > text.length / 20 ? 'si' : 'en';

/**
 * @param {{ id: string, markdown: string, title?: string, author?: string, sourceUrl?: string|null,
 *           cover?: string|null, modified?: number, fetchImage?: typeof fetchPublicImage }} book
 * @returns {Promise<Buffer>} the .epub file
 */
export async function markdownToEpub({ markdown, ...book }) {
  const html = await marked.parse(markdown, { gfm: true, async: true });
  return nodesToEpub({ ...book, nodes: parseDocument(html, { decodeEntities: true }).children });
}

/** The same from parsed HTML. `drawn` holds pictures already made: { node, path, bytes, type }; `css` is added to the style sheet. */
export async function nodesToEpub({ id, nodes, title, author, sourceUrl, cover, modified, fetchImage = fetchPublicImage, drawn = [], css = '' }) {
  const base = sourceUrl && /^https?:\/\//.test(sourceUrl) ? sourceUrl : null;

  // Every image is fetched once (repeats share a file), a few at a time, within the limits.
  const images = new Map(drawn.map(d => [d.node, d.path]));   // img node -> packed path
  const files = [];                  // { path, bytes, type }
  const bySrc = new Map();           // resolved src -> Promise<path|null>
  let total = 0;
  const load = src => {
    if (!bySrc.has(src)) {
      bySrc.set(src, (async () => {
        if (files.length >= IMAGE_LIMITS.count || total >= IMAGE_LIMITS.total) return null;
        const got = src.startsWith('data:') ? dataUrlImage(src) : await fetchImage(src);
        if (!got || total + got.bytes.length > IMAGE_LIMITS.total || files.length >= IMAGE_LIMITS.count) return null;
        total += got.bytes.length;
        const path = `images/img-${files.length + 1}.${got.type.ext}`;
        files.push({ path, bytes: got.bytes, type: got.type });
        return path;
      })());
    }
    return bySrc.get(src);
  };
  const queue = [];
  for (const node of imgNodes(nodes)) {
    if (images.has(node)) continue;
    const raw = (node.attribs?.src || '').trim();
    if (!raw) continue;
    let src = raw;
    if (!raw.startsWith('data:')) { try { src = new URL(raw, base || undefined).href; } catch { continue; } }
    queue.push({ node, src });
  }
  await Promise.all(Array.from({ length: IMAGE_LIMITS.parallel }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const path = await load(job.src);
      if (path) images.set(job.node, path);
    }
  }));

  const headings = [];
  const body = toXhtml(nodes, { base, images, headings });
  const bookTitle = (title || headings[0]?.text || 'Untitled').trim();
  const lang = guessLang(textOf({ children: nodes }));
  files.push(...drawn);
  const coverImg = cover ? dataUrlImage(cover) : null;

  const xhtml = (t, inner, extra = '') => `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n` +
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">` +
    `<head><meta charset="utf-8"/><title>${escText(xmlSafe(t))}</title>${extra}</head><body>${inner}</body></html>`;

  const tocItems = headings.filter(h => h.text).length
    ? headings.filter(h => h.text).map(h => ({ href: `text.xhtml#${h.id}`, text: h.text }))
    : [{ href: 'text.xhtml', text: bookTitle }];
  const nav = xhtml(bookTitle, `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>` +
    tocItems.map(i => `<li><a href="${escAttr(i.href)}">${escText(xmlSafe(i.text))}</a></li>`).join('') + `</ol></nav>`);
  const ncx = `<?xml version="1.0" encoding="utf-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">` +
    `<head><meta name="dtb:uid" content="urn:read:${escAttr(id)}"/></head><docTitle><text>${escText(xmlSafe(bookTitle))}</text></docTitle><navMap>` +
    tocItems.map((i, n) => `<navPoint id="p${n + 1}" playOrder="${n + 1}"><navLabel><text>${escText(xmlSafe(i.text))}</text></navLabel><content src="${escAttr(i.href)}"/></navPoint>`).join('') +
    `</navMap></ncx>`;

  const stamp = new Date(modified || Date.now()).toISOString().replace(/\.\d+Z$/, 'Z');
  const manifest = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    `<item id="css" href="style.css" media-type="text/css"/>`,
    `<item id="text" href="text.xhtml" media-type="application/xhtml+xml"/>`,
    ...files.map((f, n) => `<item id="img${n + 1}" href="${f.path}" media-type="${f.type.mime}"/>`),
    ...(coverImg ? [`<item id="cover" href="cover.${coverImg.type.ext}" media-type="${coverImg.type.mime}" properties="cover-image"/>`] : []),
  ];
  const opf = `<?xml version="1.0" encoding="utf-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${lang}">` +
    `<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">` +
    `<dc:identifier id="uid">urn:read:${escText(id)}</dc:identifier><dc:title>${escText(xmlSafe(bookTitle))}</dc:title>` +
    (author ? `<dc:creator>${escText(xmlSafe(author))}</dc:creator>` : '') + `<dc:language>${lang}</dc:language>` +
    (base ? `<dc:source>${escText(xmlSafe(base))}</dc:source>` : '') +
    `<meta property="dcterms:modified">${stamp}</meta>` + (coverImg ? `<meta name="cover" content="cover"/>` : '') +
    `</metadata><manifest>${manifest.join('')}</manifest><spine toc="ncx"><itemref idref="text"/></spine></package>`;

  const utf8 = s => Buffer.from(s, 'utf8');
  return zip([
    { name: 'mimetype', data: utf8('application/epub+zip'), store: true },
    { name: 'META-INF/container.xml', data: utf8(`<?xml version="1.0" encoding="utf-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`) },
    { name: 'OEBPS/content.opf', data: utf8(opf) },
    { name: 'OEBPS/nav.xhtml', data: utf8(nav) },
    { name: 'OEBPS/toc.ncx', data: utf8(ncx) },
    { name: 'OEBPS/style.css', data: utf8(CSS + css) },
    { name: 'OEBPS/text.xhtml', data: utf8(xhtml(bookTitle, body, `<link rel="stylesheet" type="text/css" href="style.css"/>`)) },
    ...files.map(f => ({ name: `OEBPS/${f.path}`, data: f.bytes, store: true })),
    ...(coverImg ? [{ name: `OEBPS/cover.${coverImg.type.ext}`, data: coverImg.bytes, store: true }] : []),
  ]);
}
