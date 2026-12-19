import { CATEGORY_ORDER, DEFAULT_FEEDS, parseFeed, timeAgo, type NewsFeed, type NewsItem } from '../../src/news';

const ITEMS_KEY = 'read.news.items';
const READ_KEY = 'read.news.read';
const CUSTOM_KEY = 'read.news.custom';
const OFF_KEY = 'read.news.off';
const FETCHED_KEY = 'read.news.fetched';
const STALE_MS = 20 * 60 * 1000;
const PER_FEED = 40;
const READ_CAP = 2000;

function load<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) as T : fallback; }
  catch { return fallback; }
}

export function initNewsView(options: {
  fetchFeed: (url: string) => Promise<string>;
  openArticle: (url: string) => Promise<void>;
}): void {
  let items = load<NewsItem[]>(ITEMS_KEY, []);
  const read = new Set(load<string[]>(READ_KEY, []));
  let custom = load<NewsFeed[]>(CUSTOM_KEY, []);
  const off = new Set(load<string[]>(OFF_KEY, ['elakiri']));
  let fetchedAt = load<number>(FETCHED_KEY, 0);
  let category = 'all';
  let source = 'all';
  let refreshing = false;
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
  const persist = () => {
    try {
      localStorage.setItem(ITEMS_KEY, JSON.stringify(items.map(({ html: _html, ...item }) => item)));
      localStorage.setItem(READ_KEY, JSON.stringify([...read].slice(-READ_CAP)));
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom));
      localStorage.setItem(OFF_KEY, JSON.stringify([...off]));
      localStorage.setItem(FETCHED_KEY, JSON.stringify(fetchedAt));
    } catch (error) { console.warn('News state could not be saved', error); }
  };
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
  if (!main || !view || !list || !chips || !status || !sourcePanel || !sourceList || !addForm || !addInput || !addStatus) return;

  const setView = (open: boolean) => {
    if (open) main.dataset.view = 'news';
    else if (main.dataset.view === 'news') delete main.dataset.view;
    view.hidden = !open;
    document.querySelectorAll<HTMLButtonElement>('.sidebar-nav-item[data-library-nav]').forEach(b => b.classList.toggle('active', b.dataset.libraryNav === (open ? 'news' : 'library')));
    if (open) { render(); void refresh(false); main.scrollTo({ top: 0 }); }
  };
  const renderStatus = () => {
    const failed = Object.keys(errors).length;
    status.textContent = refreshing ? 'Refreshing…' : `${fetchedAt ? `Updated ${timeAgo(fetchedAt)}` : 'Not refreshed yet'}${unreadCount() ? ` · ${unreadCount()} unread` : ''}${failed ? ` · ${failed} source${failed === 1 ? '' : 's'} unavailable` : ''}`;
    const refresh = document.getElementById('news-refresh-btn') as HTMLButtonElement | null;
    if (refresh) { refresh.disabled = refreshing; refresh.classList.toggle('busy', refreshing); }
    const badge = document.getElementById('nav-news-count');
    if (badge) { const n = unreadCount(); badge.hidden = n === 0; badge.textContent = n > 99 ? '99+' : String(n); }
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
    renderStatus(); chips.innerHTML = ''; list.innerHTML = '';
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
        for (const feed of inCategory) addChip(sourceRow, feed.name.replace(/ \(Sinhala\)$/, ''), unreadCount(feed.id), source === feed.id, () => { source = feed.id; render(); });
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
      const src = document.createElement('span'); src.textContent = feed?.name.replace(/ \(Sinhala\)$/, '') || 'Unknown source';
      const when = document.createElement('span'); when.textContent = timeAgo(sortKey(item)); meta.append(dot, src, when);
      if (feed?.lang === 'si') { const tag = document.createElement('span'); tag.className = 'news-tag'; tag.textContent = 'Sinhala'; meta.append(tag); }
      const title = document.createElement('div'); title.className = 'news-item-title'; title.textContent = item.title;
      button.append(meta, title);
      if (item.summary) { const summary = document.createElement('div'); summary.className = 'news-item-summary'; summary.textContent = item.summary; button.append(summary); }
      button.addEventListener('click', () => {
        read.add(item.id); persist(); render();
        if (item.feedId === 'elakiri') { window.open(item.link, '_blank', 'noopener'); return; }
        void options.openArticle(item.link);
      });
      list.append(button);
    }
  };
  async function refresh(force: boolean): Promise<void> {
    if (refreshing || (!force && items.length && Date.now() - fetchedAt < STALE_MS)) return;
    refreshing = true; renderStatus();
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
    if (results.some(r => r.status === 'fulfilled')) fetchedAt = Date.now();
    refreshing = false; persist(); render();
  }

  document.querySelector<HTMLButtonElement>('[data-library-nav="news"]')?.addEventListener('click', () => setView(true));
  document.getElementById('news-back-btn')?.addEventListener('click', () => setView(false));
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
