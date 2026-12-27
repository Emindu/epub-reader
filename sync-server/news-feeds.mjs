// The news sources and the feed reader, for papers made by this service. The list is a copy
// of DEFAULT_FEEDS in src/news.ts (daily.test.mjs checks that they match); parseFeed gives
// the same items as the one there, which needs a browser.
import { parseDocument } from 'htmlparser2';

export const DEFAULT_FEEDS = [
  { id: 'myreading', name: 'My Reading', url: 'https://emindu.github.io/personalize-rss/feed.xml', category: 'My Reading', lang: 'en', topic: 'Your personal feed', builtin: true },
  { id: 'island', name: 'The Island', url: 'https://island.lk/feed/', category: 'Sri Lanka News', lang: 'en', topic: 'English-language news', builtin: true },
  { id: 'lnw', name: 'Lanka News Web', url: 'https://lankanewsweb.net/feed/', category: 'Sri Lanka News', lang: 'en', topic: 'News, politics, entertainment, sports', builtin: true },
  { id: 'onlanka', name: 'Onlanka', url: 'https://www.onlanka.com/feed/', category: 'Sri Lanka News', lang: 'en', topic: 'Sri Lankan news and general coverage', builtin: true },
  { id: 'nation', name: 'Nation.lk', url: 'https://www.nation.lk/online/rss.xml', category: 'Sri Lanka News', lang: 'en', topic: 'Sri Lankan news', builtin: true },
  { id: 'lankatruth', name: 'Lanka Truth (Sinhala)', url: 'https://lankatruth.com/si/?feed=rss2', category: 'Sri Lanka News', lang: 'si', topic: 'Sinhala news', builtin: true },
  { id: 'lbo', name: 'Lanka Business Online', url: 'https://www.lankabusinessonline.com/feed/', category: 'Business', lang: 'en', topic: 'Business and economics', builtin: true },
  { id: 'lmd', name: 'LMD (Lanka Monthly Digest)', url: 'https://lmd.lk/feed/', category: 'Business', lang: 'en', topic: 'Business and interviews', builtin: true },
  { id: 'prageng', name: 'The Pragmatic Engineer', url: 'https://newsletter.pragmaticengineer.com/feed', category: 'Tech & AI', lang: 'en', topic: 'Software engineering', builtin: true },
  { id: 'aheadai', name: 'Ahead of AI (Sebastian Raschka)', url: 'https://magazine.sebastianraschka.com/feed', category: 'Tech & AI', lang: 'en', topic: 'Machine learning', builtin: true },
  { id: 'latentspace', name: 'Latent Space', url: 'https://latent.space/feed', category: 'Tech & AI', lang: 'en', topic: 'AI engineering', builtin: true },
  { id: 'fowler', name: 'Martin Fowler', url: 'https://martinfowler.com/feed.atom', category: 'Tech & AI', lang: 'en', topic: 'Software design', builtin: true },
  { id: 'netflixtech', name: 'Netflix Tech Blog', url: 'https://netflixtechblog.com/feed', category: 'Tech & AI', lang: 'en', topic: 'Engineering at Netflix', builtin: true },
  { id: 'economynext', name: 'EconomyNext', url: 'https://economynext.com/feed/', category: 'Economy & Finance', lang: 'en', topic: 'Sri Lankan economy', builtin: true },
  { id: 'cbsl', name: 'Central Bank of Sri Lanka', url: 'https://www.cbsl.gov.lk/en/rss.xml', category: 'Economy & Finance', lang: 'en', topic: 'Central bank announcements', builtin: true },
  { id: 'netinterest', name: 'Net Interest', url: 'https://www.netinterest.co/feed', category: 'Economy & Finance', lang: 'en', topic: 'Finance newsletter', builtin: true },
  { id: 'vikalpa', name: 'Vikalpa', url: 'https://www.vikalpa.org/feed/', category: 'Civic & Perspectives', lang: 'en', topic: 'Civic issues and other perspectives', builtin: true },
  { id: 'gtrendslk', name: 'Google Trends (Sri Lanka)', url: 'https://trends.google.com/trending/rss?geo=LK', category: 'Trending', lang: 'en', topic: 'What Sri Lanka is searching for today', builtin: true },
  { id: 'elakiri', name: 'ElaKiri forum', url: 'https://elakiri.com/forums/-/index.rss', category: 'Trending', lang: 'en', topic: 'Forum threads: gossip, politics, everyday talk', builtin: true },
];

/** Sources that are off until the reader turns them on, as in the web app. */
export const OFF_AT_FIRST = ['elakiri'];

const BLOCK = /^(?:p|div|br|li|h[1-6]|blockquote|figure|figcaption|pre|tr|td|th)$/;   // words on each side stay apart
const text = node => node.type === 'text' ? node.data
  : node.type === 'script' || node.type === 'style' ? '' : (node.children || []).map(text).join('') + (BLOCK.test(node.name) ? ' ' : '');
/** HTML (or plain text) -> collapsed plain text. */
export const plainText = html => html ? text(parseDocument(html)).replace(/\s+/g, ' ').trim() : '';

const localName = node => node.name.slice(node.name.indexOf(':') + 1);
function* elements(node) {
  for (const child of node.children || []) {
    if (!child.name) continue;
    yield child;
    yield* elements(child);
  }
}
const first = (parent, name) => { for (const n of elements(parent)) if (localName(n) === name) return n; };
function firstText(parent, names) {
  for (const name of names) {
    const node = first(parent, name);
    const value = node && (node.children || []).map(function all(c) { return c.data !== undefined && c.type !== 'comment' ? c.data : (c.children || []).map(all).join(''); }).join('').trim();
    if (value) return value;
  }
  return '';
}

/** Parse an RSS or Atom document into items, newest first. Throws if it holds none. */
export function parseFeed(xml, feed, now = Date.now()) {
  const doc = parseDocument(xml, { xmlMode: true, decodeEntities: true });
  const nodes = [...elements(doc)].filter(n => localName(n) === 'item' || localName(n) === 'entry');
  if (!nodes.length) throw new Error('no articles in this feed');
  const items = [];
  for (const node of nodes) {
    let link = firstText(node, ['link']);
    if (!link) {
      const links = [...elements(node)].filter(n => localName(n) === 'link');
      link = (links.find(l => (l.attribs.rel || 'alternate') === 'alternate') ?? links[0])?.attribs.href || '';
    }
    link = link.trim();
    if (!/^https?:\/\//i.test(link)) continue;
    const body = firstText(node, ['encoded', 'content']);
    const summary = plainText(firstText(node, ['description', 'summary']) || body)
      .replace(/\s*The post .{0,300}? appeared first on .*$/i, '').slice(0, 400);
    items.push({
      id: link, feedId: feed.id, title: plainText(firstText(node, ['title'])) || link, link,
      published: Date.parse(firstText(node, ['pubDate', 'published', 'updated', 'date'])) || 0,
      fetchedAt: now, summary,
      html: body && plainText(body).length > 600 ? body : undefined,
      author: firstText(node, ['creator', 'author', 'name']) || undefined,
    });
  }
  return items.sort((a, b) => b.published - a.published);
}
