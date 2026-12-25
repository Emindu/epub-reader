import { countWords, minutesOf } from './paper';
import './paper.css';

export interface ArticleRow {
  id: string;
  key: string;            // the same on every device once the article has synced
  title: string;
  by: string;
  progress: number;
  finished: boolean;
  addedAt: number;
  lastRead: number;       // 0 when it was never opened
  here: boolean;          // its text is on this device
}
/** What the person did with an article in this list. Kept on this device. */
interface Choice { aside?: number; back?: number }

const WORDS_KEY = 'read.articles.words';
const CHOICE_KEY = 'read.articles.choices';
const REST_MS = 30 * 86400_000;
const SHOWN = 12;
const TIMES: [string, number][] = [['Any time', 0], ['5 minutes', 5], ['15 minutes', 15], ['30 minutes', 30]];

function load<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) as T : fallback; }
  catch { return fallback; }
}
function store(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch (error) { console.warn('Article list state could not be saved', error); }
}

/** An article counts as read when it was marked, or when its last page was reached. */
export const isRead = (a: ArticleRow) => a.finished || a.progress >= 0.995;
export function isResting(a: ArticleRow, choice: Choice = {}, now = Date.now()): boolean {
  const touched = Math.max(a.lastRead, a.addedAt, choice.back || 0);
  return (choice.aside || 0) > Math.max(a.lastRead, choice.back || 0) || touched < now - REST_MS;
}

export function initArticlesView(options: {
  list: () => ArticleRow[];
  text: (id: string) => Promise<string | null>;   // the stored Markdown, without downloading anything
  open: (id: string) => void;
  toKindle: (id: string) => Promise<boolean>;
  saveLink: () => void;
}): { render: () => void } {
  const main = document.querySelector<HTMLElement>('.library-main');
  const body = document.getElementById('articles-body');
  if (!main || !body) return { render: () => {} };
  const words = load<Record<string, number>>(WORDS_KEY, {});
  const choices = load<Record<string, Choice>>(CHOICE_KEY, {});
  const dropped = new Set<string>();     // just now: still shown in place, with Undo
  const queued = new Set<string>();
  let time = 0, more = false, resting = false, counting = false;

  const make = (tag: string, className = '', text = '') => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const press = (className: string, text: string, action: (b: HTMLButtonElement) => void, about = '') => {
    const b = make('button', className, text) as HTMLButtonElement;
    b.type = 'button';
    if (about) b.setAttribute('aria-label', `${text}: ${about}`);
    b.addEventListener('click', () => action(b));
    return b;
  };
  const choose = (a: ArticleRow, choice: Choice) => { choices[a.key] = choice; store(CHOICE_KEY, choices); };
  /** Minutes still to read. */
  const minutes = (a: ArticleRow) => minutesOf(Math.round((words[a.key] || 0) * (1 - a.progress)));

  async function countMissing(): Promise<void> {
    if (counting) return;
    counting = true;
    let changed = false;
    try {
      for (const a of options.list()) {
        if (words[a.key] || !a.here) continue;
        const text = await options.text(a.id).catch(() => null);
        if (!text) continue;
        words[a.key] = countWords(text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\]\([^)]*\)/g, ' ').replace(/https?:\/\/\S+/g, ' '));
        changed = true;
      }
    } finally { counting = false; }
    if (changed) { store(WORDS_KEY, words); render(); }
  }

  const heading = (text: string) => make('h2', 'articles-heading', text);
  const row = (a: ArticleRow, isResting = false) => {
    const off = dropped.has(a.key);
    const node = make('article', off ? 'article-row is-dropped' : 'article-row');
    const words = make('div', 'article-row-words');
    const title = make('h3', 'paper-title');
    title.append(press('paper-open', a.title, () => options.open(a.id)));
    words.append(title, make('p', 'paper-meta', off ? 'Moved to Resting' : a.by));
    const n = minutes(a);
    const length = make('span', 'article-row-time', n ? `${n} min${a.progress > 0.02 ? ' left' : ''}` : '');
    const actions = make('div', 'article-row-actions');
    if (isResting) actions.append(press('paper-link', 'Bring back', () => { choose(a, { back: Date.now() }); render(); }, a.title));
    else if (off) actions.append(press('paper-link', 'Undo', () => { dropped.delete(a.key); choose(a, { back: Date.now() }); render(); }, a.title));
    else {
      const sent = queued.has(a.key);
      const kindle = press('paper-link is-quiet', sent ? 'Queued' : 'To Kindle', async b => {
        b.disabled = true; b.textContent = 'Sending…';
        if (await options.toKindle(a.id)) queued.add(a.key);
        render();
      }, a.title);
      kindle.disabled = sent;
      actions.append(kindle, press('paper-link is-quiet', 'Drop', () => {
        dropped.add(a.key); choose(a, { aside: Date.now() }); render();
      }, a.title));
    }
    node.append(words, length, actions);
    return node;
  };

  function render(): void {
    if (main!.dataset.view !== 'articles') return;
    const focus = document.activeElement instanceof HTMLElement && body!.contains(document.activeElement)
      ? document.activeElement.getAttribute('aria-label') || document.activeElement.textContent : null;
    const everything = options.list();
    const unread = everything.filter(a => !isRead(a));
    const rested = unread.filter(a => isResting(a, choices[a.key]) && !dropped.has(a.key))
      .sort((a, b) => Math.max(b.lastRead, b.addedAt) - Math.max(a.lastRead, a.addedAt));
    const live = unread.filter(a => !rested.includes(a));
    const started = live.filter(a => a.progress >= 0.05 && !dropped.has(a.key)).sort((a, b) => b.progress - a.progress).slice(0, 3);
    const queue = live.filter(a => !started.includes(a)).sort((a, b) => b.addedAt - a.addedAt);

    body!.replaceChildren();
    if (!everything.length) {
      body!.append(make('p', 'news-empty', 'No articles yet. Save a link, paste an article, or keep a story from the paper.'));
      return;
    }
    if (started.length) {
      const section = make('section', 'articles-section'), cards = make('div', 'articles-cards');
      for (const a of started) {
        const card = make('article', 'article-card'), title = make('h3', 'paper-title', a.title);
        const pct = Math.round(a.progress * 100), n = minutes(a);
        const progress = make('div', 'article-progress'), track = make('div', 'article-track'), fill = make('div');
        fill.style.width = `${pct}%`; track.setAttribute('aria-hidden', 'true'); track.append(fill);
        progress.append(track, make('span', '', n ? `${n} min left` : `${pct}%`));
        card.append(title, make('p', 'paper-meta', a.by), progress, press('paper-link', 'Continue', () => options.open(a.id), a.title));
        cards.append(card);
      }
      section.append(heading('Pick up where you left off'), cards);
      body!.append(section);
    }

    const section = make('section', 'articles-section');
    const head = make('div', 'articles-time'), picks = make('div', 'articles-times');
    picks.setAttribute('role', 'group'); picks.setAttribute('aria-label', 'Time you have');
    for (const [label, limit] of TIMES) {
      const b = press('library-action-btn', label, () => { time = limit; more = false; render(); });
      b.setAttribute('aria-pressed', String(time === limit));
      picks.append(b);
    }
    head.append(heading('I have'), picks);
    section.append(head);
    const fits = time ? queue.filter(a => (minutes(a) || Infinity) <= time) : queue;
    const rows = make('div', 'articles-rows');
    rows.append(...fits.slice(0, more ? fits.length : SHOWN).map(a => row(a)));
    section.append(rows);
    if (!fits.length) section.append(make('p', 'news-empty', time ? 'Nothing here is that short.' : 'Nothing else is waiting.'));
    if (!more && fits.length > SHOWN) section.append(press('paper-link', `Show ${fits.length - SHOWN} more`, () => { more = true; render(); }));
    const unknown = time ? queue.filter(a => !words[a.key]).length : 0;
    if (unknown) section.append(make('p', 'paper-meta', `${unknown} ${unknown === 1 ? 'article is' : 'articles are'} not on this device yet, so the length is not known. Opening one downloads it.`));
    body!.append(section);

    if (rested.length) {
      const box = make('section', 'articles-resting'), top = make('div', 'articles-resting-head'), about = make('div');
      about.append(make('h2', '', `Resting (${rested.length})`), make('p', 'paper-meta', 'Articles you dropped or have not touched for 30 days. Nothing is deleted.'));
      const toggle = press('paper-link', resting ? 'Hide them' : 'Look through them', () => { resting = !resting; render(); });
      toggle.setAttribute('aria-expanded', String(resting));
      top.append(about, toggle); box.append(top);
      if (resting) box.append(...rested.map(a => row(a, true)));
      body!.append(box);
    }
    const read = everything.length - unread.length;
    if (read) body!.append(make('p', 'paper-meta', `${read} finished ${read === 1 ? 'article is' : 'articles are'} in the Library.`));
    if (focus) [...body!.querySelectorAll<HTMLElement>('button')].find(b => (b.getAttribute('aria-label') || b.textContent) === focus)?.focus({ preventScroll: true });
    void countMissing();
  }

  document.querySelector<HTMLButtonElement>('[data-library-nav="articles"]')?.addEventListener('click', event => {
    main.dataset.view = 'articles';
    document.querySelectorAll('.sidebar-nav-item[data-library-nav]').forEach(b => b.classList.toggle('active', b === event.currentTarget));
    dropped.clear(); more = false; resting = false;
    render();
    main.scrollTo({ top: 0 });
  });
  document.getElementById('articles-save')?.addEventListener('click', options.saveLink);
  return { render };
}
