/* The daily paper: a short, fixed set of stories picked from the news feeds by
   plain rules. Nothing here touches the page or the network, so the rules can be
   tested on their own (scripts/test-news-paper.mjs). */
import type { NewsFeed, NewsItem } from '../../src/news';

export const STORY_COUNT = 8;
const PER_SOURCE = 3;
const PER_SECTION = 3;
const HOUR = 3600_000;
/** The paper changes at 4 AM, so reading past midnight still shows the same one. */
const DAY_STARTS = 4 * HOUR;

export interface PaperStory extends NewsItem {
  source: string;
  section: string;
  also: string[];         // other sources that carried the same event
}
export interface LongRead {
  title: string;
  by: string;
  text: string;
  minutes?: number;
  item?: NewsItem;        // from the My Reading feed
  libraryId?: string;     // or an unread article already saved in Read
}
export interface Quote { text: string; by: string; own?: boolean }   // own: the reader highlighted it
export interface Paper {
  day: string;            // YYYY-MM-DD
  madeAt: number;
  lead: PaperStory;
  stories: PaperStory[];  // everything but the lead, in section order
  long?: LongRead;
  quote?: Quote;          // for the back page
}

const pad = (n: number) => String(n).padStart(2, '0');
export function paperDay(now = Date.now()): string {
  const d = new Date(now - DAY_STARTS);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/** Noon on the paper's day, for writing its date. */
export const dayDate = (day: string) => new Date(`${day}T12:00:00`);

const SECTIONS: Record<string, string> = {
  'Sri Lanka News': 'Sri Lanka',
  Business: 'Economy',
  'Economy & Finance': 'Economy',
  'Tech & AI': 'Tech and AI',
  'Civic & Perspectives': 'Perspectives',
};
const SECTION_ORDER = ['Sri Lanka', 'Economy', 'Tech and AI', 'Perspectives'];
const LONG_READS = 'My Reading';
const NOT_NEWS = new Set([LONG_READS, 'Trending']);

const categoryOf = (feed: NewsFeed) => feed.category || 'My feeds';
const sectionOf = (feed: NewsFeed) => SECTIONS[categoryOf(feed)] || categoryOf(feed);

/* ---------------------------------------------------------------- same event */

const COMMON = new Set(('a an the and or of in on at to for from by with as is are be was were it its this that these those over ' +
  'after before amid into out up down off not no new says say said will has have had his her their he she they who what how why when ' +
  'sri lanka lankan lankas rs usd us pct percent mn bn million billion today').split(' '));

/** The words of a headline that say what it is about, roughly stemmed. */
export function headlineWords(title: string): Set<string> {
  const text = title.toLowerCase().replace(/[’']s\b/g, '').replace(/\bpm\b/g, 'prime minister');
  const words = text.match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  return new Set(words.filter(w => !COMMON.has(w) && (w.length > 1 || /\d/.test(w)))
    .map(w => /^[a-z]{5,}$/.test(w) ? w.replace(/(?:ing|ed|es|s)$/, '') : w));
}

export function sameEvent(a: Set<string>, b: Set<string>): boolean {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  const part = shared / Math.max(1, Math.min(a.size, b.size));
  return (shared >= 4 && part >= 0.4) || (shared >= 3 && part >= 0.6);
}

interface Candidate { item: NewsItem; feed: NewsFeed; words: Set<string>; at: number }

function joinEvents(list: Candidate[]): Candidate[][] {
  const groups: Candidate[][] = [];
  for (const c of list) {
    const hits = groups.filter(g => g.some(o => sameEvent(o.words, c.words)));
    if (!hits.length) { groups.push([c]); continue; }
    hits[0].push(c);
    for (const extra of hits.slice(1)) {
      hits[0].push(...extra);
      groups.splice(groups.indexOf(extra), 1);
    }
  }
  return groups;
}

/* ------------------------------------------------------------------- picking */

export interface PaperInput {
  items: NewsItem[];
  feeds: NewsFeed[];                    // the ones switched on
  used?: Set<string>;                   // ids that were in an earlier paper
  read?: Set<string>;
  saved?: LongRead | null;              // an unread article to fall back on for the long read
  now?: number;
  count?: number;                       // stories in the paper; the Kindle's three a day are shorter
  keep?: PaperStory[];                  // already in the paper and read, when it is refreshed
  keepLead?: boolean;                   // the first of them is the top story and stays so
}

export function makePaper({ items, feeds, used = new Set(), read = new Set(), saved, now = Date.now(), count: size = STORY_COUNT, keep = [], keepLead = false }: PaperInput): Paper | null {
  const feedOf = new Map(feeds.map(f => [f.id, f]));
  // Some feeds give no date, or one slightly in the future.
  const timeOf = (i: NewsItem) => Math.min(i.published || i.fetchedAt, now);
  const pool: Candidate[] = [];
  for (const item of items) {
    const feed = feedOf.get(item.feedId);
    if (feed && !NOT_NEWS.has(categoryOf(feed)) && !used.has(item.id) && !keep.some(s => s.id === item.id)) {
      pool.push({ item, feed, words: headlineWords(item.title), at: timeOf(item) });
    }
  }
  pool.sort((a, b) => b.at - a.at);
  const told = keep.map(s => headlineWords(s.title));       // an event that a kept story already covers
  const within = (hours: number) => joinEvents(pool.filter(c => c.at >= now - hours * HOUR))
    .filter(g => !g.some(c => told.some(words => sameEvent(words, c.words))));

  const picked: PaperStory[] = [...keep];
  const perSource = new Map<string, number>(), perSection = new Map<string, number>();
  const count = (m: Map<string, number>, k: string) => m.get(k) || 0;
  for (const s of keep) {
    perSource.set(s.feedId, count(perSource, s.feedId) + 1);
    perSection.set(s.section, count(perSection, s.section) + 1);
  }
  let left = new Set(within(24));
  const pick = (sectionCap: number) => {
    while (picked.length < size) {
      let best: { group: Candidate[]; c: Candidate; score: number } | null = null;
      for (const group of left) {
        const sources = new Set(group.map(c => c.feed.id)).size;
        for (const c of group) {
          const fromSource = count(perSource, c.feed.id), inSection = count(perSection, sectionOf(c.feed));
          if (fromSource >= PER_SOURCE || inSection >= sectionCap) continue;
          // More sources first; then fresh stories with a summary, spread over sources and sections.
          const score = (sources - 1) * 3 + (c.item.summary.length > 60 ? 0.5 : 0) - Math.max(0, now - c.at) / (48 * HOUR) -
            fromSource * 0.7 - inSection * 0.5;
          if (!best || score > best.score) best = { group, c, score };
        }
      }
      if (!best) return;
      const { group, c } = best;
      left.delete(group);
      perSource.set(c.feed.id, count(perSource, c.feed.id) + 1);
      perSection.set(sectionOf(c.feed), count(perSection, sectionOf(c.feed)) + 1);
      picked.push({ ...c.item, source: sourceName(c.feed), section: sectionOf(c.feed),
        also: [...new Set(group.filter(o => o.feed.id !== c.feed.id).map(o => sourceName(o.feed)))] });
    }
  };
  pick(PER_SECTION);
  if (picked.length < size) {   // yesterday's stories from other sections, before more of the same
    const ids = new Set(picked.map(s => s.id));
    left = new Set(within(48).filter(g => !g.some(c => ids.has(c.item.id))));
    pick(PER_SECTION);
  }
  pick(size);      // too few sections switched on to fill the page
  if (!picked.length) return null;

  const lead = (!keepLead && picked[keep.length]) || picked[0], rest = picked.filter(s => s !== lead);
  const place = (s: PaperStory) => { const i = SECTION_ORDER.indexOf(s.section); return i < 0 ? SECTION_ORDER.length : i; };
  rest.sort((a, b) => place(a) - place(b) || a.section.localeCompare(b.section));

  const fresh = items.filter(i => {
    const feed = feedOf.get(i.feedId);
    return feed && categoryOf(feed) === LONG_READS && !used.has(i.id) && !read.has(i.id) && timeOf(i) >= now - 30 * 24 * HOUR;
  }).sort((a, b) => timeOf(b) - timeOf(a))[0];
  const long: LongRead | undefined = fresh
    ? { title: fresh.title, by: fresh.author || LONG_READS, text: fresh.summary, minutes: minutesOf(countWords(fresh.html?.replace(/<[^>]*>/g, ' ') || '')), item: fresh }
    : saved || undefined;
  return { day: paperDay(now), madeAt: now, lead, stories: rest, long };
}

export const sourceName = (feed: NewsFeed) => feed.name.replace(/ \(Sinhala\)$/, '');
export const countWords = (text: string) => (text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}’'-]*/gu) || []).length;
/** Reading time at the pace the article page uses; undefined when the length is unknown. */
export const minutesOf = (words: number) => words ? Math.max(1, Math.ceil(words / 225)) : undefined;
export const paperStories = (paper: Paper) => [paper.lead, ...paper.stories];
