/* Categories: the reader's own names for groups of documents. A document can be in
   several. The list is kept in read.categories; which ones a document is in is kept
   on its library record. Both sync, and the Kindle plugin shows and changes the same
   ones (sync-server/kindle.mjs). */

const KEY_CATEGORIES = 'read.categories';
const MAX_NAME = 60;

/** Removed ones stay as markers: other devices learn of a removal from them. */
interface Category { name: string; removed?: boolean }
type Categories = Record<string, Category>;

/** What this page needs to know of a library record. */
export interface FiledDoc {
  id: string;
  title: string;
  author: string;
  /** Category ids joined by spaces: plain text, so changes from two tabs merge like other fields. */
  categories?: string;
}

export interface CategoriesHost {
  docs(): FiledDoc[];
  /** Records changed: save them, sync soon and draw the library again. */
  changed(records: boolean): void;
  toast(message: string): void;
}

const ID_RE = /^[a-f0-9]{16,64}$/;
const cleanName = (name: unknown) => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export const idsOf = (doc: { categories?: string }): string[] => (doc.categories || '').split(' ').filter(Boolean);
export const joinIds = (ids: unknown): string =>
  Array.isArray(ids) ? [...new Set(ids.filter((id): id is string => typeof id === 'string' && ID_RE.test(id)))].sort().join(' ') : '';

// Read each time rather than kept: another tab may have changed it.
function stored(): Categories {
  try {
    const value = JSON.parse(localStorage.getItem(KEY_CATEGORIES) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

/** Every category ever made here, for sync. */
export const categoryItems = (): [string, Category][] => Object.entries(stored());

/** Store categories that arrived from another device. Throws when they can't be kept. */
export function receiveCategories(changes: [string, Record<string, unknown>][]): void {
  const all = stored();
  for (const [id, data] of changes) {
    if (ID_RE.test(id)) all[id] = data.removed ? { name: cleanName(data.name), removed: true } : { name: cleanName(data.name) };
  }
  localStorage.setItem(KEY_CATEGORIES, JSON.stringify(all));
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};
const button = (className: string, text: string, onClick: () => void) => {
  const node = make('button', className, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
};

export function initCategories(host: CategoriesHost) {
  const bar = document.getElementById('category-bar')!;
  const dialog = document.getElementById('category-dialog') as HTMLDialogElement;
  /** 'all', 'none' (in no category) or a category id. */
  let selected = 'all';

  const list = () => Object.entries(stored()).filter(([, c]) => !c.removed && c.name)
    .map(([id, c]) => ({ id, name: c.name })).sort((a, b) => byName.compare(a.name, b.name));
  /** Ids of live categories only: a document may still mention a removed one. */
  const liveIds = (doc: FiledDoc, live = new Set(list().map(c => c.id))) => idsOf(doc).filter(id => live.has(id));

  function write(change: (all: Categories) => void): boolean {
    const all = stored();
    change(all);
    try { localStorage.setItem(KEY_CATEGORIES, JSON.stringify(all)); return true; }
    catch { host.toast('Could not save the category. This browser\'s storage is full.'); return false; }
  }

  /** The id of the category with this name, made if there is none yet. */
  function ensure(typed: string): string | null {
    const name = cleanName(typed);
    if (!name) return null;
    const same = list().find(c => byName.compare(c.name, name) === 0);
    if (same) return same.id;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    return write(all => { all[id] = { name }; }) ? id : null;
  }

  function put(doc: FiledDoc, id: string, on: boolean): void {
    const ids = new Set(idsOf(doc));
    if (on) ids.add(id); else ids.delete(id);
    doc.categories = joinIds([...ids]);
    host.changed(true);
  }

  const select = (id: string) => { selected = id; host.changed(false); };

  function renderBar(): void {
    const docs = host.docs(), cats = list(), live = new Set(cats.map(c => c.id));
    if (selected !== 'all' && (selected === 'none' ? !cats.length : !live.has(selected))) selected = 'all';
    bar.hidden = !docs.length;
    const counts = new Map<string, number>();
    let none = 0;
    for (const doc of docs) {
      const ids = liveIds(doc, live);
      if (!ids.length) none++;
      for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
    }
    const focused = bar.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.category : undefined;
    const chip = (id: string, name: string, count: number) => {
      const node = button('category-chip', '', () => select(id));
      node.append(make('b', '', name), make('span', '', String(count)));
      node.dataset.category = id;
      node.setAttribute('aria-pressed', String(selected === id));
      return node;
    };
    const chips: HTMLElement[] = [];
    if (cats.length) {
      chips.push(chip('all', 'All categories', docs.length), ...cats.map(c => chip(c.id, c.name, counts.get(c.id) || 0)));
      chips.push(chip('none', 'Not in a category', none));
    }
    if (live.has(selected)) chips.push(button('category-action', 'Edit category', () => editCategory(selected)));
    chips.push(button('category-action', '+ New category', newCategory));
    bar.replaceChildren(...chips);
    if (focused) [...bar.querySelectorAll<HTMLElement>('[data-category]')].find(n => n.dataset.category === focused)?.focus();
  }

  /* ---- The dialog: one document's categories, or one category's documents ---- */

  function open(title: string, note: string, ...content: HTMLElement[]): void {
    const heading = make('h2', '', title);
    heading.id = 'category-heading';
    const done = button('pill-btn', 'Done', () => dialog.close());
    const foot = make('div', 'category-foot');
    foot.append(done);
    dialog.replaceChildren(heading, ...(note ? [make('p', 'category-note', note)] : []), ...content, foot);
    if (!dialog.open) dialog.showModal();
  }

  function tick(label: string, detail: string, on: boolean, change: (on: boolean) => void): HTMLLabelElement {
    const row = make('label', 'category-row'), box = make('input'), text = make('span', '', label);
    box.type = 'checkbox';
    box.checked = on;
    box.addEventListener('change', () => change(box.checked));
    if (detail) text.append(make('small', '', detail));
    row.append(box, text);
    return row;
  }

  function nameForm(action: string, value: string, submit: (name: string) => void): HTMLFormElement {
    const form = make('form', 'category-form'), input = make('input', 'url-import-input'), go = make('button', 'ghost-btn', action);
    input.type = 'text';
    input.maxLength = MAX_NAME;
    input.value = value;
    input.placeholder = 'Category name';
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Category name');
    go.type = 'submit';
    form.append(input, go);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!cleanName(input.value)) { input.focus(); return; }
      submit(input.value);
    });
    return form;
  }

  /** Tick the categories one document belongs in. */
  function chooseFor(doc: FiledDoc): void {
    const rows = make('div', 'category-rows');
    const fill = () => {
      const cats = list(), mine = new Set(idsOf(doc));
      rows.replaceChildren(...cats.map(c => tick(c.name, '', mine.has(c.id), on => put(doc, c.id, on))));
      if (!cats.length) rows.append(make('p', 'category-note', 'You have no categories yet. Name your first one below.'));
    };
    fill();
    const form = nameForm('Add', '', name => {
      const id = ensure(name);
      if (!id) return;
      put(doc, id, true);
      form.reset();
      fill();
    });
    form.querySelector('input')!.placeholder = 'New category';
    open('Categories', doc.title, rows, form);
  }

  function newCategory(): void {
    open('New category', 'You can choose its documents next.', nameForm('Create', '', name => {
      const id = ensure(name);
      if (!id) return;
      select(id);
      editCategory(id);
    }));
    dialog.querySelector('input')?.focus();
  }

  /** Rename or delete a category, and tick the documents in it. */
  function editCategory(id: string): void {
    const name = stored()[id]?.name || '';
    const rename = nameForm('Rename', name, typed => {
      const next = cleanName(typed);
      if (list().some(c => c.id !== id && byName.compare(c.name, next) === 0)) { host.toast('Another category already has that name.'); return; }
      if (!write(all => { all[id] = { name: next }; })) return;
      host.changed(false);
      document.getElementById('category-heading')!.textContent = next;
      host.toast('Category renamed');
    });
    const search = make('input', 'url-import-input');
    search.type = 'search';
    search.placeholder = 'Search titles, authors';
    search.setAttribute('aria-label', 'Search documents');
    const rows = make('div', 'category-rows');
    // Those already inside first, then by title: "Chapter 2" before "Chapter 10".
    const docs = host.docs().map(doc => ({ doc, inside: idsOf(doc).includes(id) }))
      .sort((a, b) => Number(b.inside) - Number(a.inside) || byName.compare(a.doc.title, b.doc.title));
    const items = docs.map(({ doc, inside }) => ({
      text: `${doc.title} ${doc.author}`.toLowerCase(),
      row: tick(doc.title, doc.author, inside, on => put(doc, id, on)),
    }));
    rows.append(...items.map(i => i.row));
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      for (const { text, row } of items) row.hidden = !text.includes(q);
    });
    let sure = false;
    const remove = button('ghost-btn category-delete', 'Delete category', () => {
      if (!sure) { sure = true; remove.textContent = 'Delete it? Its documents stay in your library'; return; }
      if (!write(all => { all[id] = { name: all[id]?.name || name, removed: true }; })) return;
      dialog.close();
      select('all');
      host.toast('Category deleted');
    });
    open(name, 'Tick the documents that belong here.', search, rows, rename);
    dialog.querySelector('.category-foot')!.prepend(remove);
  }

  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  // Another tab changed the list.
  window.addEventListener('storage', event => { if (event.key === KEY_CATEGORIES) host.changed(false); });

  return {
    renderBar,
    chooseFor,
    /** Is this document in the chosen category? */
    shows: (doc: FiledDoc) => selected === 'all' || (selected === 'none' ? !liveIds(doc).length : idsOf(doc).includes(selected)),
    filtering: () => selected !== 'all',
    showAll: () => { selected = 'all'; },
    has: (doc: FiledDoc) => liveIds(doc).length > 0,
  };
}
