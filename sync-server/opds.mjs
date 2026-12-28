// An OPDS catalogue of the user's synced library, so KOReader (or any OPDS reader)
// can browse it and download books over Wi-Fi.
//
//   GET /opds/                      the catalogue (Atom, OPDS 1.2)
//   GET /opds/get/<id>/<name>       one book, streamed with a real file name
//   GET /opds/cover/<id>            the small cover image, if the library entry has one
//
// An e-reader can't sign in to Firebase, so it uses HTTP Basic auth: the user name is
// ignored and the password is a feed token the user asks the app for (POST /v1/feed).
//   - The token is 12 characters typed on an e-reader keyboard (see newFeedToken). Only its
//     SHA-256 is stored, with an expiry.
//   - Creating a new token replaces the old one; the app can also revoke it.
//   - It travels in the Authorization header, never in a URL, so it stays out of request logs.
//   - Repeated bad attempts from one address (and a high overall rate) get 429.
//   - Files are streamed through this service rather than redirected to Cloud Storage, so the
//     e-reader's credentials are never forwarded to another host.
//   - Markdown books (saved web articles, .md documents) are served as EPUB with their images
//     inside, made on download (epub.mjs): e-readers handle EPUB far better, and offline.
// OPDS_ALLOW_URL_TOKEN=1 additionally accepts /opds/<token>/... for readers that can't do Basic
// auth. It's off by default because that puts the secret in URLs and logs.
import { createHash, randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { objectName } from './files.mjs';
import { documentToEpub, MADE_INTO_EPUB } from './lesson-epub.mjs';
import {articleEpub} from './article-epub.mjs';

const BOOK_LIMIT = 5000;
const TYPES = {
  epub: ['epub', 'application/epub+zip'],
  pdf: ['pdf', 'application/pdf'],
  txt: ['txt', 'text/plain'],
  md: ['md', 'text/markdown'],
};
const LEGACY_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;   // the first format: 32 random bytes, base64url
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';  // no look-alikes: i l o 0 1
const SHORT_TOKEN_RE = /^[abcdefghjkmnpqrstuvwxyz23456789]{12}$/;
const ID_RE = /^[a-f0-9]{64}$/;
export const FEED_USER = 'read';

/** A password as typed -> its canonical form, or null if it can't be one.
    Case, spaces and dashes don't matter, so "K7MQ X3PH-v9tc" works. */
export function canonicalToken(typed) {
  if (typeof typed !== 'string') return null;
  if (LEGACY_TOKEN_RE.test(typed)) return typed;
  const s = typed.toLowerCase().replace(/[\s-]/g, '');
  return SHORT_TOKEN_RE.test(s) ? s : null;
}

export const hashToken = token => createHash('sha256').update(canonicalToken(token) ?? token).digest('hex');

/** A new e-reader password, short enough to type on an e-reader: 12 characters from 31
    (about 2^59 choices), shown as k7mq-x3ph-v9tc. With the failure limits below (10 per
    address per 10 minutes, at most 300 a minute overall) the odds of guessing one during
    its 90 days are around one in ten billion. */
export function newFeedToken() {
  let out = '';
  while (out.length < 12) {
    for (const b of randomBytes(16)) {
      if (b < 248 && out.length < 12) out += ALPHABET[b % 31];   // 248 = 8 * 31: no bias
    }
  }
  return out.match(/.{4}/g).join('-');
}

const esc = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A name safe on any file system, keeping letters from any language. */
export function fileStem(title) {
  const s = String(title || '').normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80).trim();
  return s || 'book';
}

const typeOf = format => TYPES[format] || TYPES.epub;
/** What the e-reader gets: Markdown is converted to EPUB on download. */
const servedTypeOf = format => (MADE_INTO_EPUB.has(format) ? TYPES.epub : typeOf(format));
const MAX_MARKDOWN = 8 * 1024 * 1024;

async function readAll(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of stream) {
    size += c.length;
    if (size > limit) { stream.destroy(); throw new Error('too large to convert'); }
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

/** Content-Disposition with a plain fallback name and the full UTF-8 one (RFC 6266). */
export const disposition = name =>
  `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''` +
  encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/** Counts failures per key inside a sliding window; blocked() says how long a key must wait. */
export class FailureLimiter {
  constructor({ maxFailures = 10, windowMs = 10 * 60_000, now = Date.now } = {}) {
    this.max = maxFailures; this.windowMs = windowMs; this.now = now; this.hits = new Map();
  }
  blocked(key) {
    const h = this.hits.get(key);
    if (!h) return 0;
    const wait = h.first + this.windowMs - this.now();
    if (wait <= 0) { this.hits.delete(key); return 0; }
    return h.n >= this.max ? wait : 0;
  }
  fail(key) {
    const t = this.now();
    if (this.hits.size > 5000) {
      for (const [k, h] of this.hits) if (t - h.first > this.windowMs) this.hits.delete(k);
      if (this.hits.size > 5000) this.hits.clear();
    }
    let h = this.hits.get(key);
    if (!h || t - h.first > this.windowMs) { h = { first: t, n: 0 }; this.hits.set(key, h); }
    h.n++;
  }
}

/** Cloud Run appends the caller's address to X-Forwarded-For; earlier entries can be forged, so take the last. */
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  return xff.length ? xff[xff.length - 1] : req.socket.remoteAddress || '?';
}

/** The password of an HTTP Basic Authorization header (the user name is ignored), or null. */
function basicPassword(req) {
  const m = /^Basic\s+(.+)$/i.exec(req.headers.authorization || '');
  if (!m) return null;
  const s = Buffer.from(m[1], 'base64').toString('utf8');
  const i = s.indexOf(':');
  return i < 0 ? s : s.slice(i + 1);
}

/** Origin the e-reader used to reach us (Cloud Run terminates TLS and says so in x-forwarded-proto). */
function originOf(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
  return `${proto}://${req.headers.host}`;
}

const shelves={kindle:'Send to Kindle',recent:'Recently added articles',unread:'Unread articles',continue:'Continue reading',library:'Library for KOReader sync'};
const article=d=>!!d.sourceUrl && ['md','txt'].includes(d.format);
const deviceName=(book,ext)=>fileStem(book.data.title).slice(0,42).replace(/[\uD800-\uDBFF]$/,'')+'-read-'+book.id+'.'+ext;
function entryXml(book, base, device) {
  const d = book.data || {};
  const [ext, mime] = servedTypeOf(d.format);
  const name = `${fileStem(d.title)}.${ext}`;
  const updated = new Date(book.updatedAt || Date.now()).toISOString();
  const links = [
    `<link rel="http://opds-spec.org/acquisition" href="${esc(`${base}/get/${book.id}/${encodeURIComponent(name)}`)}" type="${mime}"/>`,
  ];
  if(article(d)||device){
    const convert=article(d);
    const filename=deviceName(book,convert?'epub':ext);
    const link=base+'/device/'+book.id+'/'+encodeURIComponent(filename);
    const acquisition='<link rel="http://opds-spec.org/acquisition" href="'+esc(link)+'" type="'+(convert?TYPES.epub[1]:mime)+'"/>';
    if(convert)links.unshift(acquisition);else links[0]=acquisition;
  }
  if (typeof d.cover === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(d.cover)) {
    const cover = esc(`${base}/cover/${book.id}`);
    links.push(`<link rel="http://opds-spec.org/image" href="${cover}" type="image/jpeg"/>`,
      `<link rel="http://opds-spec.org/image/thumbnail" href="${cover}" type="image/jpeg"/>`);
  }
  if (d.sourceUrl && /^https?:\/\//.test(d.sourceUrl)) links.push(`<link rel="alternate" href="${esc(d.sourceUrl)}" type="text/html"/>`);
  const note = d.sourceUrl ? `Saved article — ${d.sourceUrl}` : ext.toUpperCase();
  return `<entry><title>${esc(d.title || 'Untitled')}</title><id>urn:read:book:${book.id}</id><updated>${updated}</updated>` +
    (d.author ? `<author><name>${esc(d.author)}</name></author>` : '') +
    `<dc:format>${mime}</dc:format><summary>${esc(note)}</summary>${links.join('')}</entry>`;
}

export function catalogXml(books, base, shelf='') {
  const updated = new Date(books.reduce((m, b) => Math.max(m, b.updatedAt || 0), 0) || Date.now()).toISOString();
  return `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/" xmlns:opds="http://opds-spec.org/2010/catalog">` +
    `<id>urn:read:library${shelf?':'+shelf:''}</id><title>${shelves[shelf]||'My Read library'}</title><updated>${updated}</updated>` +
    `<author><name>Read</name></author>` +
    `<link rel="self" href="${esc(base + '/' + shelf)}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>` +
    `<link rel="start" href="${esc(base + '/')}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>` +
    (shelf?'':Object.entries(shelves).map(([key,title])=>
      '<entry><id>urn:read:shelf:'+key+'</id><title>'+title+'</title><updated>'+updated+'</updated>'+
      '<link rel="subsection" type="application/atom+xml;profile=opds-catalog;kind=acquisition" href="'+esc(base+'/'+key)+'"/></entry>').join(''))+
    books.map(b => entryXml(b, base,!!shelf)).join('') + `</feed>`;
}

/**
 * @param {{ maxFailures?: number, windowMs?: number, globalFailures?: number, allowUrlToken?: boolean, now?: () => number }} [opts]
 * @returns a handler(req, res, url, { store, files, allowed }) that returns false for paths that aren't /opds
 */
export function createOpds({ maxFailures = 10, windowMs = 10 * 60_000, globalFailures = 300, allowUrlToken = false, now = Date.now } = {}) {
  const perIp = new FailureLimiter({ maxFailures, windowMs, now });
  const overall = new FailureLimiter({ maxFailures: globalFailures, windowMs: 60_000, now });

  return async function handleOpds(req, res, url, { store, files, allowed }) {
    if (url.pathname !== '/opds' && !url.pathname.startsWith('/opds/')) return false;
    const reply = (status, text, headers = {}) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
      res.end(text);
      return true;
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(405, 'method not allowed');

    let rest = url.pathname.slice('/opds'.length).split('/').filter(Boolean);
    let token = null;
    let prefix = '/opds';
    if (allowUrlToken && rest.length && canonicalToken(rest[0]) !== null) { token = rest[0]; prefix += '/' + token; rest = rest.slice(1); }
    else token = basicPassword(req);

    const ip = clientIp(req);
    const wait = Math.max(perIp.blocked(ip), overall.blocked('*'));
    if (wait) return reply(429, 'Too many failed attempts. Try again later.', { 'Retry-After': String(Math.ceil(wait / 1000)) });
    // No credentials yet: the normal challenge, not a failure.
    if (token === null) return reply(401, 'Sign in with your e-reader link password.', { 'WWW-Authenticate': 'Basic realm="Read library", charset="UTF-8"' });

    // One answer for every kind of bad credential, so probing tells nothing.
    const deny = () => { perIp.fail(ip); overall.fail('*'); return reply(401, 'Invalid or expired e-reader link.', { 'WWW-Authenticate': 'Basic realm="Read library", charset="UTF-8"' }); };
    if (canonicalToken(token) === null) return deny();
    const feed = await store.feedForToken(hashToken(token));
    if (!feed || !(feed.expiresAt > Date.now()) || (allowed && !allowed.has(feed.uid))) return deny();
    const uid = feed.uid;
    const base = `${originOf(req)}${prefix}`;

    const [action = '', id = ''] = rest;
    if (action === '' || Object.hasOwn(shelves,action)) {
      const have = await files.names(uid);
      let books = (await store.listBooks(uid, BOOK_LIMIT)).filter(b => have.has(objectName(uid, b.key)));
      if(action==='kindle'){
        const {queue=[]}=await store.kindle(uid);
        const byId=new Map(books.map(b=>[b.id,b]));
        books=queue.map(k=>byId.get(k)).filter(Boolean);
      }
      if(action==='recent'||action==='unread')books=books.filter(b=>b.data.sourceUrl)
        .sort((a,b)=>(b.data.addedAt||b.updatedAt)-(a.data.addedAt||a.updatedAt));
      if(action==='continue'||action==='unread'){
        const positions=new Map((await store.positions(uid)).map(i=>[i.book,i]));
        books=books.filter(b=>{
          const p=positions.get(b.key)?.data;
          return !p?.finishedAt && (action==='unread'?!p?.progress:!!p&&!(p.progress>=1));
        });
        if(action==='continue')books.sort((a,b)=>positions.get(b.key).updatedAt-positions.get(a.key).updatedAt);
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/atom+xml;profile=opds-catalog;kind=acquisition;charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(req.method === 'HEAD' ? undefined : catalogXml(books, base,action));
      return true;
    }

    if (['get','device','cover'].includes(action) && ID_RE.test(id)) {
      const book = await store.item(uid,id);
      if (!book || book.deleted || book.kind!=='book') return reply(404, 'not found');
      const d = book.data || {};
      if (action === 'cover') {
        const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(d.cover || '');
        if (!m) return reply(404, 'not found');
        res.statusCode = 200;
        res.setHeader('Content-Type', `image/${m[1]}`);
        res.setHeader('Cache-Control', 'private, max-age=86400');
        res.end(Buffer.from(m[2], 'base64'));
        return true;
      }
      const convert=action==='device'&&article(d);
      const [ext, mime] = servedTypeOf(convert?'epub':d.format);
      const found = await files.read(uid, book.key);
      if (!found) return reply(404, 'This book has not finished uploading from the app yet.');
      if (MADE_INTO_EPUB.has(d.format) && !convert) {
        if (req.method === 'HEAD') {
          found.stream.destroy();
          res.statusCode = 200;
          res.setHeader('Content-Type', mime);
          res.setHeader('Content-Disposition', disposition(action==="device"?deviceName(book,ext):`${fileStem(d.title)}.${ext}`));
          res.end();
          return true;
        }
        let epub;
        try {
          const text = (await readAll(found.stream, MAX_MARKDOWN)).toString('utf8');
          epub = await documentToEpub(d.format, text, { id: book.id, title: d.title, author: d.author, sourceUrl: d.sourceUrl, cover: d.cover, modified: book.updatedAt });
        } catch (err) {
          console.error('opds epub conversion failed', err);
          return reply(500, 'Could not convert this article to EPUB.');
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', mime);
        res.setHeader('Content-Length', String(epub.length));
        res.setHeader('Content-Disposition', disposition(action==="device"?deviceName(book,ext):`${fileStem(d.title)}.${ext}`));
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.end(epub);
        return true;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', mime);
      if (!convert && found.size !== undefined) res.setHeader('Content-Length', String(found.size));
      res.setHeader('Content-Disposition', disposition(action==='device'?deviceName(book,ext):`${fileStem(d.title)}.${ext}`));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.method === 'HEAD') { found.stream.destroy(); res.end(); return true; }
      if(convert){
        try {res.end(await articleEpub(book,found.stream));}
        catch {res.removeHeader('Content-Disposition');return reply(422,'Could not convert article. Download the original format.');}
        return true;
      }
      try { await pipeline(found.stream, res); }
      catch (err) { console.error('opds download failed', err); res.destroy(err); }
      return true;
    }
    return reply(404, 'not found');
  };
}
