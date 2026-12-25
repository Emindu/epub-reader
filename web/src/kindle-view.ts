import { timeAgo } from '../../src/news';
import type { KindleOverview } from './sync';

const DAY_MS = 86400000;

const localDay = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const readingTime = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  if (seconds > 0 && minutes < 1) return 'Under 1 min';
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
const size = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
const dateOf = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
// KOReader names models without spaces, such as KindleBasic3.
const modelName = (model: string) => model.replace(/([a-z])(?=[A-Z0-9])/g, '$1 ');

function card(title: string, value: string, lines: (string | false | null)[] = [], wide = false): HTMLElement {
  const section = document.createElement('section');
  section.className = wide ? 'kindle-card is-wide' : 'kindle-card';
  const heading = document.createElement('h2'); heading.textContent = title;
  const strong = document.createElement('strong'); strong.textContent = value;
  section.append(heading, strong);
  for (const line of lines) {
    if (!line) continue;
    const p = document.createElement('p'); p.textContent = line; section.append(p);
  }
  return section;
}

function meter(section: HTMLElement, label: string, fraction: number, low = false): void {
  const percent = Math.max(0, Math.min(100, Math.round(fraction * 100)));
  const bar = document.createElement('div');
  bar.className = low ? 'kindle-meter is-low' : 'kindle-meter';
  bar.setAttribute('role', 'meter');
  bar.setAttribute('aria-label', label);
  bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.setAttribute('aria-valuenow', String(percent));
  const fill = document.createElement('span'); fill.style.width = `${percent}%`;
  bar.append(fill);
  section.querySelector('strong')!.after(bar);
}

function button(section: HTMLElement, text: string, onClick: () => void): void {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'library-action-btn'; b.textContent = text;
  b.addEventListener('click', onClick);
  section.append(b);
}

export function initKindleView(options: {
  signedIn: () => boolean;
  load: (day: string) => Promise<KindleOverview>;
  canOpen: (contentKey: string) => boolean;
  open: (contentKey: string) => void;
  openSettings: () => void;
}): void {
  const main = document.querySelector<HTMLElement>('.library-main');
  const cards = document.getElementById('kindle-cards');
  const seen = document.getElementById('kindle-seen');
  const refresh = document.getElementById('kindle-refresh') as HTMLButtonElement | null;
  if (!main || !cards || !seen || !refresh) return;

  const setup = (title: string, text: string) => {
    const section = card('Set up', title, [text], true);
    button(section, 'Open settings', options.openSettings);
    return section;
  };

  const render = (view: KindleOverview) => {
    const { status, book, reading, inbox } = view;
    seen.textContent = status
      ? `Last connected ${timeAgo(status.at)}, ${new Date(status.at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`
      : 'Not connected yet';
    cards.replaceChildren();
    if (!view.paired) {
      cards.append(setup('No Kindle is paired', 'Pair KOReader in Settings, under Sync, with Full pairing checked.'));
      return;
    }
    const daysLeft = view.expiresAt === null ? null : Math.ceil((view.expiresAt - Date.now()) / DAY_MS);
    if (daysLeft !== null && daysLeft <= 0) {
      cards.append(setup('Pairing has expired', 'The Kindle cannot sync until you pair KOReader again in Settings, under Sync.'));
    } else if (view.scope !== 'full') {
      cards.append(setup('Full pairing is needed', 'This Kindle has core pairing, which does not report its status. Pair again with Full pairing checked.'));
    } else if (!status) {
      cards.append(card('Status', 'Waiting for the Kindle', ['Install the latest plugin on the Kindle, connect it to Wi-Fi and choose Read sync, then Sync now.'], true));
    }
    if (book) {
      const percent = book.progress === null ? null : Math.round(book.progress * 100);
      const section = card('Last open on the Kindle', book.title, [
        book.author,
        [book.finished ? 'Finished' : percent !== null && `${percent}% read`,
          !!status?.page && !!status.pages && `page ${status.page} of ${status.pages} on the Kindle`].filter(Boolean).join(' · '),
      ], true);
      if (percent !== null) meter(section, 'Reading progress', book.progress!);
      if (options.canOpen(book.key)) button(section, 'Open here', () => options.open(book.key));
      cards.append(section);
    }
    if (status && status.battery !== null) {
      const low = status.battery <= 20 && !status.charging;
      const section = card('Battery', `${status.battery}%`, [
        status.charged ? 'Fully charged' : status.charging ? 'Charging' : low ? 'Low, charge it soon' : 'Not charging',
        'At the last connection']);
      meter(section, 'Battery level', status.battery / 100, low);
      cards.append(section);
    }
    if (reading) cards.append(card('Reading time on the Kindle', readingTime(reading.today), ['Today', `${readingTime(reading.week)} in the last 7 days`]));
    if (status && status.freeBytes !== null) {
      const section = card('Storage', `${size(status.freeBytes)} free`, [status.totalBytes ? `of ${size(status.totalBytes)}` : null,
        status.downloads !== null && `${status.downloads} ${status.downloads === 1 ? 'download' : 'downloads'} from Read`]);
      if (status.totalBytes) meter(section, 'Storage used', 1 - status.freeBytes / status.totalBytes);
      cards.append(section);
    }
    const more = inbox.count - inbox.titles.length;
    cards.append(card('Waiting to download', inbox.count === 1 ? '1 article' : `${inbox.count} articles`,
      [...inbox.titles, inbox.titles.length > 0 && more > 0 && `and ${more} more`]));
    if (status?.blocked) {
      cards.append(card('Needs attention', status.blocked === 1 ? '1 change' : `${status.blocked} changes`,
        ['On the Kindle, open Read sync, then Settings, then Blocked operations.']));
    }
    cards.append(card('Device', status?.model ? modelName(status.model) : 'Kindle', [
      status?.version ? `KOReader ${status.version}` : null,
      daysLeft !== null && daysLeft > 0 && `Pairing ends ${dateOf(view.expiresAt!)}${daysLeft <= 14 ? `, in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}. Pair again before then.` : ''}`,
    ]));
  };

  let latest = 0;
  const update = async () => {
    const request = ++latest;
    if (!options.signedIn()) {
      seen.textContent = '';
      cards.replaceChildren(setup('Sign in to see your Kindle', 'The Kindle reports through your Read account. Sign in under Settings, Sync.'));
      return;
    }
    refresh.disabled = true;
    if (!cards.childElementCount) seen.textContent = 'Loading…';
    try {
      const view = await options.load(localDay());
      if (request === latest) render(view);
    } catch (error) {
      // Keep the last cards: an old answer with its time is better than none.
      if (request === latest) seen.textContent = `Couldn't load the Kindle status: ${(error as Error)?.message || error}`;
    } finally {
      if (request === latest) refresh.disabled = false;
    }
  };

  document.querySelector<HTMLButtonElement>('[data-library-nav="kindle"]')?.addEventListener('click', event => {
    main.dataset.view = 'kindle';
    document.querySelectorAll('.sidebar-nav-item[data-library-nav]').forEach(b => b.classList.toggle('active', b === event.currentTarget));
    main.scrollTo({ top: 0 });
    void update();
  });
  refresh.addEventListener('click', () => { void update(); });
}
