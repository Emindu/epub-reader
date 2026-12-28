// The Tech Read: the day's long technical pieces, made once by the sync server and the same
// as on the Kindle. This page lists them; a piece opens in the reader like any other article.
// Refresh makes the day's paper again on the server, around the pieces that were read.
// Under them are the day's most voted articles, which only this page has.
import type { NewsItem } from '../../src/news';
import { freshRow, plainReason } from './fresh-row';
import { initMostVoted } from './most-voted';
import { dayDate, paperDay } from './paper';

export interface TechPiece {
  title: string; link: string; source: string; author: string; section: string;
  published: number; votes: number; minutes: number; summary: string; html: string;
}
export interface TechPaper { day: string; days: string[]; pieces: TechPiece[]; quiet?: boolean; madeAt?: number;
  same?: boolean; message?: string }         // answers to the two questions below
export interface TechWanted { have?: number; refresh?: true; read?: string[] }

const DAYS_KEY = 'read.news.tech.days';
const KEPT = 14;

export function initTechRead(options: {
  sheet: HTMLElement;
  dateline: HTMLElement;
  earlier: HTMLSelectElement;
  account: () => string | undefined;
  signIn: () => void;
  load: (day: string, wanted?: TechWanted) => Promise<TechPaper>;
  save: (name: string, paper: TechPaper) => Promise<void>;
  saved: (name: string) => Promise<TechPaper | null>;
  drop: (name: string) => Promise<void>;
  page: (url: string) => Promise<string>;
  open: (item: NewsItem) => void;
  isRead: (id: string) => boolean;
  keepButton: (item: NewsItem) => HTMLElement;
}): { show: () => void } {
  const { sheet, dateline, earlier } = options;
  let chosen = '';              // an earlier paper being looked at; '' = today's
  let paper: TechPaper | null = null;
  let owner = '';               // the account the paper on screen belongs to
  let loading = '', problem = '';
  let busy = false, told = '';  // a refresh is running, and what the last one found
  const fresh = freshRow('tech-fresh', () => { void refresh(); });

  const voted = initMostVoted({ page: options.page, open: options.open, isRead: options.isRead, keepButton: options.keepButton });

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
  /** The day a piece came out. 00:00 UTC is a date without a time, the same everywhere. */
  const cameOut = (time: number) => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'long', ...(time % 86400_000 ? {} : { timeZone: 'UTC' }) });
  const day = () => chosen || paperDay();
  const nameOf = (account: string, of: string) => `tech2-${account}-${of}`;       // tech- were made before the 24-hour limit
  const itemOf = (p: TechPiece): NewsItem => ({ id: p.link, feedId: 'tech', title: p.title, link: p.link, summary: p.summary,
    published: p.published, fetchedAt: Date.now(), html: p.html, author: p.author || p.source });

  const pieceNode = (p: TechPiece, lead: boolean) => {
    const done = options.isRead(p.link);
    const node = make('article', `paper-story${lead ? ' is-lead' : ''}${done ? ' is-read' : ''}`);
    const title = make('h2', 'paper-title');
    title.append(press('paper-open', p.title, () => { options.open(itemOf(p)); render(); }));
    node.append(make('p', 'paper-section', p.section), title);
    if (p.summary) node.append(make('p', 'paper-text', p.summary));
    node.append(make('p', 'paper-meta', `${done ? 'Read. ' : ''}${p.source}, ${cameOut(p.published)}, ${p.minutes} min${p.votes >= 10 ? `, ${p.votes} votes on Hacker News` : ''}`),
      options.keepButton(itemOf(p)));
    return node;
  };
  const note = (text: string, button?: HTMLElement) => {
    const box = make('div', 'paper-note');
    box.append(make('p', '', text)); if (button) box.append(button);
    voted.show(day(), []);
    sheet.replaceChildren(box, voted.node);
  };

  const onScreen = () => paper?.day === day() && owner === options.account() ? paper : null;

  function render(): void {
    const account = options.account(), shown = onScreen();
    fresh({ shown: shown?.day === paperDay(), madeAt: shown?.madeAt, busy, note: told });
    const minutes = shown?.pieces.reduce((sum, p) => sum + p.minutes, 0);
    dateline.replaceChildren(...[dayDate(day()).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
      shown ? `${shown.pieces.length} long ${shown.pieces.length === 1 ? 'piece' : 'pieces'}, about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}` : ''].filter(Boolean).map(t => make('span', '', t)));
    const days = [...new Set([paperDay(), ...(owner === account ? paper?.days || [] : [])])].sort().reverse();
    earlier.hidden = days.length < 2;
    earlier.replaceChildren(...days.map(d => {
      const o = make('option', '', d === paperDay() ? 'Today' : dayDate(d).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })) as HTMLOptionElement;
      o.value = d; o.selected = d === day();
      return o;
    }));
    if (!account) { note('Sign in to get The Tech Read. It is made for your account, so the Kindle and this page show the same one.', press('library-action-btn', 'Sign in', options.signIn)); return; }
    if (!shown) {
      if (loading || !problem) note(chosen ? 'Getting this paper…' : 'Getting today’s tech paper. The first time each day this can take a minute.');
      else note(problem, press('library-action-btn', 'Try again', () => { void get(); }));
      return;
    }
    const [first, ...rest] = shown.pieces;
    const top = make('div', 'paper-top tech-top'), side = make('div', 'tech-side');
    top.append(pieceNode(first, true));
    if (rest.length) { side.append(...rest.map(p => pieceNode(p, false))); top.append(side); }
    const end = make('div', 'paper-end tech-end');
    const today = shown.day === paperDay();
    end.append(make('p', 'paper-title', !today ? 'That was the whole paper' : shown.pieces.every(p => options.isRead(p.link)) ? 'You have read the whole paper' : 'That is all of today’s tech paper'));
    if (today) end.append(make('p', 'paper-meta', 'The next one comes tomorrow.'));
    const quiet = shown.quiet ? [make('p', 'paper-meta tech-quiet', `A quiet day: only ${shown.pieces.length} good long ${shown.pieces.length === 1 ? 'piece' : 'pieces'} came out in the last 24 hours.`)] : [];
    voted.show(shown.day, shown.pieces.map(p => p.link));
    sheet.replaceChildren(...quiet, top, voted.node, end);
  }

  /** Show the day's paper, from this device if it is kept here. True when the server was asked. */
  async function get(): Promise<boolean> {
    const account = options.account(), wanted = day();
    if (!account || loading === account + wanted || (paper?.day === wanted && owner === account)) { render(); return false; }
    loading = account + wanted; problem = ''; render();
    let got: TechPaper | null = null, failed = '', asked = false;
    try {
      got = await options.saved(nameOf(account, wanted)).catch(() => null);
      if (!got) {
        asked = true;
        got = await options.load(wanted);
        await keep(account, got);
      }
    } catch (error) { failed = String((error as Error)?.message || error); }
    if (loading !== account + wanted) return asked;           // another day or account was asked for meanwhile
    loading = '';
    if (got) put(account, got);
    else problem = failed || 'The tech paper could not be fetched.';
    render();
    return asked;
  }
  function put(account: string, got: TechPaper): void {
    paper = { ...got, days: [...new Set([...got.days, ...(owner === account ? paper?.days || [] : [])])] }; owner = account;
  }
  async function keep(account: string, got: TechPaper): Promise<void> {
    await options.save(nameOf(account, got.day), got).catch(error => console.warn('The tech paper could not be kept', error));
    remember(nameOf(account, got.day));
  }
  /** Another browser may have refreshed today's paper since this one kept its copy. */
  async function check(): Promise<void> {
    const account = options.account(), before = onScreen();
    if (!account || !before || before.day !== paperDay() || busy) return;
    const got = await options.load(before.day, { have: before.madeAt || 0 }).catch(() => null);      // offline: the copy will do
    if (!got || got.same || !got.pieces?.length || got.madeAt === before.madeAt || busy || onScreen() !== before) return;
    await keep(account, got);
    if (busy || onScreen() !== before) return;
    put(account, got); told = ''; render();
  }
  async function refresh(): Promise<void> {
    const account = options.account(), before = onScreen();
    if (busy || !account || !before) return;
    const here = () => day() === before.day && options.account() === account;      // not gone to another paper meanwhile
    busy = true; told = ''; render();
    const counted = voted.refresh();
    try {
      const { message = '', ...got } = await options.load(before.day, { refresh: true, read: before.pieces.map(p => p.link).filter(options.isRead) });
      if (!got.pieces?.length) throw new Error('The server sent no paper.');
      const added = got.pieces.filter(p => !before.pieces.some(o => o.link === p.link)).length;
      await keep(account, got);
      if (here()) { put(account, got); told = message || (added ? `${added} new ${added === 1 ? 'piece' : 'pieces'}.` : ''); }
    } catch (error) {
      if (here()) told = `The paper could not be refreshed, so it is still the same. ${plainReason(error)}`;
    }
    await counted;
    busy = false; render();
  }
  function remember(name: string): void {
    let names: string[] = [];
    try { names = JSON.parse(localStorage.getItem(DAYS_KEY) || '[]') as string[]; } catch { /* start again */ }
    names = [name, ...names.filter(n => n !== name)];
    for (const old of names.splice(KEPT)) void options.drop(old).catch(() => {});
    try { localStorage.setItem(DAYS_KEY, JSON.stringify(names)); } catch (error) { console.warn('News state could not be saved', error); }
  }

  earlier.addEventListener('change', () => { chosen = earlier.value === paperDay() ? '' : earlier.value; told = ''; void get(); });
  return { show: () => { chosen = ''; if (!busy) told = ''; void get().then(asked => { if (!asked) void check(); }); } };
}
