import { CATEGORY_ORDER, DEFAULT_FEEDS, parseFeed, timeAgo, type NewsFeed, type NewsItem } from '../../src/news';
import { dayDate, makePaper, paperDay, paperStories, sourceName, type LongRead, type Paper, type PaperStory, type Quote } from './paper';
import { initTechRead, type TechPaper, type TechWanted } from './tech-read';
import { freshRow, plainReason } from './fresh-row';
import { pickQuote, puzzleNode, quoteNode } from './back-page';
import './paper.css';

const ITEMS_KEY = 'read.news.items';
const READ_KEY = 'read.news.read';
const CUSTOM_KEY = 'read.news.custom';
const OFF_KEY = 'read.news.off';
const FETCHED_KEY = 'read.news.fetched';
const PAPERS_KEY = 'read.news.papers';
const SHARED_KEY = 'read.news.shared';
const OFF_AT_FIRST = ['elakiri'];
const PAPERS_KEPT = 14;
const STALE_MS = 20 * 60 * 1000;
const PER_FEED = 40;
const READ_CAP = 2000;

function load<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) as T : fallback; }
  catch { return fallback; }
}

export function initNewsView(options: {
  fetchFeed: (url: string) => Promise<string>;
  openArticle: (item: NewsItem) => Promise<void>;
  /** Save a story to Articles without opening it. */
  keepArticle: (item: NewsItem) => Promise<void>;
  isKept: (item: NewsItem) => boolean;
  /** An unread saved article, for days when My Reading has nothing new. */
  savedLongRead: () => LongRead | null;
  openSaved: (libraryId: string) => void;
  /** The reader's own highlights, for the back page. */
  highlights: () => Quote[];
  /** Full story text that feeds ship, kept with its paper so a story opens the same all day. */
  saveBodies: (day: string, bodies: Record<string, string>) => Promise<void>;
  loadBodies: (day: string) => Promise<Record<string, string>>;
  dropBodies: (day: string) => Promise<void>;
  /** The signed-in account, and telling its Kindle's paper which sources are chosen. */
  account: () => string | undefined;
  shareChoices: (off: string[], custom: NewsFeed[]) => Promise<unknown>;
  /** The Tech Read, made by the sync server and kept on this device. */
  techPaper: (day: string, wanted?: TechWanted) => Promise<TechPaper>;
  saveTech: (name: string, paper: TechPaper) => Promise<void>;
  savedTech: (name: string) => Promise<TechPaper | null>;
  dropTech: (name: string) => Promise<void>;
  /** A web page's HTML, for the start of an article that no feed describes. */
  pageHtml: (url: string) => Promise<string>;
  signIn: () => void;
}): void {
  let items = load<NewsItem[]>(ITEMS_KEY, []);
  const read = new Set(load<string[]>(READ_KEY, []));
  let custom = load<NewsFeed[]>(CUSTOM_KEY, []);
  const off = new Set(load<string[]>(OFF_KEY, OFF_AT_FIRST));
  let fetchedAt = load<number>(FETCHED_KEY, 0);
  let category = 'all';
  let source = 'all';
  let refreshing = false;
  let running: Promise<boolean> | null = null;    // the fetch under way
  let renewing = false, told = '';                // today's paper is being refreshed, and what that found
  let papers = load<Paper[]>(PAPERS_KEY, []);
  let shownDay = '';            // an earlier paper being looked at; '' = the latest
  let page = 0;                 // the story on screen on a phone
  let problem = '';             // why today's paper could not be made
  let showAll = false;
  const errors: Record<string, string> = {};
  const allFeeds = () => [...DEFAULT_FEEDS, ...custom];
  const activeFeeds = () => allFeeds().filter(f => !off.has(f.id));
  const feedOf = (id: string) => allFeeds().find(f => f.id === id);
  const categoryOf = (feed: NewsFeed) => feed.category || 'My feeds';
  const categoryList = () => {
    const extra = [...new Set(allFeeds().map(categoryOf))].filter(c => !CATEGORY_ORDER.includes(c) && c !== 'My feeds').sort();
    return [...CATEGORY_ORDER, ...extra, 'My feeds'];
  };
  const categories = () => {
    const present = new Set(activeFeeds().map(categoryOf));
    return categoryList().filter(c => present.has(c));
  };
  const sortKey = (item: NewsItem) => item.published || item.fetchedAt;
  const withoutBody = <T extends NewsItem>({ html: _html, ...item }: T) => item;
  const storedPaper = (p: Paper) => ({ ...p, lead: withoutBody(p.lead), stories: p.stories.map(withoutBody),
    long: p.long && { ...p.long, item: p.long.item && withoutBody(p.long.item) } });
  const persist = () => {
    try {
      localStorage.setItem(ITEMS_KEY, JSON.stringify(items.map(({ html: _html, ...item }) => item)));
      localStorage.setItem(READ_KEY, JSON.stringify([...read].slice(-READ_CAP)));
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom));
      localStorage.setItem(OFF_KEY, JSON.stringify([...off]));
      localStorage.setItem(FETCHED_KEY, JSON.stringify(fetchedAt));
      localStorage.setItem(PAPERS_KEY, JSON.stringify(papers.map(storedPaper)));
    } catch (error) { console.warn('News state could not be saved', error); }
    void shareChoices();
  };
  let sharing = false;
  async function shareChoices(): Promise<void> {
    const account = options.account();
    if (!account || sharing) return;
    const choices = JSON.stringify([account, [...off], custom]), shared = localStorage.getItem(SHARED_KEY);
    // A browser where nothing was ever chosen must not undo what another one chose.
    if (choices === shared || (!shared && !custom.length && [...off].join() === OFF_AT_FIRST.join())) return;
    sharing = true;
    try { await options.shareChoices([...off], custom); localStorage.setItem(SHARED_KEY, choices); }
    catch (error) { console.warn('News sources were not shared with the Kindle', error); return; }
    finally { sharing = false; }
    void shareChoices();       // a change made while this one was being sent
  }
  const unreadCount = (feedId?: string, cat?: string) => {
    const feeds = activeFeeds().filter(f => !cat || categoryOf(f) === cat);
    const ids = new Set(feeds.map(f => f.id));
    return items.filter(i => ids.has(i.feedId) && (!feedId || i.feedId === feedId) && !read.has(i.id)).length;
  };
  const main = document.querySelector<HTMLElement>('.library-main');
  const view = document.getElementById('news-view');
  const list = document.getElementById('news-list');
  const chips = document.getElementById('news-chips');
  const status = document.getElementById('news-status');
  const sourcePanel = document.getElementById('news-sources');
  const sourceList = document.getElementById('news-source-list');
  const addForm = document.getElementById('news-add-form') as HTMLFormElement | null;
  const addInput = document.getElementById('news-add-input') as HTMLInputElement | null;
  const addStatus = document.getElementById('news-add-status');
  const sheet = document.getElementById('news-paper');
  const earlier = document.getElementById('news-earlier') as HTMLSelectElement | null;
  const all = document.getElementById('news-all');
  if (!main || !view || !list || !chips || !status || !sourcePanel || !sourceList || !addForm || !addInput || !addStatus ||
    !sheet || !earlier || !all) return;
  const phone = matchMedia('(max-width: 620px)');

  const setView = (open: boolean) => {
    if (open) main.dataset.view = 'news';
    else if (main.dataset.view === 'news') delete main.dataset.view;
    view.hidden = !open;
    document.querySelectorAll<HTMLButtonElement>('.sidebar-nav-item[data-library-nav]').forEach(b => b.classList.toggle('active', b.dataset.libraryNav === (open ? 'news' : 'library')));
    if (open) { shownDay = ''; showAll = false; if (!renewing) told = ''; render(); void shareChoices(); void refresh(!today()); main.scrollTo({ top: 0 }); }
  };
  const renderStatus = () => {
    const failed = Object.keys(errors).length;
    status.textContent = refreshing ? 'Refreshing…' : `${fetchedAt ? `Updated ${timeAgo(fetchedAt)}` : 'Not refreshed yet'}${unreadCount() ? ` · ${unreadCount()} unread` : ''}${failed ? ` · ${failed} source${failed === 1 ? '' : 's'} unavailable` : ''}`;
    const refresh = document.getElementById('news-refresh-btn') as HTMLButtonElement | null;
    if (refresh) { refresh.disabled = refreshing; refresh.classList.toggle('busy', refreshing); }
  };

  /* ------------------------------------------------------------- the paper */
  const today = () => papers.find(p => p.day === paperDay());
  const shown = () => papers.find(p => p.day === shownDay) || today() || papers[0];
  const make = (tag: string, className = '', text = '') => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const press = (className: string, text: string, action: () => void) => {
    const b = make('button', className, text) as HTMLButtonElement;
    b.type = 'button'; b.addEventListener('click', action);
    return b;
  };
  const weekday = (day: string) => dayDate(day).toLocaleDateString(undefined, { weekday: 'long' });
  const markRead = (id: string) => { read.add(id); persist(); };

  const quoteOf = (paper: Paper): Quote => {
    if (!paper.quote) {
      paper.quote = pickQuote(paper.day, options.highlights(), new Set(papers.flatMap(p => p.quote ? [p.quote.text] : [])));
      persist();
    }
    return paper.quote;
  };
  // One puzzle at a time, kept while the page is drawn again so a half-done one is not disturbed.
  let puzzle: { day: string; node: HTMLElement } | null = null;
  const puzzleOf = (paper: Paper) => {
    if (puzzle?.day !== paper.day) puzzle = { day: paper.day, node: puzzleNode(paper, () => papers.map(p => p.day)) };
    return puzzle!.node;
  };

  /** A story as it is opened: with its full text when the feed shipped one. */
  const opened = async (paper: Paper, item: NewsItem): Promise<NewsItem> =>
    item.html ? item : { ...item, html: (await options.loadBodies(paper.day).catch((): Record<string, string> => ({})))[item.id] };
  const openStory = async (paper: Paper, item: NewsItem) => {
    markRead(item.id); render();
    await options.openArticle(await opened(paper, item));
  };
  const openLong = (paper: Paper) => {
    if (paper.long?.item) void openStory(paper, paper.long.item);
    else if (paper.long?.libraryId) options.openSaved(paper.long.libraryId);
  };
  const keepButton = (paper: Paper | null, item: NewsItem, className = 'paper-link') => {
    const say = (text: string) => { b.textContent = text; b.setAttribute('aria-label', `${text}: ${item.title}`); };
    const settle = () => { const kept = options.isKept(item); b.disabled = kept; say(kept ? 'Kept in Articles' : 'Keep in Articles'); };
    const b = press(className, '', async () => {
      b.disabled = true; say('Saving…');
      await options.keepArticle(paper ? await opened(paper, item) : item);
      settle();
    });
    settle();
    return b;
  };
  const sourceLine = (s: PaperStory) => `${read.has(s.id) ? 'Read. ' : ''}${s.source}${s.also.length ? `, also in ${s.also.join(' and ')}` : ''}, ${timeAgo(sortKey(s))}`;
  const longLine = (long: LongRead) => `${long.item && read.has(long.item.id) ? 'Read. ' : ''}${long.by}${long.minutes ? `, ${long.minutes} min` : ''}`;
  const storyNode = (paper: Paper, s: PaperStory, lead = false) => {
    const node = make('article', `paper-story${lead ? ' is-lead' : ''}${read.has(s.id) ? ' is-read' : ''}`);
    node.lang = feedOf(s.feedId)?.lang || 'en';
    const title = make(lead ? 'h2' : 'h4', 'paper-title');
    title.append(press('paper-open', s.title, () => { void openStory(paper, s); }));
    node.append(title);
    if (s.summary) node.append(make('p', 'paper-text', s.summary));
    node.append(make('p', 'paper-meta', sourceLine(s)), keepButton(paper, s));
    return node;
  };
  const allButton = () => {
    const b = press('paper-link', showAll ? 'Hide the other headlines' : 'See what was left out', () => {
      showAll = !showAll; render();
      if (showAll) { void refresh(false); all.scrollIntoView({ block: 'start' }); }
    });
    b.setAttribute('aria-expanded', String(showAll)); b.setAttribute('aria-controls', 'news-all');
    return b;
  };
  const endWords = (paper: Paper): [string, string] => {
    if (paper.day !== paperDay()) return [`That was ${weekday(paper.day)}’s paper`, ''];
    const ids = [...paperStories(paper).map(s => s.id), ...(paper.long?.item ? [paper.long.item.id] : [])];
    return [ids.every(id => read.has(id)) ? 'You have read the whole paper' : 'That is the paper for today', 'The next one arrives tomorrow morning.'];
  };

  const renderPhone = (paper: Paper) => {
    const cards: { section: string; title: string; text: string; meta: string; item?: NewsItem; open: () => void }[] =
      paperStories(paper).map((s, i) => ({ section: i ? s.section : 'Top story', title: s.title, text: s.summary, meta: sourceLine(s), item: s, open: () => { void openStory(paper, s); } }));
    const long = paper.long;
    if (long) cards.push({ section: 'One long read', title: long.title, text: long.text, meta: longLine(long), item: long.item, open: () => openLong(paper) });
    page = Math.min(page, cards.length);
    const done = page === cards.length;
    const box = make('div', 'paper-phone');
    const bars = make('div', 'paper-bars'); bars.setAttribute('aria-hidden', 'true');
    cards.forEach((_, i) => bars.append(make('span', i <= page ? 'on' : '')));
    const head = make('div', 'paper-phone-head');
    head.append(make('p', 'paper-count', done ? 'Finished' : `${page + 1} of ${cards.length}`), allButton());
    box.append(bars, head);
    const body = make('div', 'paper-card');
    if (done) {
      const [title, text] = endWords(paper);
      body.append(make('h2', 'paper-title', title));
      if (text) body.append(make('p', 'paper-text', text));
      body.classList.add('is-back');
      body.append(quoteNode(quoteOf(paper)), puzzleOf(paper));
    } else {
      const c = cards[page];
      if (c.item) body.lang = feedOf(c.item.feedId)?.lang || 'en';
      body.append(make('p', 'paper-section', c.section), make('h2', 'paper-title', c.title));
      if (c.text) body.append(make('p', 'paper-text', c.text));
      body.append(make('p', 'paper-meta', c.meta));
    }
    box.append(body);
    const go = (to: number) => {
      page = to; renderPaper(); main.scrollTo({ top: 0 });
      const title = sheet.querySelector<HTMLElement>('.paper-title');   // so a screen reader reads the new story
      if (title) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
    };
    if (!done) {
      const c = cards[page], row = make('div', 'paper-buttons');
      row.append(press('library-action-btn', 'Read in full', c.open));
      if (c.item) row.append(keepButton(paper, c.item, 'library-action-btn'));
      box.append(row);
    }
    const nav = make('div', 'paper-buttons');
    const back = press('library-action-btn', 'Back', () => go(page - 1)); back.disabled = page === 0;
    nav.append(back, done ? press('pill-btn', 'Start again', () => go(0))
      : press('pill-btn', page === cards.length - 1 ? 'Finish' : 'Next', () => go(page + 1)));
    box.append(nav);
    sheet.append(box);
  };

  const renderWide = (paper: Paper) => {
    const top = make('div', 'paper-top');
    top.append(storyNode(paper, paper.lead, true));
    if (paper.long) {
      const long = paper.long;
      const node = make('article', `paper-long${long.item && read.has(long.item.id) ? ' is-read' : ''}`);
      const title = make('h3', 'paper-title');
      title.append(press('paper-open', long.title, () => openLong(paper)));
      node.append(make('p', 'paper-section', 'One long read'), title);
      if (long.text) node.append(make('p', 'paper-text', long.text));
      node.append(make('p', 'paper-meta', longLine(long)));
      if (long.item) node.append(keepButton(paper, long.item));
      top.append(node);
    }
    // Sections run on from column to column, as in print.
    const columns = make('div', 'paper-columns');
    for (const name of new Set(paper.stories.map(s => s.section))) {
      const [first, ...rest] = paper.stories.filter(s => s.section === name).map(s => storyNode(paper, s));
      const start = make('div', 'paper-start');   // a section's name stays with its first story
      start.append(make('h3', 'paper-section', name), first);
      columns.append(start, ...rest);
    }
    const end = make('div', 'paper-end');
    const [title, text] = endWords(paper);
    end.append(make('p', 'paper-title', title));
    if (text) end.append(make('p', 'paper-meta', text));
    end.append(allButton());
    const back = make('footer', 'paper-back');
    const cells = make('div', 'paper-back-columns');
    cells.append(quoteNode(quoteOf(paper)), puzzleOf(paper), end);
    back.append(make('h2', 'paper-rule-title', 'The back page'), cells);
    sheet.append(top, columns, back);
  };

  const renderPaper = () => {
    const paper = shown();
    const day = paper?.day || paperDay();
    const sub = document.getElementById('news-subtitle')!;
    const n = paper ? paperStories(paper).length : 0;
    sub.replaceChildren(...[dayDate(day).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
      paper ? `${n} ${n === 1 ? 'story' : 'stories'}${paper.long ? ' and one long read' : ''}` : ''].filter(Boolean).map(t => make('span', '', t)));
    fresh({ shown: paper?.day === paperDay(), madeAt: paper?.madeAt, busy: renewing, note: told });
    earlier.hidden = papers.length < 2;
    earlier.replaceChildren(...papers.map(p => {
      const o = make('option', '', p.day === paperDay() ? 'Today' : dayDate(p.day).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })) as HTMLOptionElement;
      o.value = p.day; o.selected = p === paper;
      return o;
    }));
    sheet.replaceChildren();
    if (!today() && !shownDay) {
      const note = make('div', 'paper-note');
      note.append(make('p', '', refreshing ? 'Making today’s paper…' : problem || 'Today’s paper is not ready yet.'));
      if (!refreshing) note.append(press('library-action-btn', 'Try again', () => { void refresh(true); }));
      sheet.append(note);
      if (!paper) { if (!refreshing) sheet.append(allButton()); return; }
    }
    if (phone.matches) renderPhone(paper!); else renderWide(paper!);
  };

  const idsOf = (paper: Paper) => [...paperStories(paper).map(s => s.id), ...(paper.long?.item ? [paper.long.item.id] : [])];
  const bodiesOf = (paper: Paper) => {
    const bodies: Record<string, string> = {};
    for (const item of [...paperStories(paper), ...(paper.long?.item ? [paper.long.item] : [])]) if (item.html) bodies[item.id] = item.html;
    return bodies;
  };
  const fresh = freshRow('news-fresh', () => { void renewPaper(); });

  /** Today's paper again with what is new: read stories stay, the others compete, and there are never more of them. */
  const remade = (old: Paper): Paper | null => {
    const before = paperStories(old), had = new Set(idsOf(old)), long = old.long;
    const paper = makePaper({ feeds: activeFeeds(), read, saved: long?.libraryId ? long : options.savedLongRead(),
      items: [...items, ...before.filter(s => !items.some(i => i.id === s.id))],
      used: new Set(papers.filter(p => p !== old).flatMap(idsOf)), keep: before.filter(s => read.has(s.id)), keepLead: read.has(old.lead.id) });
    if (!paper || paperStories(paper).length < before.length) return null;
    if (long && (long.libraryId || (long.item && read.has(long.item.id)) || !paper.long?.item)) paper.long = long;
    // A story that was left out this morning is not news: something must have come since.
    const since = [...paperStories(paper), ...(paper.long?.item ? [paper.long.item] : [])].some(i => !had.has(i.id) && i.fetchedAt > old.madeAt);
    return since ? { ...paper, day: old.day, quote: old.quote } : null;
  };
  async function renewPaper(): Promise<void> {
    if (renewing || !today()) return;
    renewing = true; told = ''; render();
    try {
      await running;
      if (!await refresh(true)) throw new Error(activeFeeds().length ? 'Too few news sources answered. Try again in a few minutes.' : 'All sources are switched off. Choose some under Sources.');
      for (;;) {
        const old = today(), paper = old && remade(old);
        if (!old) break;
        if (!paper) { told = paperStories(old).every(s => read.has(s.id)) ? 'You have read all of today’s stories. The next paper comes tomorrow.' : 'Nothing newer yet.'; break; }
        // The old stories' text stays too, so nothing is lost if the page closes half way.
        await options.saveBodies(old.day, { ...bodiesOf(paper), ...await options.loadBodies(old.day) });
        if (today() !== old) break;
        if (idsOf(old).some(id => read.has(id) && !idsOf(paper).includes(id))) continue;      // opened meanwhile, so it stays
        const added = idsOf(paper).filter(id => !idsOf(old).includes(id)).length;
        papers = papers.map(p => p === old ? paper : p);
        page = 0; told = `${added} new ${added === 1 ? 'story' : 'stories'}.`;
        persist();
        break;
      }
    } catch (error) { told = `The paper could not be refreshed, so it is still the same. ${plainReason(error)}`; }
    renewing = false; render();
  }

  /** Make today's paper once. It then stays as it is until tomorrow, unless the reader refreshes it. */
  const printPaper = async () => {
    if (today()) return;
    const paper = makePaper({ items, feeds: activeFeeds(), read, saved: options.savedLongRead(),
      used: new Set(papers.flatMap(idsOf)) });
    if (!paper) { problem = 'There are no new stories for a paper yet.'; return; }
    await options.saveBodies(paper.day, bodiesOf(paper)).catch(error => console.warn('Story text could not be kept', error));
    papers = [paper, ...papers].sort((a, b) => b.day.localeCompare(a.day));
    for (const old of papers.splice(PAPERS_KEPT)) void options.dropBodies(old.day).catch(() => {});
    quoteOf(paper);
    page = 0; problem = '';
  };

  const renderSources = () => {
    sourceList.innerHTML = '';
    let lastCategory = '';
    const ordered = [...allFeeds()].sort((a, b) => categoryList().indexOf(categoryOf(a)) - categoryList().indexOf(categoryOf(b)));
    for (const feed of ordered) {
      if (categoryOf(feed) !== lastCategory) {
        lastCategory = categoryOf(feed);
        const heading = document.createElement('div'); heading.className = 'news-source-cat'; heading.textContent = lastCategory; sourceList.append(heading);
      }
      const row = document.createElement('div'); row.className = 'news-source-row';
      const label = document.createElement('label');
      const toggle = document.createElement('input'); toggle.type = 'checkbox'; toggle.checked = !off.has(feed.id);
      toggle.addEventListener('change', () => { toggle.checked ? off.delete(feed.id) : off.add(feed.id); persist(); render(); renderSources(); });
      const name = document.createElement('span'); name.textContent = feed.name;
      const note = document.createElement('small'); note.textContent = feed.topic;
      label.append(toggle, name, note); row.append(label);
      if (errors[feed.id]) { const error = document.createElement('span'); error.className = 'news-source-err'; error.textContent = 'unavailable'; error.title = errors[feed.id]; row.append(error); }
      if (!feed.builtin) {
        const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'library-action-btn'; remove.textContent = 'Remove';
        remove.addEventListener('click', () => { custom = custom.filter(f => f.id !== feed.id); off.delete(feed.id); items = items.filter(i => i.feedId !== feed.id); delete errors[feed.id]; persist(); render(); renderSources(); });
        row.append(remove);
      }
      sourceList.append(row);
    }
  };
  const render = () => {
    renderStatus(); renderPaper();
    all.hidden = !showAll;
    if (!showAll) return;
    chips.innerHTML = ''; list.innerHTML = '';
    const addChip = (row: HTMLElement, label: string, count: number, active: boolean, action: () => void) => {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'subject-chip' + (active ? ' active' : '');
      const text = document.createElement('span'); text.textContent = label; button.append(text);
      if (count) { const n = document.createElement('span'); n.className = 'subject-chip-count'; n.textContent = String(count); button.append(n); }
      button.addEventListener('click', action); row.append(button);
    };
    const row = () => { const el = document.createElement('div'); el.className = 'news-chip-row'; chips.append(el); return el; };
    const cats = categories();
    if (category !== 'all' && !cats.includes(category)) { category = 'all'; source = 'all'; }
    const catRow = row();
    addChip(catRow, 'All', unreadCount(), category === 'all', () => { category = 'all'; source = 'all'; render(); });
    for (const cat of cats) addChip(catRow, cat, unreadCount(undefined, cat), category === cat, () => { category = cat; source = 'all'; render(); });
    if (category !== 'all') {
      const inCategory = activeFeeds().filter(f => categoryOf(f) === category);
      if (source !== 'all' && !inCategory.some(f => f.id === source)) source = 'all';
      if (inCategory.length > 1) {
        const sourceRow = row(); sourceRow.classList.add('news-chip-sources');
        addChip(sourceRow, 'Every source', 0, source === 'all', () => { source = 'all'; render(); });
        for (const feed of inCategory) addChip(sourceRow, sourceName(feed), unreadCount(feed.id), source === feed.id, () => { source = feed.id; render(); });
      }
    }
    const active = new Set(activeFeeds().map(f => f.id));
    const visible = items.filter(i => active.has(i.feedId) && (source === 'all' || i.feedId === source) && (category === 'all' || categoryOf(feedOf(i.feedId) || { id: '', name: '', url: '', lang: 'en', topic: '' }) === category)).sort((a, b) => sortKey(b) - sortKey(a)).slice(0, 150);
    if (!visible.length) {
      const empty = document.createElement('p'); empty.className = 'news-empty';
      empty.textContent = refreshing ? 'Fetching the latest news…' : items.length ? 'No articles from this source.' : 'No articles yet. Choose Refresh to fetch the latest stories.';
      list.append(empty); return;
    }
    for (const item of visible) {
      const feed = feedOf(item.feedId);
      const button = document.createElement('button'); button.type = 'button'; button.className = 'news-item' + (read.has(item.id) ? ' is-read' : '');
      const meta = document.createElement('div'); meta.className = 'news-item-meta';
      const dot = document.createElement('span'); dot.className = 'news-dot';
      const src = document.createElement('span'); src.textContent = feed ? sourceName(feed) : 'Unknown source';
      const when = document.createElement('span'); when.textContent = timeAgo(sortKey(item)); meta.append(dot, src, when);
      if (feed?.lang === 'si') { const tag = document.createElement('span'); tag.className = 'news-tag'; tag.textContent = 'Sinhala'; meta.append(tag); }
      const title = document.createElement('div'); title.className = 'news-item-title'; title.textContent = item.title;
      button.append(meta, title);
      if (item.summary) { const summary = document.createElement('div'); summary.className = 'news-item-summary'; summary.textContent = item.summary; button.append(summary); }
      button.addEventListener('click', () => {
        read.add(item.id); persist(); render();
        if (item.feedId === 'elakiri') { window.open(item.link, '_blank', 'noopener'); return; }
        void options.openArticle(item);
      });
      list.append(button);
    }
  };
  /** Fetch the headlines. True when enough sources answered to make a paper from them. */
  function refresh(force: boolean): Promise<boolean> {
    if (running) return running;
    if (!force && items.length && Date.now() - fetchedAt < STALE_MS) return Promise.resolve(true);
    running = fetchAll().finally(() => { running = null; });
    return running;
  }
  async function fetchAll(): Promise<boolean> {
    refreshing = true; renderStatus(); renderPaper();
    const feeds = activeFeeds();
    const results = new Array<PromiseSettledResult<NewsItem[]>>(feeds.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, feeds.length) }, async () => {
      for (;;) {
        const index = next++;
        if (index >= feeds.length) return;
        try { results[index] = { status: 'fulfilled', value: parseFeed((await options.fetchFeed(feeds[index].url)).replace(/^\uFEFF/, '').trimStart(), feeds[index]) }; }
        catch (reason) { results[index] = { status: 'rejected', reason }; }
      }
    }));
    const byId = new Map(items.map(i => [i.id, i]));
    results.forEach((result, index) => {
      const feed = feeds[index];
      if (result.status === 'rejected') { errors[feed.id] = String((result.reason as Error)?.message || result.reason); return; }
      delete errors[feed.id];
      for (const item of result.value) { const old = byId.get(item.id); if (old) item.fetchedAt = old.fetchedAt; byId.set(item.id, item); }
    });
    const known = new Set(allFeeds().map(f => f.id));
    const perFeed = new Map<string, number>();
    items = [...byId.values()].filter(i => known.has(i.feedId)).sort((a, b) => sortKey(b) - sortKey(a)).filter(i => {
      const n = (perFeed.get(i.feedId) || 0) + 1; perFeed.set(i.feedId, n); return n <= PER_FEED;
    });
    const reached = results.filter(r => r.status === 'fulfilled').length;
    if (reached) fetchedAt = Date.now();
    // Half the sources missing would make a lopsided paper that then stays all day.
    const enough = reached > 0 && reached * 2 >= feeds.length;
    if (enough) await printPaper();
    else if (!today()) problem = feeds.length ? `Today’s paper could not be made. ${Object.values(errors)[0] || ''}`.trim() : 'All sources are switched off. Choose some under Sources.';
    refreshing = false; persist(); render();
    return enough;
  }

  const dailyButton = document.getElementById('news-daily-btn')!, techButton = document.getElementById('news-tech-btn')!;
  const tech = initTechRead({
    sheet: document.getElementById('tech-paper')!, dateline: document.getElementById('tech-subtitle')!,
    earlier: document.getElementById('tech-earlier') as HTMLSelectElement,
    account: options.account, signIn: options.signIn, load: options.techPaper, save: options.saveTech, saved: options.savedTech, drop: options.dropTech, page: options.pageHtml,
    open: item => { markRead(item.id); void options.openArticle(item); },
    isRead: id => read.has(id), keepButton: item => keepButton(null, item),
  });
  const setEdition = (edition: 'daily' | 'tech') => {
    view.dataset.edition = edition;
    dailyButton.setAttribute('aria-pressed', String(edition === 'daily')); techButton.setAttribute('aria-pressed', String(edition === 'tech'));
    if (edition === 'tech') tech.show();
    main.scrollTo({ top: 0 });
  };
  dailyButton.addEventListener('click', () => setEdition('daily'));
  techButton.addEventListener('click', () => setEdition('tech'));
  document.querySelector<HTMLButtonElement>('[data-library-nav="news"]')?.addEventListener('click', () => { setView(true); setEdition('daily'); });
  earlier.addEventListener('change', () => { shownDay = earlier.value === paperDay() ? '' : earlier.value; page = 0; if (!renewing) told = ''; render(); });
  phone.addEventListener('change', () => { if (!view.hidden) renderPaper(); });
  document.getElementById('news-remake-btn')?.addEventListener('click', () => {
    papers = papers.filter(p => p.day !== paperDay()); shownDay = ''; sourcePanel.hidden = true;
    render(); void refresh(true);
  });
  document.getElementById('news-refresh-btn')?.addEventListener('click', () => { void refresh(true); });
  document.getElementById('news-sources-btn')?.addEventListener('click', () => { sourcePanel.hidden = !sourcePanel.hidden; if (!sourcePanel.hidden) renderSources(); });
  document.getElementById('news-mark-all-btn')?.addEventListener('click', () => {
    const ids = new Set(activeFeeds().map(f => f.id)); for (const item of items) if (ids.has(item.feedId)) read.add(item.id);
    persist(); render();
  });
  addForm.addEventListener('submit', async event => {
    event.preventDefault();
    let url: URL;
    try { const raw = addInput.value.trim(); url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(); }
    catch { addStatus.hidden = false; addStatus.className = 'news-add-status error'; addStatus.textContent = 'Enter a valid feed URL.'; return; }
    if (allFeeds().some(f => f.url === url.toString())) { addStatus.hidden = false; addStatus.className = 'news-add-status error'; addStatus.textContent = 'That feed is already in the list.'; return; }
    addStatus.hidden = false; addStatus.className = 'news-add-status'; addStatus.textContent = 'Checking feed…';
    const host = url.hostname.replace(/^www\./, '');
    const feed: NewsFeed = { id: `c-${crypto.randomUUID().slice(0, 8)}`, name: host, url: url.toString(), lang: 'en', topic: 'Added by you' };
    try {
      const xml = await options.fetchFeed(feed.url); const parsed = parseFeed(xml.replace(/^\uFEFF/, '').trimStart(), feed);
      const title = new DOMParser().parseFromString(xml.trimStart(), 'text/xml').querySelector('channel > title, feed > title')?.textContent?.trim();
      if (title) feed.name = title.slice(0, 60);
      custom.push(feed); items = [...items, ...parsed.slice(0, PER_FEED)]; fetchedAt = Date.now(); persist(); addInput.value = '';
      addStatus.textContent = `Added ${feed.name} (${parsed.length} stories).`; render(); renderSources();
    } catch (error) { addStatus.className = 'news-add-status error'; addStatus.textContent = `Couldn't read that feed: ${(error as Error)?.message || error}`; }
  });
  render();
}
