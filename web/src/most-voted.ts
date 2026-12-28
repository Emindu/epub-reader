// The most voted articles of the day on Hacker News, under the long pieces of The Tech Read.
// Never more than 20, so the page still ends. Asked for straight from the browser; no account
// is needed, and nothing about the reader is sent.
import { timeAgo, type NewsItem } from '../../src/news';
import { dayDate, paperDay } from './paper';

export const SHOWN = 20, MORE_THAN = 50;      // articles, and the votes each must have passed
interface Post { id: string; title: string; link: string; votes: number; comments: number; posted: number }
interface List { day: string; at: number; posts: Post[] }

const KEY = 'read.news.voted';
const DAY = 86400_000, HOUR = 3600_000;
const KEPT = 14;
const SPARE = 6;              // for the ones the paper already has as long pieces
// Videos, code, short posts and paid sites do not open as articles.
const NOT_ARTICLES = /(^|\.)(github\.com|youtube\.com|youtu\.be|vimeo\.com|x\.com|twitter\.com|reddit\.com|nytimes\.com|wsj\.com|bloomberg\.com|ft\.com|economist\.com)$/;
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
const linkKey = (url: string) => url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/#.*$/, '').replace(/\/$/, '').toLowerCase();

/** The best articles among what Hacker News search sent, most votes first. */
export function bestPosts(hits: unknown): Post[] {
  const seen = new Set<string>(), posts: Post[] = [];
  const list = (Array.isArray(hits) ? hits : []) as { objectID?: string; title?: string; url?: string; points?: number; num_comments?: number; created_at_i?: number }[];
  for (const h of [...list].sort((a, b) => (b.points || 0) - (a.points || 0))) {
    const link = h.url || '', key = linkKey(link);
    if (!h.title || !(Number(h.points) > MORE_THAN) || !/^https?:\/\//i.test(link) || !/^\d+$/.test(h.objectID || '')) continue;
    if (NOT_ARTICLES.test(hostOf(link)) || /\.pdf(?:$|[?#])/i.test(link) || seen.has(key)) continue;
    seen.add(key);
    posts.push({ id: h.objectID!, title: h.title, link, votes: Number(h.points), comments: Number(h.num_comments) || 0, posted: (Number(h.created_at_i) || 0) * 1000 });
    if (posts.length === SHOWN + SPARE) break;
  }
  return posts;
}

async function fetchDay(day: string): Promise<List> {
  const now = Date.now();
  // Today is the last 24 hours; an earlier paper's day runs from 4 AM to 4 AM.
  const start = dayDate(day).setHours(4, 0, 0, 0);
  const [from, to] = day === paperDay() ? [now - DAY, now] : [start, start + DAY];
  const filters = `created_at_i>${Math.floor(from / 1000)},created_at_i<=${Math.floor(to / 1000)},points>${MORE_THAN}`;
  const answer = await fetch('https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=200&attributesToRetrieve=title,url,points,num_comments,created_at_i' +
    `&attributesToHighlight=&numericFilters=${encodeURIComponent(filters)}`, { referrerPolicy: 'no-referrer', credentials: 'omit', signal: AbortSignal.timeout(15_000) });
  if (!answer.ok) throw new Error(`Hacker News answered ${answer.status}`);
  return { day, at: now, posts: bestPosts((await answer.json()).hits) };
}

function stored(): List[] {
  try { const lists = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(lists) ? lists : []; } catch { return []; }
}

export function initMostVoted(options: {
  open: (item: NewsItem) => void;
  isRead: (id: string) => boolean;
  keepButton: (item: NewsItem) => HTMLElement;
}): { node: HTMLElement; show: (day: string, without: string[]) => void; refresh: () => Promise<void> } {
  const node = document.createElement('section');
  node.className = 'voted'; node.setAttribute('aria-labelledby', 'voted-title');
  let lists = stored(), day = '', without: string[] = [];
  const loading = new Set<string>(), failed = new Set<string>();

  const make = (tag: string, className = '', text = '') => {
    const made = document.createElement(tag);
    if (className) made.className = className;
    if (text) made.textContent = text;
    return made;
  };
  const press = (className: string, text: string, action: () => void) => {
    const b = make('button', className, text) as HTMLButtonElement;
    b.type = 'button'; b.addEventListener('click', action);
    return b;
  };
  const row = (post: Post) => {
    const item: NewsItem = { id: post.link, feedId: 'tech', title: post.title, link: post.link, summary: '', published: post.posted, fetchedAt: Date.now() };
    const done = options.isRead(item.id), line = make('li', `voted-row${done ? ' is-read' : ''}`);
    const votes = make('p', 'voted-votes'), title = make('h3', 'paper-title'), foot = make('div', 'voted-foot');
    votes.append(make('strong', '', String(post.votes)), ' votes');
    title.append(press('paper-open', post.title, () => { options.open(item); render(); }));
    const talk = make('a', 'paper-link', `${post.comments} ${post.comments === 1 ? 'comment' : 'comments'}`) as HTMLAnchorElement;
    talk.href = `https://news.ycombinator.com/item?id=${post.id}`; talk.target = '_blank'; talk.rel = 'noopener noreferrer';
    talk.setAttribute('aria-label', `${talk.textContent} on Hacker News: ${post.title}`);
    foot.append(make('p', 'paper-meta', `${done ? 'Read. ' : ''}${hostOf(post.link)}, ${timeAgo(post.posted)}`), talk, options.keepButton(item));
    line.append(votes, title, foot);
    return line;
  };

  function render(): void {
    const list = lists.find(l => l.day === day), skip = new Set(without.map(linkKey));
    const posts = list?.posts.filter(p => !skip.has(linkKey(p.link))).slice(0, SHOWN) || [];
    const head = make('header', 'voted-head'), title = make('h2', 'paper-title', day === paperDay() ? 'Most voted today' : 'Most voted that day');
    title.id = 'voted-title';
    head.append(title);
    if (posts.length) head.append(make('p', 'paper-meta', `${posts.length === 1 ? 'The one article' : `The top ${posts.length} articles`} on Hacker News with more than ${MORE_THAN} votes`));
    node.replaceChildren(head);
    if (posts.length) { const rows = make('ol', 'voted-list'); rows.append(...posts.map(row)); node.append(rows); }
    else if (loading.has(day)) node.append(make('p', 'paper-meta', 'Getting the most voted articles…'));
    else if (failed.has(day)) node.append(make('p', 'paper-meta', 'The most voted articles could not be fetched.'), press('paper-link', 'Try again', () => { void load(day); }));
    else if (list) node.append(make('p', 'paper-meta', `No article has passed ${MORE_THAN} votes yet.`));
  }

  async function load(wanted: string): Promise<void> {
    if (loading.has(wanted)) return;
    loading.add(wanted); failed.delete(wanted);
    if (wanted === day) render();
    try {
      const got = await fetchDay(wanted);
      lists = [got, ...lists.filter(l => l.day !== wanted)].sort((a, b) => b.day.localeCompare(a.day)).slice(0, KEPT);
      try { localStorage.setItem(KEY, JSON.stringify(lists)); } catch (error) { console.warn('The most voted list could not be kept', error); }
    } catch (error) { failed.add(wanted); console.warn('The most voted list could not be fetched', error); }    // a kept list stays on screen
    loading.delete(wanted);
    if (wanted === day) render();
  }

  return {
    node,
    show(wanted, links) {
      const opened = wanted !== day || !node.isConnected;
      day = wanted; without = links;
      const list = lists.find(l => l.day === day);
      // Votes keep coming all day, so today's list is counted again after an hour.
      if (opened && !failed.has(day) && (!list || (day === paperDay() && Date.now() - list.at > HOUR))) void load(day);
      render();
    },
    refresh: () => load(paperDay()),
  };
}
