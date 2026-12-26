// The two daily editions a Kindle can ask for, each a small e-book with an end:
//
//   paper    8 stories and a long read, picked from the reader's news sources
//   threads  the 5 most voted Hacker News threads of the last day, with their top comments
//
// An edition is made the first time it is asked for on a day and kept for two weeks, so
// asking again gives the same one. It is not a library item: a new book in every app each
// day would be the endless feed this is meant to replace.
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { escAttr, fetchableUrl, fetchPublic } from './epub.mjs';
import { cleanHtml, editionEpub, esc } from './edition-epub.mjs';
import { DEFAULT_FEEDS, OFF_AT_FIRST, parseFeed, plainText } from './news-feeds.mjs';
import { countWords, makePaper, minutesOf, paperStories } from './paper.mjs';

const DAY = 86400_000;
const KEPT = 14;                    // editions of each kind, as many as the web app keeps
const FEED_LIMITS = { maxBytes: 4 * 1024 * 1024, timeoutMs: 12_000, retryPlain: true };
const PAGE_LIMITS = { maxBytes: 2 * 1024 * 1024, timeoutMs: 10_000, retryPlain: true };
const FULL_STORY = 600;             // characters; anything shorter is only a summary
const PER_FEED = 40;
const STORY_WORDS = 1800;           // about 8 minutes; the long read may be longer
const THREADS = 5, COMMENTS = 6;
const MIN_COMMENT = 80;             // characters; skips "Thanks!" and the like
const HN = 'https://hacker-news.firebaseio.com/v0/item/';

export class EditionError extends Error {}

/* ------------------------------------------------------------------ fetching */

function decode({ bytes, contentType }) {
  const head = bytes.subarray(0, 1024).toString('latin1');
  const label = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] || /(?:encoding|charset)=["']?([\w-]+)/i.exec(head)?.[1] || 'utf-8';
  try { return new TextDecoder(label).decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}
export async function fetchText(url, limits) {
  const got = await fetchPublic(url, limits);
  return got && { text: decode(got), url: got.url };
}

async function pool(list, size, work) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => {
    while (next < list.length) { const n = next++; out[n] = await work(list[n], n); }
  }));
  return out;
}

/** The readable part of a web page, or null. Pages are parsed one at a time to keep memory low. */
export function readablePart(html, url, options) {
  const light = html.replace(/<(script|style|svg|noscript|iframe)\b[\s\S]*?<\/\1\s*>/gi, '');
  try {
    const { document } = parseHTML(light);
    const found = new Readability(document, { charThreshold: 300 }).parse();
    return found?.content ? tidy(found.content, url, options) : null;
  } catch { return null; }
}
const LEFTOVER = /^(?:views?:?\s*[\d,]+|the post\b.*\bappeared first on\b.*|(?:download )?pdf|view (?:post|on) (?:on )?x|share this.*|advertisement)$/i;
const BLOCKS = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,table,dl';
const plain = node => (node.textContent || '').replace(/\s+/g, ' ').trim();
/** Pictures, players and share buttons mean nothing in these editions. */
function tidy(html, base, { title = '', maxWords = Infinity } = {}) {
  const { document } = parseHTML(`<!DOCTYPE html><html><body>${html}</body></html>`);
  for (const node of document.querySelectorAll('img,picture,figure,video,audio,button,form')) node.remove();
  for (const node of document.querySelectorAll('p,div,span,a,li')) {
    if (!node.querySelector(BLOCKS) && LEFTOVER.test(plain(node))) node.remove();
  }
  const heading = document.querySelector('h1,h2');
  if (heading && title && plain(heading).toLowerCase() === title.toLowerCase()) heading.remove();
  let words = 0, shortened = false;
  if (maxWords < Infinity) {
    for (const node of [...document.querySelectorAll(BLOCKS)]) {
      if (!shortened && !node.querySelector(BLOCKS)) words += countWords(plain(node));
      if (shortened) node.remove();
      else if (words >= maxWords) shortened = true;
    }
    // Reaching the limit in the last paragraph cuts nothing.
    shortened = countWords(plain(parseHTML(`<!DOCTYPE html><html><body>${html}</body></html>`).document.body)) > words + 100 && shortened;
  }
  const body = cleanHtml(document.body.innerHTML, base).replace(/<h1\b/g, '<h2').replace(/<\/h1>/g, '</h2>');
  return { html: body, text: plainText(body), shortened };
}

/* ----------------------------------------------------------------- the paper */

const writtenDate = day => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const byline = parts => `<p class="by">${parts.filter(Boolean).map(esc).join(' · ')}</p>`;
const masthead = (name, day, line) => `<h1 class="masthead">${esc(name)}</h1><p class="date">${esc(writtenDate(day))}</p><p class="by">${esc(line)}</p>`;
const theEnd = (what, next) => ({ title: 'The end', body: `<div class="end"><h1 class="masthead">The end</h1><p>${esc(what)}</p><p>${esc(next)}</p></div>` });
const listed = (n, title, note, lead) => `<p class="list${lead ? ' lead' : ''}"><a href="part-${n}.xhtml">${esc(title)}</a></p>${note ? `<p class="by">${esc(note)}</p>` : ''}`;

const newsChoices = saved => {
  const off = new Set(saved?.off || OFF_AT_FIRST);
  return [...DEFAULT_FEEDS, ...(saved?.custom || [])].filter(f => !off.has(f.id));
};

/** The free start of a paid story, which ends in a box asking to subscribe. */
const isPreview = text => text.length < 1500 && /\bsubscri(?:be|bers?|ption)\b|enter your email/i.test(text);

async function fullStory(item, get, options) {
  const link = `<a href="${escAttr(item.link)}">${esc(new URL(item.link).hostname)}</a>`;
  const whole = body => body.shortened ? { ...body, html: `${body.html}<p class="by">Shortened here. The rest is at ${link}.</p>` } : body;
  if (item.html) {
    const body = tidy(item.html, item.link, options);
    if (body.text.length >= FULL_STORY && !isPreview(body.text)) return whole(body);
  }
  const page = await get(item.link, PAGE_LIMITS).catch(() => null);
  const body = page && readablePart(page.text, page.url, options);
  if (body && body.text.length >= Math.max(300, item.summary.length) && !isPreview(body.text)) return whole(body);
  return { html: `<p>${esc(item.summary || 'This source gave no summary.')}</p><p class="by">Only this summary could be fetched. The full story is at ${link}.</p>`, text: item.summary, short: true };
}

async function makePaperEdition({ day, used, news, now, get }) {
  const feeds = newsChoices(news).filter(f => f.category !== 'Trending');
  if (!feeds.length) throw new EditionError('All news sources are switched off. Choose some in Read, under News, Sources.');
  let reached = 0;
  const items = (await pool(feeds, 6, async feed => {
    try {
      const got = await get(feed.url, FEED_LIMITS);
      const list = parseFeed(got.text.replace(/^\uFEFF/, '').trimStart(), feed, now).slice(0, PER_FEED);
      reached++;
      return list;
    } catch { return []; }
  })).flat();
  // The same rule as the web app: with half the sources missing the paper would be lopsided.
  if (reached * 2 < feeds.length) throw new EditionError('Too few news sources answered. Try again in a few minutes.');
  const paper = makePaper({ items, feeds, used, now });
  if (!paper) throw new EditionError('The news sources have nothing new yet. Try again later.');

  const stories = paperStories(paper);
  const reads = [...stories, ...(paper.long?.item ? [{ ...paper.long.item, source: paper.long.by, section: 'Long read', also: [] }] : [])];
  const bodies = await pool(reads, 3, (story, n) => fullStory(story, get, { title: story.title, maxWords: n < stories.length ? STORY_WORDS : Infinity }));
  const minutes = bodies.map(b => minutesOf(countWords(b.text)) || 1);
  const long = reads.length > stories.length;
  const total = minutes.reduce((a, b) => a + b, 0);
  let front = masthead('The Daily Read', day, `${stories.length === 1 ? '1 story' : `${stories.length} stories`}${long ? ' and one long read' : ''}, about ${total} minutes. Then it ends.`);
  let section = '';
  reads.forEach((story, n) => {
    if (n && story.section !== section) front += `<p class="section">${esc(story.section)}</p>`;
    section = n ? story.section : '';
    front += listed(n + 1, story.title, `${n ? '' : `${story.summary.slice(0, 220)}${story.summary.length > 220 ? '…' : ''} `}${story.source}, ${plural(minutes[n], 'minute')}${bodies[n].short ? ', summary only' : ''}`, !n);
  });
  const chapters = [{ title: 'Front page', body: front }, ...reads.map((story, n) => ({
    title: story.title,
    body: `<h1>${esc(story.title)}</h1>${byline([story.source, plural(minutes[n], 'minute'), story.also.length && `Also in ${story.also.join(', ')}`])}${bodies[n].html}`,
  })), theEnd('That is all of today’s paper.', 'The next one comes tomorrow.')];
  return { title: `The Daily Read, ${writtenDate(day)}`, author: 'Read', chapters, ids: reads.map(s => s.id) };
}

/* ----------------------------------------------------------------- threads */

async function makeThreadsEdition({ day, used, now, get }) {
  const json = async url => { const got = await get(url, PAGE_LIMITS).catch(() => null); try { return JSON.parse(got.text); } catch { return null; } };
  const since = Math.floor((now - DAY) / 1000);
  const found = await json(`https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=50&numericFilters=${encodeURIComponent(`created_at_i>${since},num_comments>=10`)}`);
  if (!Array.isArray(found?.hits)) throw new EditionError('Hacker News did not answer. Try again in a few minutes.');
  const top = found.hits.filter(h => h.title && /^\d+$/.test(h.objectID) && !used.has(h.objectID))
    .sort((a, b) => b.points - a.points).slice(0, THREADS);
  if (!top.length) throw new EditionError('There are no new threads yet. Try again later.');

  // Hacker News lists comments in its own ranked order, so the first ones are the best ones.
  const comment = async id => {
    const c = await json(`${HN}${id}.json`);
    return c && !c.dead && !c.deleted && plainText(c.text || '').length >= MIN_COMMENT ? c : null;
  };
  const threads = await pool(top, 2, async hit => {
    const story = await json(`${HN}${hit.objectID}.json`);
    const ranked = (await pool((story?.kids || []).slice(0, COMMENTS * 2), 6, comment)).filter(Boolean).slice(0, COMMENTS);
    const replies = await pool(ranked, 6, c => c.kids?.length ? comment(c.kids[0]) : null);
    const link = fetchableUrl(hit.url || '')?.href || null;
    // X shows nothing to a signed-out reader; the web app reads posts through the same service.
    const post = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/\w+\/status\/(\d+)/i.exec(link || '');
    let opening = '';
    if (story?.text) opening = '';
    else if (post) opening = String((await json(`https://api.fxtwitter.com/status/${post[1]}`))?.tweet?.text || '');
    else if (link) {
      const page = await get(link, PAGE_LIMITS).catch(() => null);
      opening = page && readablePart(page.text, page.url, { title: hit.title })?.text || '';
    }
    return { hit, link, text: story?.text || '', post: !!post, opening: cut(opening, 700), comments: ranked.map((c, n) => ({ c, reply: replies[n] })) };
  });
  const good = threads.filter(t => t.comments.length);
  if (good.length < Math.min(3, top.length)) throw new EditionError('Hacker News did not answer. Try again in a few minutes.');

  const said = (c, base) => `<p class="who">${esc(c.by)}</p>${cleanHtml(`<p>${c.text}`, base)}`;
  const chapters = good.map(t => {
    const base = `https://news.ycombinator.com/item?id=${t.hit.objectID}`;
    const host = t.link ? new URL(t.link).hostname.replace(/^www\./, '') : 'Hacker News';
    return { title: t.hit.title, body: `<h1>${esc(t.hit.title)}</h1>${byline([host, plural(t.hit.points, 'point'), plural(t.hit.num_comments, 'comment')])}` +
      (t.text ? cleanHtml(`<p>${t.text}`, base) : t.opening ? `<h2>${t.post ? 'The post' : 'How the article opens'}</h2><p>${esc(t.opening)}</p>` : '') +
      `<h2>Best comments</h2>` + t.comments.map(({ c, reply }) => `<div class="comment">${said(c, base)}${reply ? `<div class="reply">${said(reply, base)}</div>` : ''}</div>`).join('') };
  });
  const minutes = minutesOf(countWords(chapters.map(c => plainText(c.body)).join(' ')));
  const front = masthead('Top Threads', day, `${plural(good.length, 'Hacker News thread')} with the best comments, about ${plural(minutes, 'minute')}. Then it ends.`) +
    good.map((t, n) => listed(n + 1, t.hit.title, `${plural(t.hit.points, 'point')}, ${plural(t.hit.num_comments, 'comment')}`, !n)).join('');
  return { title: `Top Threads, ${writtenDate(day)}`, author: 'Hacker News', ids: good.map(t => t.hit.objectID),
    chapters: [{ title: 'Front page', body: front }, ...chapters, theEnd('Those are the day’s top threads.', 'There is no more to scroll. The next five come tomorrow.')] };
}
const cut = (text, max) => text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, '')}…`;

/* ------------------------------------------------------------------ editions */

const MAKERS = { paper: makePaperEdition, threads: makeThreadsEdition };
const fileKey = (kind, day) => `daily:${kind}:${day}`;

/** The bytes of one edition, made now if this account has none for that day. */
export async function dailyEdition(store, files, uid, { edition: kind, day }, { now = Date.now(), get = fetchText } = {}) {
  if (!Object.hasOwn(MAKERS, kind)) return { status: 400, error: 'Unknown edition' };
  const at = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T12:00:00Z`) : NaN;
  if (!Number.isFinite(at)) return { status: 400, error: 'Invalid day' };
  const state = await store.kindle(uid);
  const made = Array.isArray(state.daily?.[kind]) ? state.daily[kind] : [];
  if (made.some(e => e.day === day)) {
    const kept = await files.read(uid, fileKey(kind, day));
    if (kept) return { status: 200, stream: kept.stream, size: kept.size };
  }
  // Two days covers every time zone; older days can be read again but not made.
  if (Math.abs(at - now) > 2 * DAY) return { status: 404, error: 'There is no edition for that day. Check the date on the Kindle.' };
  let edition;
  try {
    const used = new Set(made.filter(e => e.day !== day).flatMap(e => e.ids));
    edition = await MAKERS[kind]({ day, used, news: state.news, now, get });
  } catch (err) {
    if (err instanceof EditionError) return { status: 503, error: err.message };
    throw err;
  }
  const body = editionEpub({ id: `urn:read:daily:${kind}:${day}`, title: edition.title, author: edition.author, chapters: edition.chapters, modified: now });
  await files.write(uid, fileKey(kind, day), body, 'application/epub+zip');
  let dropped = [];
  await store.kindle(uid, s => {
    const all = [{ day, ids: edition.ids }, ...(s.daily?.[kind] || []).filter(e => e.day !== day)].sort((a, b) => b.day.localeCompare(a.day));
    dropped = all.slice(KEPT);
    return { ...s, daily: { ...s.daily, [kind]: all.slice(0, KEPT) } };
  });
  await Promise.all(dropped.map(e => files.remove(uid, fileKey(kind, e.day)).catch(err => console.error('old edition not removed', err?.code || 'store_error'))));
  return { status: 200, body };
}

/** The reader's own choice of sources, sent by the web app. Returns null if it is malformed. */
export function cleanNewsChoices({ off, custom }) {
  if (!Array.isArray(off) || !Array.isArray(custom) || off.length > 200 || custom.length > 50) return null;
  if (!off.every(id => typeof id === 'string' && id.length <= 60)) return null;
  const feeds = [];
  for (const f of custom) {
    const url = typeof f?.url === 'string' && f.url.length <= 1000 ? fetchableUrl(f.url) : null;
    if (!url || typeof f.id !== 'string' || !f.id || f.id.length > 60 || typeof f.name !== 'string') return null;
    feeds.push({ id: f.id, name: f.name.slice(0, 80), url: url.href, ...(typeof f.category === 'string' && f.category ? { category: f.category.slice(0, 60) } : {}) });
  }
  return { off, custom: feeds };
}
