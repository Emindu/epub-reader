// The three daily editions a Kindle can ask for, each a small e-book with an end:
//
//   paper    stories picked from the reader's news sources: a morning, an afternoon and an
//            evening paper, or one with 8 stories and a long read for plugins from before those
//   threads  the 5 most voted Hacker News threads of the last day: the whole article or post,
//            then the top comments
//   tech     up to 4 long technical pieces of the last 24 hours, whole and with their pictures
//
// An edition is made the first time it is asked for and kept for two weeks, so
// asking again gives the same one; only the tech paper can be refreshed, from the web app. It is not a library item: a new book in every app each
// day would be the endless feed this is meant to replace.
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { escAttr, fetchableUrl, fetchPublic, fetchPublicImage } from './epub.mjs';
import { cleanHtml, cleanHtmlWithPictures, editionEpub, esc } from './edition-epub.mjs';
import { DEFAULT_FEEDS, OFF_AT_FIRST, parseFeed, plainText } from './news-feeds.mjs';
import { TECH_FEEDS } from './tech-feeds.mjs';
import { countWords, makePaper, minutesOf, paperStories } from './paper.mjs';

const DAY = 86400_000;
const KEPT = 14;                    // days, as many as the web app keeps
// Shorter than the single paper, so that three a day are not three times the reading.
const PARTS = {
  morning: { name: 'Morning', count: 6, end: 'That is all of this morning’s paper.', next: 'The afternoon paper comes at noon.' },
  afternoon: { name: 'Afternoon', count: 5, end: 'That is all of this afternoon’s paper.', next: 'The evening paper comes at 6 PM.' },
  evening: { name: 'Evening', count: 5, long: true, end: 'That is all of this evening’s paper.', next: 'The next one comes in the morning.' },
};
const WHOLE_DAY = { name: '', long: true, end: 'That is all of today’s paper.', next: 'The next one comes tomorrow.' };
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
    if (options?.pictures) keepPictures(document);
    const found = new Readability(document, { charThreshold: 300 }).parse();
    return found?.content ? tidy(found.content, url, options) : null;
  } catch { return null; }
}
/** Readability drops a picture whose wrapper has a class like "media", so such small wrappers lose their names. */
function keepPictures(document) {
  for (const img of document.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '', set = img.getAttribute('srcset') || '';
    const late = img.getAttribute('data-src') || (/^\S+/.exec(set.split(/,\s+/).at(-1).trim()) || [])[0];
    if (late && (!src || src.startsWith('data:'))) img.setAttribute('src', late);
    if (img.closest('nav,header,footer,aside')) continue;
    const wrappers = [];
    for (let node = img.parentElement; node && !/^(?:BODY|MAIN|ARTICLE)$/.test(node.tagName); node = node.parentElement) {
      if (node.querySelectorAll('img').length > 2 || plain(node).length > 300) break;
      wrappers.push(node);
    }
    // A card about another article has a heading; faces and adverts say what they are.
    if (wrappers.some(node => node.querySelector('h1,h2,h3,h4,h5,h6') || NOT_ARTICLE.test(`${node.getAttribute('class')} ${node.id}`))) continue;
    for (const node of wrappers) { node.removeAttribute('class'); node.removeAttribute('id'); }
  }
}
const NOT_ARTICLE = /related|recommend|share|social|sponsor|promo|advert|comment|author|avatar|byline|modal|newsletter|subscri/i;
const LEFTOVER = /^(?:views?:?\s*[\d,]+|the post\b.*\bappeared first on\b.*|(?:download )?pdf|view (?:post|on) (?:on )?x[\s↗→»]*|share this.*|advertisement)$/i;
const SEPARATOR = /^[~*_–—-](?:\s*[~*_–—-])+$/;
const BLOCKS = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,table,dl';
const plain = node => (node.textContent || '').replace(/\s+/g, ' ').trim();
/** Players and share buttons mean nothing on paper; only the tech paper has pictures. */
function tidy(html, base, { title = '', maxWords = Infinity, pictures = false } = {}) {
  const { document } = parseHTML(`<!DOCTYPE html><html><body>${html}</body></html>`);
  for (const node of document.querySelectorAll('video,audio,button,form')) node.remove();
  if (!pictures) {
    for (const node of document.querySelectorAll('img,picture')) node.remove();
    // Some sites keep their code and tables in figures.
    for (const node of document.querySelectorAll('figure')) if (!node.querySelector('pre,table,blockquote')) node.remove();
  } else {
    // A picture that only links to its own larger copy: the link shows as an address in the web app.
    for (const link of document.querySelectorAll('a')) if (link.querySelector('img') && !plain(link)) link.replaceWith(...link.childNodes);
  }
  for (const node of document.querySelectorAll('p,div,span,a,li')) {
    if (!node.querySelector(BLOCKS) && !node.querySelector('img') && LEFTOVER.test(plain(node))) node.remove();
  }
  for (const node of document.querySelectorAll('p,div')) {
    if (node.querySelector(`${BLOCKS},img,hr`) || node.closest('pre,table')) continue;
    const text = plain(node);
    if (SEPARATOR.test(text) || (!text && node.tagName === 'P')) node.remove();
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
  return { html: body, text: plainText(body), shortened, ...(pictures && { raw: document.body.innerHTML.replace(/<(\/?)h1\b/g, '<$1h2'), base }) };
}

/* ----------------------------------------------------------------- the paper */

const writtenDate = day => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortDate = time => new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const byline = parts => `<p class="by">${parts.filter(Boolean).map(esc).join(' · ')}</p>`;
const masthead = (name, day, line, part = '') => `<h1 class="masthead">${esc(name)}</h1><p class="date">${esc([writtenDate(day), part].filter(Boolean).join(' · '))}</p><p class="by">${esc(line)}</p>`;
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

async function makePaperEdition({ day, part, used, seen, news, now, get }) {
  const plan = part ? PARTS[part] : WHOLE_DAY;
  const feeds = newsChoices(news).filter(f => f.category !== 'Trending' && (plan.long || f.category !== 'My Reading'));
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
  const paper = makePaper({ items: items.filter(i => !seen.has(linkKey(i.link))), feeds, used, now, count: plan.count });
  if (!paper) throw new EditionError('The news sources have nothing new yet. Try again later.');

  const stories = paperStories(paper);
  const reads = [...stories, ...(paper.long?.item ? [{ ...paper.long.item, source: paper.long.by, section: 'Long read', also: [] }] : [])];
  const bodies = await pool(reads, 3, (story, n) => fullStory(story, get, { title: story.title, maxWords: n < stories.length ? STORY_WORDS : Infinity }));
  const minutes = bodies.map(b => minutesOf(countWords(b.text)) || 1);
  const long = reads.length > stories.length;
  const total = minutes.reduce((a, b) => a + b, 0);
  let front = masthead('The Daily Read', day, `${stories.length === 1 ? '1 story' : `${stories.length} stories`}${long ? ' and one long read' : ''}, about ${plural(total, 'minute')}. Then it ends.`, plan.name);
  let section = '';
  reads.forEach((story, n) => {
    if (n && story.section !== section) front += `<p class="section">${esc(story.section)}</p>`;
    section = n ? story.section : '';
    front += listed(n + 1, story.title, `${n ? '' : `${cut(story.summary, 220)} `}${story.source}, ${plural(minutes[n], 'minute')}${bodies[n].short ? ', summary only' : ''}`, !n);
  });
  const chapters = [{ title: 'Front page', body: front }, ...reads.map((story, n) => ({
    title: story.title,
    body: `<h1>${esc(story.title)}</h1>${byline([story.source, plural(minutes[n], 'minute'), story.also.length && `Also in ${story.also.join(', ')}`])}${bodies[n].html}`,
  })), theEnd(plan.end, plan.next)];
  return { title: `The Daily Read, ${plan.name ? `${plan.name}, ` : ''}${writtenDate(day)}`, author: 'Read', chapters, ids: reads.map(s => s.id) };
}

/* ----------------------------------------------------------------- threads */

async function makeThreadsEdition({ day, used, seen, now, get }) {
  const json = async url => { const got = await get(url, PAGE_LIMITS).catch(() => null); try { return JSON.parse(got.text); } catch { return null; } };
  const since = Math.floor((now - DAY) / 1000);
  const found = await json(`https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=50&numericFilters=${encodeURIComponent(`created_at_i>${since},num_comments>=10`)}`);
  if (!Array.isArray(found?.hits)) throw new EditionError('Hacker News did not answer. Try again in a few minutes.');
  const top = found.hits.filter(h => h.title && /^\d+$/.test(h.objectID) && !used.has(h.objectID) && !(h.url && seen.has(linkKey(h.url))))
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
    let article = '';
    if (story?.text) article = '';
    else if (post) article = postHtml((await json(`https://api.fxtwitter.com/status/${post[1]}`))?.tweet);
    else if (link) {
      const page = await get(link, PAGE_LIMITS).catch(() => null);
      const body = page && readablePart(page.text, page.url, { title: hit.title });
      if (body) article = body.html + (isPreview(body.text) ? '<p class="by">The site shows only this much without a subscription.</p>' : '');
    }
    return { hit, link, text: story?.text || '', post: !!post, article, comments: ranked.map((c, n) => ({ c, reply: replies[n] })) };
  });
  const good = threads.filter(t => t.comments.length);
  if (good.length < Math.min(3, top.length)) throw new EditionError('Hacker News did not answer. Try again in a few minutes.');

  const said = (c, base) => `<p class="who">${esc(c.by)}</p>${cleanHtml(`<p>${c.text}`, base)}`;
  // The comments are a chapter of their own, so a long article can be skipped.
  const chapters = good.flatMap((t, n) => {
    const base = `https://news.ycombinator.com/item?id=${t.hit.objectID}`;
    const host = t.link ? new URL(t.link).hostname.replace(/^www\./, '') : 'Hacker News';
    const missing = `<p>The ${t.post ? 'post' : 'article'} could not be fetched. It is at <a href="${escAttr(t.link || base)}">${esc(host)}</a>.</p>`;
    return [{ title: t.hit.title, body: `<h1>${esc(t.hit.title)}</h1>${byline([host, plural(t.hit.points, 'point'), plural(t.hit.num_comments, 'comment')])}` +
      `<p class="list"><a href="part-${n * 2 + 2}.xhtml">Go to the best comments</a></p>` +
      (t.text ? cleanHtml(`<p>${t.text}`, base) : t.article || missing) },
    { title: `Comments: ${t.hit.title}`, body: `<h1>Best comments</h1>${byline([t.hit.title])}` + t.comments.map(({ c, reply }) => `<div class="comment">${said(c, base)}${reply ? `<div class="reply">${said(reply, base)}</div>` : ''}</div>`).join('') }];
  });
  const length = n => minutesOf(countWords(plainText(chapters[n * 2].body + chapters[n * 2 + 1].body))) || 1;
  const minutes = good.reduce((sum, _, n) => sum + length(n), 0);
  const front = masthead('Top Threads', day, `${plural(good.length, 'Hacker News thread')} with the best comments, about ${plural(minutes, 'minute')}. Then it ends.`) +
    good.map((t, n) => listed(n * 2 + 1, t.hit.title, `${plural(length(n), 'minute')}, ${plural(t.hit.points, 'point')}, ${plural(t.hit.num_comments, 'comment')}`, !n)).join('');
  return { title: `Top Threads, ${writtenDate(day)}`, author: 'Hacker News', ids: good.map(t => t.hit.objectID), links: good.map(t => t.link).filter(Boolean),
    chapters: [{ title: 'Front page', body: front }, ...chapters, theEnd('Those are the day’s top threads.', 'There is no more to scroll. The next five come tomorrow.')] };
}
/** A post on X, with a long article or a quoted post when it has one. */
function postHtml(tweet) {
  const lines = text => String(text || '').split(/\n+/).map(l => l.trim()).filter(Boolean).map(l => `<p>${esc(l)}</p>`).join('');
  if (!tweet) return '';
  const blocks = Array.isArray(tweet.article?.content?.blocks) ? tweet.article.content.blocks : [];
  const quote = tweet.quote?.text ? `<blockquote><p class="who">${esc(tweet.quote.author?.name || 'Quoted post')}</p>${lines(tweet.quote.text)}</blockquote>` : '';
  return lines(tweet.text) + blocks.map(b => lines(b?.text)).join('') + quote;
}
const cut = (text, max) => text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, '')}…`;

/* --------------------------------------------------------------- tech paper */

const POPULAR = 'Popular on Hacker News';
// Hosts that are videos, code, short posts, paid or general news.
const NOT_POPULAR = /(^|\.)(github\.com|youtube\.com|youtu\.be|x\.com|twitter\.com|arxiv\.org|nytimes\.com|wsj\.com|bloomberg\.com|ft\.com|reuters\.com|theguardian\.com|bbc\.(com|co\.uk)|washingtonpost\.com|wikipedia\.org|reddit\.com|apple\.com)$/;
/** Hacker News stories of the last two days: votes by article, and the articles worth a look themselves. */
async function hackerNews(now, get) {
  const votes = new Map();
  try {
    const got = await get('https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=1000&attributesToRetrieve=title,url,points,num_comments,created_at_i&attributesToHighlight=' +
      `&numericFilters=${encodeURIComponent(`created_at_i>${Math.floor((now - 2 * DAY) / 1000)},points>=10`)}`, PAGE_LIMITS);
    const hits = JSON.parse(got.text).hits.filter(h => h.title && h.points).sort((a, b) => b.points - a.points);
    for (const hit of hits) if (hit.url && !votes.has(linkKey(hit.url))) votes.set(linkKey(hit.url), hit.points);
    const today = hits.filter(h => h.created_at_i * 1000 > now - DAY);
    const threads = new Set(today.filter(h => h.num_comments >= 10).slice(0, THREADS));     // Top Threads takes these
    const popular = today.filter(h => h.points >= 40 && !threads.has(h) && fetchableUrl(h.url || '') && !NOT_POPULAR.test(hostOf(h.url)) &&
      !/[([](?:19|20)\d\d[)\]]/.test(h.title) && !NOT_A_PIECE.test(h.title))
      .map(h => ({ id: h.url, link: h.url, title: h.title, summary: '', published: h.created_at_i * 1000, votes: h.points, source: hostOf(h.url), section: POPULAR }));
    return { votes, popular };
  } catch { return { votes, popular: [] }; }          // the paper is made without them
}
const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

const PIECES = 4, TRIES = 40, SEARCH_MS = 15_000;
const PIECE_WORDS = [800, 8000];    // nothing is ever cut short: a piece that is too long is not chosen
const AREAS = ['AI', 'Research', 'Software engineering', 'Systems', POPULAR];
const NOT_A_PIECE = /^(?:presentation:|news\/)|\b(podcast|episode|webinar|transcript|weekly|this week|round-?up|links for|link ?blog|hiring|changelog|release notes|sponsors?|ainews|office hours|year in review|in 20\d\d|fragments|join (?:us|our)|job openings?)\b/i;
const PAID = /\b(?:this (?:post|article) is for (?:paid|paying)|continue reading this post|keep reading with a|upgrade to paid|subscribe to (?:read|continue|keep reading))\b/i;
const isPiece = text => {
  const words = countWords(text);
  return words >= PIECE_WORDS[0] && words <= PIECE_WORDS[1] && !PAID.test(text) &&
    (text.match(/\b\d{1,2}:\d{2}\b/g) || []).length < 15;       // a talk with time stamps
};
const pictureCount = body => (body.raw.match(/<img\b[^>]*\ssrc="(?!data:)/g) || []).length;
/** When a page says it was published, or 0. */
export function pageDate(html) {
  const tag = (html.match(/<(?:meta|time)\b[^>]*>/gi) || []);
  const value = (list, name) => list.map(t => new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)`, 'i').exec(t)?.[1]).find(Boolean);
  const dates = [value(tag.filter(t => /article:published_time/i.test(t)), 'content'), /"datePublished"\s*:\s*"([^"]+)"/.exec(html)?.[1],
    value(tag.filter(t => /^<time/i.test(t)), 'datetime')];
  return dates.map(d => Date.parse(d || '')).find(t => t > 0) || 0;
}
/** 00:00 UTC is a date without a time, so it counts as the end of that day, but never later than now. */
const latest = (published, now) => published % DAY ? published : Math.max(published, Math.min(published + DAY, now));
const isToday = (published, now) => published <= now && latest(published, now) > now - DAY;

const TECHNICAL = /\b(?:algorithms?|apis?|arrays?|assembly|asynchronous|bandwidth|benchmarks?|binary|bits?|boolean|bugs?|bytes?|caches?|caching|cli|clusters?|cod(?:e|ebase|ing)|compil(?:e|ed|er|ers|ing)|concurren(?:t|cy)|containers?|cpus?|databases?|datasets?|debug(?:ger|ging)?|deploy(?:ed|ment)?|docker|embeddings?|encod(?:e|ed|ing)|exploits?|filesystem|firmware|floating|functions?|gpus?|hash(?:es|ing)?|html|http|implementation|inference|integers?|interpreter|javascript|json|kernels?|latency|librar(?:y|ies)|linux|llvm|loops?|matri(?:x|ces)|memory|metadata|mutex|neural|opcodes?|optimi[sz](?:er|ation|ations)|packets?|pars(?:e|er|ing)|pointers?|postgres(?:ql)?|processors?|programming|protocols?|python|quer(?:y|ies)|refactor(?:ing)?|registers?|repositor(?:y|ies)|rust|runtime|schemas?|scripts?|servers?|shaders?|source code|sql|stack|strings?|syntax|tensors?|theorems?|threads?|throughput|tokens?|transformers?|types?|typescript|unix|variables?|vectors?|virtual machine|wasm|webassembly)\b/gi;
/** Hacker News also likes politics, business and games: a piece needs real code or many technical words. */
export function isTechnical({ text, raw }) {
  const found = text.match(TECHNICAL) || [], kinds = new Set(found.map(w => w.toLowerCase())).size;
  const code = (raw.match(/<pre\b/g) || []).length;
  return kinds >= 12 && found.length / countWords(text) >= (code >= 2 ? 0.01 : 0.02);
}

/** The whole piece with the date on its page, or null. Feeds often leave the pictures out, so the page is used unless it lost something. */
async function wholePiece(item, get, dateSuits = () => true) {
  const options = { title: item.title, pictures: true };
  const feed = item.html && tidy(item.html.toString(), item.link, options), own = feed && isPiece(feed.text) ? feed : null;
  const page = await get(item.link, PAGE_LIMITS).catch(() => null);
  const date = page ? pageDate(page.text) : 0;
  if (!dateSuits(date)) return null;       // before the page is parsed, which takes the most memory
  const body = page && readablePart(page.text, page.url, options);
  const best = !body || !isPiece(body.text) ||
    (own && (countWords(body.text) < countWords(own.text) * 0.9 || pictureCount(body) < pictureCount(own))) ? own : body;
  return best && { ...best, date };
}

const quietLine = n => `A quiet day: only ${n} good long ${n === 1 ? 'piece' : 'pieces'} came out in the last 24 hours.`;
/** What a piece is about; some feeds give only a label. */
const aboutOf = ({ item, body }) => cut(item.summary.length < 60 ? body.text : item.summary, 180);

/** A piece the day's paper already has, to be used again as it is. */
const pieceAgain = ({ piece, id, read }) => ({ piece, read, item: { ...piece, id, html: undefined },
  body: { raw: piece.html, base: piece.link, text: plainText(piece.html) } });

/** With `today`, the pieces the day's paper has now, this is a refresh: the ones that were read stay, the
 *  others compete with what is new, and null means that nothing new came. */
async function makeTechEdition({ day, used, seen, now, get, getImage, today = [] }) {
  let reached = 0;
  // Only a piece that was read may be older than a day.
  const again = today.filter(p => p.read || isToday(p.piece.published, now)).map(pieceAgain);
  const inPaper = new Set(today.map(p => linkKey(p.piece.link)));
  const before = new Map();
  for (const id of used) before.set(hostOf(id), (before.get(hostOf(id)) || 0) + 1);
  const had = new Set([...used].map(linkKey));
  const fresh = i => isToday(i.published, now) && !NOT_A_PIECE.test(i.title) && !had.has(linkKey(i.link)) && !seen.has(linkKey(i.link)) && !inPaper.has(linkKey(i.link));
  // A few at a time, and each text kept as bytes: a whole feed can be 4 MB.
  const asked = hackerNews(now, get);
  const found = (await pool(TECH_FEEDS, 4, async feed => {
    try {
      const got = await get(feed.url, FEED_LIMITS);
      const list = parseFeed(got.text.replace(/^\uFEFF/, '').trimStart(), feed, now);
      reached++;
      return list.filter(fresh).slice(0, 8).map(i => ({ ...i, html: i.html && Buffer.from(i.html), source: feed.name, section: feed.category, extra: feed.extra }));
    } catch { return []; }
  })).flat();
  if (reached * 2 < TECH_FEEDS.length) throw new EditionError('Too few tech sources answered. Try again in a few minutes.');
  const { votes, popular } = await asked, ours = new Set(found.map(i => linkKey(i.link)));
  for (const i of found) i.votes = votes.get(linkKey(i.link)) || 0;
  found.push(...popular.filter(i => fresh(i) && !ours.has(linkKey(i.link))).slice(0, 20));
  for (const p of again) if (!p.read) found.push({ ...p.item, extra: TECH_FEEDS.find(f => f.name === p.item.source)?.extra, again: p });
  // Votes first, then newer; a host that was in the last papers and an extra source wait their turn.
  const score = i => 0.4 * Math.log2(1 + i.votes / 10) - 0.3 * (now - latest(i.published, now)) / DAY - 0.7 * (before.get(hostOf(i.link)) || 0) - (i.extra ? 0.6 : 0);
  const waiting = found.sort((a, b) => score(b) - score(a));
  const suits = ({ item, body }) => {
    if (item.section !== POPULAR) return !(body.date && body.date < item.published - 3 * DAY);     // else an old piece, sent again
    if (!isTechnical(body)) return false;
    item.published = body.date;         // Hacker News only knows when it was posted there
    return true;
  };
  const picked = again.filter(p => p.read), spare = [];
  const has = (list, key, value) => list.filter(p => p.item[key] === value).length;
  const started = Date.now();
  let tries = 0;
  // One piece from each area, then a second, then any; more than one from Hacker News only to reach three.
  for (const [most, mostPopular, pieces] of [[1, 1, PIECES], [2, 1, PIECES], [PIECES, 1, PIECES], [PIECES, 3, 3]]) {
    const full = section => has(picked, 'section', section) >= (section === POPULAR ? mostPopular : most);
    const add = p => (picked.length < pieces && !full(p.item.section) ? picked : spare).push(p);
    spare.splice(0).forEach(add);
    while (picked.length < pieces && tries < TRIES && waiting.length && Date.now() - started < SEARCH_MS) {
      const batch = [];
      // Most from Hacker News turn out to be old, so they do not hold up the sources.
      for (const popularAtOnce of [1, 3]) for (let n = 0; n < waiting.length && batch.length < 3;) {
        const i = waiting[n];
        if (has(picked, 'source', i.source) || has(spare, 'source', i.source)) waiting.splice(n, 1);
        else if (full(i.section) || batch.some(b => b.source === i.source) || (i.section === POPULAR && batch.filter(b => b.section === POPULAR).length >= popularAtOnce)) n++;
        else batch.push(...waiting.splice(n, 1));
      }
      if (!batch.length) break;
      tries += batch.length;
      const bodies = await pool(batch, 2, item => item.again ? item.again.body : wholePiece(item, get, item.section === POPULAR ? date => isToday(date, now) : undefined));
      batch.forEach((item, n) => { if (item.again) add(item.again); else if (bodies[n] && suits({ item, body: bodies[n] })) add({ item, body: bodies[n] }); });
    }
  }
  waiting.length = spare.length = 0;     // frees the other texts before the pictures come
  if (today.length) {
    // A slow search must not leave fewer pieces than there were.
    for (const p of again) if (picked.length < again.length && !picked.includes(p)) picked.push(p);
    if (picked.every(p => p.piece)) return null;
  }
  if (!picked.length) throw new EditionError('No good long tech pieces came out in the last 24 hours. Try again later today.');
  picked.sort((a, b) => AREAS.indexOf(a.item.section) - AREAS.indexOf(b.item.section));

  const pictures = [], minutes = picked.map(p => p.piece?.minutes ?? minutesOf(countWords(p.body.text)));
  const chapters = [], pieces = [], size = { bytes: 0 };
  for (const [n, { item, body, piece }] of picked.entries()) {
    const whole = await cleanHtmlWithPictures(body.raw, body.base, `p${n + 1}`, getImage, size);
    pictures.push(...whole.files);
    pieces.push(piece || { title: item.title, link: item.link, source: item.source, author: item.author || '', section: item.section,
      published: item.published, votes: item.votes, minutes: minutes[n], summary: aboutOf(picked[n]), html: whole.online });
    chapters.push({ title: item.title, body: `<h1>${esc(item.title)}</h1>${byline([item.source, item.author !== item.source && item.author, shortDate(item.published), plural(minutes[n], 'minute')])}${whole.html}` +
      `<p class="by">From <a href="${escAttr(item.link)}">${esc(hostOf(item.link))}</a></p>` });
  }
  const total = minutes.reduce((a, b) => a + b, 0);
  let front = masthead('The Tech Read', day, `${plural(picked.length, 'long piece')}, about ${plural(total, 'minute')}. Then it ends.`), section = '';
  if (picked.length < PIECES) front += `<p class="by">${esc(quietLine(picked.length))}</p>`;
  picked.forEach(({ item }, n) => {
    if (item.section !== section) front += `<p class="section">${esc(section = item.section)}</p>`;
    front += listed(n + 1, item.title, `${pieces[n].summary} ${item.source}, ${shortDate(item.published)}, ${plural(minutes[n], 'minute')}${item.votes >= 10 ? `, ${item.votes} votes on Hacker News` : ''}`);
  });
  return { title: `The Tech Read, ${writtenDate(day)}`, author: 'Read', ids: picked.map(p => p.item.id), pictures, pieces,
    chapters: [{ title: 'Front page', body: front }, ...chapters, theEnd('That is all of today’s tech paper.', 'The next one comes tomorrow.')] };
}

/* ------------------------------------------------------------------ editions */

/** One spelling for an address, so that an article is not in two editions of any kind. */
const linkKey = url => String(url).replace(/^https?:\/\/(?:www\.)?/i, '').replace(/[?#].*$/, '').replace(/\/$/, '').toLowerCase();

// Raised when an edition's contents change, so that the day's kept copy is made again.
const VERSIONS = { paper: 1, threads: 2, tech: 2 };
const MAKERS = { paper: makePaperEdition, threads: makeThreadsEdition, tech: makeTechEdition };
// A refreshed edition has files of its own, so the ones before it stay whole until it is complete.
const fileKey = (kind, { day, part, rev }) => `daily:${kind}:${day}${part ? `:${part}` : ''}${rev ? `:r${rev}` : ''}`;
const webKey = edition => `${fileKey('tech', edition)}:web`;
const filesOf = (kind, edition) => [fileKey(kind, edition), ...(kind === 'tech' ? [webKey(edition)] : [])];
const REFRESH_EVERY = 15 * 60_000;  // for each account; a refresh that failed does not count
const ORDER = Object.keys(PARTS);
const newestFirst = (a, b) => b.day.localeCompare(a.day) || ORDER.indexOf(b.part) - ORDER.indexOf(a.part);

// One at a time: this service has little memory, and two devices may ask for the same edition.
let making = Promise.resolve();
function inTurn(work) {
  const done = making.then(work);
  making = done.catch(() => {});
  return done;
}
/** The bytes of one edition, made now if this account does not have it yet. */
export const dailyEdition = (store, files, uid, wanted, deps) => inTurn(() => oneEdition(store, files, uid, wanted, deps));

async function storedPieces(files, uid, edition) {
  const kept = await files.read(uid, webKey(edition));
  if (!kept) return null;
  const chunks = [];
  for await (const chunk of kept.stream) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
const cleanLinks = links => Array.isArray(links) && links.length <= 20 && links.every(l => typeof l === 'string' && l.length <= 2000) ? new Set(links) : null;

/** The tech paper for the web app, which shows it with its own type and opens the pieces as articles.
 *  `have` is the `madeAt` of the copy a browser holds, answered with `same` when that is still the paper.
 *  `refresh: true` looks for newer pieces first and keeps the ones whose links are in `read`. */
export async function techForWeb(store, files, uid, { day, have, refresh, read }, deps) {
  const papers = async () => (await store.kindle(uid)).daily?.tech || [];
  const version = list => list.find(e => e.day === day)?.v || 1;
  let message;
  if (refresh !== undefined) {
    const links = refresh === true && cleanLinks(read);
    if (!links) return { error: 'This refresh was not understood. Reload the page and try again.' };
    try {
      const made = await inTurn(() => oneEdition(store, files, uid, { edition: 'tech', day }, deps, links));
      made.stream?.destroy();
      if (made.status !== 200) return { error: made.error };
      message = made.message;
    } catch (err) {
      console.error('tech refresh failed', err?.code || err?.name || 'error');
      return { error: 'Something went wrong on the server. Try again in a few minutes.' };
    }
  } else if (version(await papers()) !== VERSIONS.tech) {
    const made = await dailyEdition(store, files, uid, { edition: 'tech', day }, deps);
    made.stream?.destroy();
    if (made.status !== 200) return { error: made.error };
  }
  // Twice, because a refresh from another device can replace the files in between.
  for (let tries = 0; tries < 2; tries++) {
    const list = await papers(), edition = list.find(e => e.day === day);
    if (!edition) break;
    const madeAt = edition.made || 0;
    if (have !== undefined && have === madeAt && !refresh) return { day, madeAt, same: true };
    const pieces = await storedPieces(files, uid, edition);
    if (pieces) return { day, days: list.map(e => e.day), madeAt, pieces, ...(version(list) > 1 && pieces.length < PIECES && { quiet: true }), ...(message && { message }) };
  }
  return { error: 'This tech paper is no longer kept.' };
}

/** `read`, a set of links, asks for the day's tech paper to be made again around the pieces that were read. */
async function oneEdition(store, files, uid, { edition: kind, day, part }, { now = Date.now(), get = fetchText, getImage = fetchPublicImage } = {}, read = null) {
  if (!Object.hasOwn(MAKERS, kind)) return { status: 400, error: 'Unknown edition' };
  if (part !== undefined && (kind !== 'paper' || !Object.hasOwn(PARTS, part))) return { status: 400, error: 'Unknown edition' };
  const at = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T12:00:00Z`) : NaN;
  if (!Number.isFinite(at)) return { status: 400, error: 'Invalid day' };
  const state = await store.kindle(uid);
  const made = Array.isArray(state.daily?.[kind]) ? state.daily[kind] : [];
  const same = e => e.day === day && e.part === part;
  // Two days covers every time zone; older days can be read again but not made.
  const canMake = Math.abs(at - now) <= 2 * DAY;
  const had = made.find(e => same(e) && (!canMake || (e.v || 1) === VERSIONS[kind]));
  if (had && !(read && canMake)) {
    const kept = await files.read(uid, fileKey(kind, had));
    if (kept) return { status: 200, stream: kept.stream, size: kept.size };
  }
  if (!canMake) return { status: 404, error: 'There is no edition for that day. Check the date on the Kindle.' };
  let today;
  if (read && had) {
    if (made.some(e => e.day > day)) return { status: 400, error: 'Only the newest tech paper can be refreshed.' };
    const wait = (state.daily.refreshed || 0) + REFRESH_EVERY - now;
    if (wait > 0) return { status: 200, message: `Refreshed a few minutes ago. You can refresh again in ${plural(Math.ceil(wait / 60_000), 'minute')}.` };
    today = (await storedPieces(files, uid, had))?.map((piece, n) => ({ piece, id: had.ids[n], read: read.has(piece.link) }));
    if (today?.length >= PIECES && today.every(p => p.read)) return { status: 200, message: 'You have read all of today’s pieces. The next paper comes tomorrow.' };
  }
  let edition;
  try {
    const used = new Set(made.filter(e => !same(e)).flatMap(e => e.ids));
    const seen = new Set(Object.keys(MAKERS).filter(k => k !== kind)
      .flatMap(k => Array.isArray(state.daily?.[k]) ? state.daily[k] : []).flatMap(e => [...e.ids, ...(e.links || [])]).map(linkKey));
    edition = await MAKERS[kind]({ day, part, used, seen, news: state.news, now, get, getImage, today });
  } catch (err) {
    if (err instanceof EditionError) return { status: 503, error: err.message };
    throw err;
  }
  if (!edition) {
    await store.kindle(uid, s => ({ ...s, daily: { ...s.daily, refreshed: now } }));
    return { status: 200, message: 'Nothing newer yet.' };
  }
  const entry = { day, v: VERSIONS[kind], made: now, ...(today && { rev: now }), ...(part && { part }), ids: edition.ids, ...(edition.links && { links: edition.links }) };
  const body = editionEpub({ id: `urn:read:${fileKey(kind, { day, part })}`, title: edition.title, author: edition.author, chapters: edition.chapters, pictures: edition.pictures, modified: now });
  await files.write(uid, fileKey(kind, entry), body, 'application/epub+zip');
  if (edition.pieces) await files.write(uid, webKey(entry), Buffer.from(JSON.stringify(edition.pieces)), 'application/json');
  let dropped = [];
  await store.kindle(uid, s => {
    const list = s.daily?.[kind] || [], before = list.filter(same);
    // Another copy of this service refreshed the paper meanwhile: that one counts.
    if (today && before[0]?.rev !== had.rev) { dropped = [entry]; return s; }
    const all = [entry, ...list.filter(e => !same(e))].sort(newestFirst);
    const days = new Set([...new Set(all.map(e => e.day))].slice(0, KEPT));
    dropped = [...all.filter(e => !days.has(e.day)), ...before.filter(e => e.rev !== entry.rev)];
    return { ...s, daily: { ...s.daily, ...(today && { refreshed: now }), [kind]: all.filter(e => days.has(e.day)) } };
  });
  const old = dropped.flatMap(e => filesOf(kind, e));
  await Promise.all(old.map(key => files.remove(uid, key).catch(err => console.error('old edition not removed', err?.code || 'store_error'))));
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
