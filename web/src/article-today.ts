import { dayKey } from './platform/journal';

export const ARTICLE_IDLE_MS = 60_000;
const STORAGE_KEY = 'read.web.articleActivity';
type Time = { reading: number; listening: number; idle: number; lastAt: number };
type History = Record<string, Record<string, Time>>;
export type TodayArticle = {
  id: string; title: string; author: string; sourceUrl?: string; addedAt: number;
  lastOpenedAt?: number; finishedAt?: number; progress: number;
};

export function createArticleToday(view: HTMLElement, open: (id: string) => void) {
  let history: History = {};
  try { history = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {}; } catch {}
  let session: { id: string; lastTick: number; lastInput: number } | undefined;
  let dirty = false;
  let lastWrite = 0;

  function flush(now = Date.now()) {
    if (!dirty) return;
    const days = Object.keys(history).sort();
    for (const day of days.slice(0, -90)) delete history[day];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
      dirty = false;
    } catch { /* Keep the current session available in memory. */ }
    lastWrite = now;
  }

  function start(id: string, now = Date.now()) {
    session = { id, lastTick: now, lastInput: now };
  }

  function tick(listening: boolean, foreground: boolean, now = Date.now()) {
    if (!session) return;
    // Ignore unobserved time after suspension or a throttled background tab.
    const from = Math.max(session.lastTick, now - 2_000);
    session.lastTick = now;
    if (now <= from || (!foreground && !listening)) return;
    const add = (key: keyof Omit<Time, 'lastAt'>, begin: number, end: number) => {
      if (begin >= end) return;
      const date = new Date(begin);
      date.setHours(24, 0, 0, 0);
      const boundary = Math.min(end, date.getTime());
      const day = (history[dayKey(new Date(begin))] ??= {});
      const time = (day[session!.id] ??= { reading: 0, listening: 0, idle: 0, lastAt: 0 });
      time[key] += boundary - begin;
      if (key !== 'idle') time.lastAt = boundary;
      dirty = true;
      if (boundary < end) add(key, boundary, end);
    };
    if (listening) add('listening', from, now);
    else {
      const cutoff = session.lastInput + ARTICLE_IDLE_MS;
      add('reading', from, Math.min(now, cutoff));
      add('idle', Math.max(from, cutoff), now);
    }
    if (now - lastWrite >= 5000) flush(now);
  }

  function render(library: TodayArticle[], now = Date.now()) {
    const today = dayKey(new Date(now));
    const times = history[today] || {};
    const articles = library.filter(record => record.sourceUrl);
    const totals = articles.reduce((sum, article) => {
      const time = times[article.id];
      if (time) {
        sum.reading += time.reading;
        sum.listening += time.listening;
        sum.idle += time.idle;
      }
      return sum;
    }, { reading: 0, listening: 0, idle: 0 });
    const duration = (ms: number) => {
      const seconds = Math.floor(ms / 1000);
      return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
    };
    view.querySelector('#articles-today-date')!.textContent = new Date(now).toLocaleDateString(undefined, {
      weekday: 'long', month: 'long', day: 'numeric',
    });
    for (const key of ['reading', 'listening', 'idle'] as const) {
      view.querySelector(`[data-article-time="${key}"]`)!.textContent = duration(totals[key]);
    }
    const active = totals.reading + totals.listening;
    const total = active + totals.idle;
    view.querySelector('#today-active')!.textContent = duration(active);
    view.querySelector('.today-ring')!.toggleAttribute('data-empty', !total);
    view.style.setProperty('--reading-end', (total ? 100 * totals.reading / total : 0) + '%');
    view.style.setProperty('--active-end', (total ? 100 * active / total : 0) + '%');
    const groups = {
      added: articles.filter(a => dayKey(new Date(a.addedAt)) === today).sort((a, b) => b.addedAt - a.addedAt),
      read: articles.filter(a => times[a.id]?.lastAt).sort((a, b) => times[b.id].lastAt - times[a.id].lastAt),
      resume: articles.filter(a => a.lastOpenedAt && !a.finishedAt && a.progress < 1)
        .sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0)),
    };
    for (const [group, records] of Object.entries(groups)) {
      const list = view.querySelector(`[data-article-group="${group}"]`)!;
      list.previousElementSibling!.setAttribute('data-count', String(records.length));
      list.replaceChildren();
      if (!records.length) {
        const empty = document.createElement('p');
        empty.textContent = group === 'added' ? 'No articles added today.' :
          group === 'read' ? 'No article reading or listening recorded today.' : 'No unfinished articles to resume.';
        list.append(empty);
      }
      for (const article of records) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'article-today-row';
        const title = document.createElement('strong');
        title.textContent = article.title;
        const meta = document.createElement('span');
        const time = times[article.id];
        const percent = article.finishedAt ? 100 : Math.round((article.progress || 0) * 100);
        const copy = document.createElement('span');
        copy.className = 'today-copy';
        let source = '';
        try { source = new URL(article.sourceUrl!).hostname.replace(/^www\./, ''); } catch {}
        meta.textContent = Array.from(new Set([article.author, source].filter(Boolean))).join(' · ');
        copy.append(title, meta);
        if (time) {
          const breakdown = document.createElement('small');
          breakdown.textContent = `${duration(time.reading)} reading · ${duration(time.listening)} listening · ${duration(time.idle)} idle`;
          copy.append(breakdown);
        }
        const progress = document.createElement('span');
        progress.className = 'today-progress';
        progress.textContent = article.finishedAt ? 'Finished' : percent + '%';
        progress.style.setProperty('--position', percent + '%');
        row.append(copy, progress);
        if (group === 'resume' && article === records[0]) {
          row.classList.add('today-feature');
          const action = document.createElement('span');
          action.textContent = 'Resume reading  \u2192';
          row.append(action);
        }
        row.onclick = () => open(article.id);
        list.append(row);
      }
    }
  }
  return {
    start, tick, flush, render,
    input(now = Date.now()) { if (session) session.lastInput = now; },
    stop() { session = undefined; flush(); },
  };
}
