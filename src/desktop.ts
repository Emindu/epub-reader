import './desktop.css';
import { createElement, PanelLeft, LayoutGrid, List, Ellipsis, Maximize, Minimize,
  RotateCcw, RotateCw, SlidersHorizontal, ChevronDown, PanelRight, Star, X, Minus, Square, type IconNode } from 'lucide';
import source from '@fontsource-variable/source-sans-3/files/source-sans-3-latin-wght-normal.woff2?url';
import sinhala from '@fontsource-variable/noto-serif-sinhala/files/noto-serif-sinhala-sinhala-wght-normal.woff2?url';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri } from '@tauri-apps/api/core';

const root = document.documentElement;
const id = (key: string) => document.getElementById(key)!;
const one = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const key = 'read.desktop.v1';
const defaults = {
  list: false, size: 160, collapsed: false, paper: '', texture: false, mini: false,
  dock: false, width: 400, favorites: [] as string[], customBar: false,
};
const prefs = { ...defaults };
try { Object.assign(prefs, JSON.parse(localStorage.getItem(key) || '{}')); } catch { /* use defaults */ }
if (!Array.isArray(prefs.favorites)) prefs.favorites = [];
function save() {
  try { localStorage.setItem(key, JSON.stringify(prefs)); } catch { /* session only */ }
}
const pdfKey='read.desktop.pdfViewer';
export const useBrowserPdf=()=>localStorage.getItem(pdfKey)==='browser';
export const loadPdfReader=()=>import('./pdf/reader');
function icon(node: IconNode) {
  const svg = createElement(node);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '17');
  svg.setAttribute('height', '17');
  svg.setAttribute('stroke-width', '1.7');
  return svg;
}
function button(title: string, node: IconNode, action: () => void) {
  const b = document.createElement('button');
  b.type = 'button';
  b.title = title;
  b.setAttribute('aria-label', title);
  b.className = 'desk-button';
  b.append(icon(node));
  b.onclick = action;
  return b;
}
function pressed(btn: HTMLElement, on: boolean) {
  btn.setAttribute('aria-pressed', String(on));
}
function observe(el: HTMLElement, run: () => void, options: MutationObserverInit = { attributes: true, attributeFilter: ['hidden'] }) {
  new MutationObserver(run).observe(el, options);
  run();
}

export function fonts(doc: Document) {
  const style = doc.createElement('style');
  style.textContent = `
    @font-face{font-family:"Source Sans 3";src:url("${new URL(source, location.href)}") format("woff2");font-weight:200 900;font-display:swap}
    @font-face{font-family:"Noto Serif Sinhala";src:url("${new URL(sinhala, location.href)}") format("woff2");font-weight:100 900;font-display:swap}
  `;
  doc.head.append(style);
}

const papers = [
  ['Paper', '#FAF9F6', '#282724', '#A65F32'],
  ['Ivory', '#F5EEDF', '#40362B', '#996633'],
  ['Mist', '#F1F4F3', '#263832', '#397565'],
  ['Midnight', '#17191D', '#E3E5E8', '#9DB7DD'],
  ['Charcoal', '#1C1C1C', '#DDDDDD', '#D6A574'],
  ['OLED', '#000000', '#D4D4D4', '#C6A979'],
];
const stage = one('.reader-stage');
export function pageDark() {
  return stage.dataset.tone === 'dark' || (!stage.dataset.tone && root.dataset.appearance === 'dark');
}
function setPaper() {
  const idx = papers.findIndex(p => p[0] === prefs.paper);
  const palette = papers[idx];
  if (palette) {
    stage.dataset.tone = idx >= 3 ? 'dark' : 'light';
    stage.style.setProperty('--bg', palette[1]);
    stage.style.setProperty('--text', palette[2]);
    stage.style.setProperty('--accent', palette[3]);
  } else {
    delete stage.dataset.tone;
    for (const prop of ['--bg', '--text', '--accent']) stage.style.removeProperty(prop);
  }
  stage.classList.toggle('desk-grain', prefs.texture);
  document.querySelectorAll<HTMLElement>('[data-paper]').forEach(b => pressed(b, b.dataset.paper === prefs.paper));
  document.querySelectorAll<HTMLInputElement>('.desk-texture').forEach(c => c.checked = prefs.texture);
}
function paperControls(refresh: () => void) {
  const section = document.createElement('div');
  section.className = 'desk-paper control-group';
  section.innerHTML = '<div class="control-label">Reading page</div><div class="desk-swatches"></div><label><input type="checkbox" class="desk-texture"> Paper texture</label>';
  const choices = section.querySelector('.desk-swatches')!;
  for (const [name, bg, fg] of [['', '', ''], ...papers]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.paper = name;
    b.textContent = name || 'Match app';
    b.style.backgroundColor = bg;
    b.style.color = fg;
    b.onclick = () => { prefs.paper = name; save(); setPaper(); refresh(); };
    choices.append(b);
  }
  const check = section.querySelector('input')!;
  check.onchange = () => { prefs.texture = check.checked; save(); setPaper(); };
  return section;
}

let filter: 'all' | 'reading' | 'favorites' = 'all';
export function accepts(book: { id: string; progress: number; finishedAt?: number }) {
  return root.dataset.layout === 'minimal' || filter === 'all' ||
    (filter === 'reading' ? book.progress > 0 && !book.finishedAt : prefs.favorites.includes(book.id));
}
function library(render: () => void) {
  observe(root, () => {
    if (root.dataset.layout === 'minimal' && filter !== 'all') {
      filter = 'all';
      status.value = 'all';
      render();
    }
  }, { attributes:true, attributeFilter:['data-layout'] });
  const toggle = button('Collapse or expand sidebar', PanelLeft, () => {
    prefs.collapsed = !prefs.collapsed; save(); update();
  });
  one('.sidebar-brand').append(toggle);
  document.querySelectorAll<HTMLElement>('.sidebar-nav-item,.sidebar-settings-btn').forEach(b => {
    b.title ||= b.querySelector('span')?.textContent || '';
    b.setAttribute('aria-label', b.title);
  });
  const search = id('library-search') as HTMLInputElement;
  search.placeholder = 'Search library';
  search.setAttribute('aria-label', 'Search titles and authors');
  if (!/Mac/.test(navigator.platform)) one('.library-search kbd').textContent = 'Ctrl K';
  const controls = document.createElement('div');
  controls.className = 'desk-library-tools';
  controls.innerHTML = '<select aria-label="Reading status"><option value="all">All titles</option><option value="reading">Reading</option><option value="favorites">Favorites</option></select><input aria-label="Book cover size" title="Book cover size" type="range" min="124" max="228" step="4">';
  const status = controls.querySelector('select')!;
  status.onchange = () => { filter = status.value as typeof filter; render(); };
  const size = controls.querySelector('input')!;
  size.value = String(prefs.size);
  size.oninput = () => { prefs.size = Number(size.value); update(); };
  size.onchange = save;
  const grid = button('Grid view', LayoutGrid, () => { prefs.list = false; save(); update(); });
  const list = button('List view', List, () => { prefs.list = true; save(); update(); });
  controls.append(grid, list);
  one('.library-toolbar').append(controls);
  function update() {
    root.classList.toggle('desk-rail', prefs.collapsed);
    root.classList.toggle('desk-list', prefs.list);
    root.style.setProperty('--desk-size', size.value + 'px');
    size.hidden = prefs.list;
    pressed(toggle, prefs.collapsed);
    pressed(grid, !prefs.list);
    pressed(list, prefs.list);
  }
  update();
}

export function decorateBook(card: HTMLElement, bookId: string, render: () => void) {
  const fav = button('Favorite', Star, () => {
    prefs.favorites = prefs.favorites.includes(bookId)
      ? prefs.favorites.filter(v => v !== bookId) : [...prefs.favorites, bookId];
    save();
    pressed(fav, prefs.favorites.includes(bookId));
    if (filter === 'favorites') render();
  });
  fav.addEventListener('click', e => e.stopPropagation());
  fav.classList.add('desk-star');
  pressed(fav, prefs.favorites.includes(bookId));
  card.append(fav);
  card.tabIndex = 0;
  card.onkeydown = e => {
    if (e.target === card && e.key === 'Enter') { e.preventDefault(); card.click(); }
  };
  const img = card.querySelector('img');
  if (img) {
    img.loading = 'lazy';
    img.decoding = 'async';
    if (!img.complete) {
      img.classList.add('desk-loading');
      img.onload = img.onerror = () => img.classList.remove('desk-loading');
    }
  }
}

let lastCover: string | undefined;
export function resume(image: string | undefined, fallback: string, author: string) {
  const hero = id('continue-reading');
  const cover = id('continue-cover');
  id('continue-meta').textContent = author;
  cover.classList.toggle('desk-art', !!image);
  cover.style.backgroundImage = image ? 'url("' + image + '")' : '';
  if (lastCover && image === lastCover) return;
  lastCover = image;
  hero.style.setProperty('--desk-tint', fallback);
  if (!image?.startsWith('data:image/')) return;
  const img = new Image();
  img.onload = () => {
    if (image !== lastCover) return;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(img, 0, 0, 1, 1);
    const [r,g,b] = ctx.getImageData(0,0,1,1).data;
    hero.style.setProperty('--desk-tint', `rgb(${r},${g},${b})`);
  };
  img.src = image;
}

function toolbar(notify: (s: string) => void) {
  const bar = one('.reader-toolbar');
  const menu = document.createElement('div');
  menu.className = 'desk-menu';
  menu.hidden = true;
  const more = button('More reading tools', Ellipsis, () => show(menu.hidden));
  function show(on: boolean) {
    menu.hidden = !on;
    more.setAttribute('aria-expanded', String(on));
  }
  for (const name of ['focus-mode-btn','ai-export-btn','pdf-dict-btn','pdf-speak-btn','mark-read-btn','open-original-btn','theme-btn']) {
    const b = id(name);
    const text = document.createElement('span');
    text.textContent = b.title.split(' — ')[0].split(' (copy it')[0];
    b.append(text);
    menu.append(b);
  }
  const full = button('Toggle fullscreen', Maximize, async () => {
    try {
      if (isTauri()) {
        const win = getCurrentWindow();
        const next = !(await win.isFullscreen());
        await win.setFullscreen(next);
        root.classList.toggle('desk-full', next);
        pressed(full, next);
      } else if (document.fullscreenElement) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch { notify('Fullscreen is unavailable in this window.'); }
  });
  full.append('Fullscreen');
  menu.append(full);
  bar.append(more, menu);
  show(false);
  menu.addEventListener('click', () => show(false));
  document.addEventListener('pointerdown', e => {
    if (!more.contains(e.target as Node) && !menu.contains(e.target as Node)) show(false);
  });
  let menuEscape = false;
  document.addEventListener('keyup', e => {
    if (menuEscape && e.key === 'Escape') {
      menuEscape = false;
      e.stopImmediatePropagation();
    }
  }, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !menu.hidden) {
      menuEscape = true;
      e.stopImmediatePropagation(); e.preventDefault(); show(false); more.focus();
    }
  }, true);
  observe(root, () => {
    if (root.dataset.screen === 'library') {
      show(false);
      if (root.classList.contains('desk-full')) full.click();
      if (document.fullscreenElement === root) void document.exitFullscreen();
    }
  }, {attributes:true, attributeFilter:['data-screen']});
}

function audio(skip: Hooks['skip']) {
  const panel = id('tts-panel');
  const tune = id('tts-tune');
  const voice = id('tts-voice') as HTMLSelectElement;
  const engine = id('tts-engine') as HTMLSelectElement;
  const rate = id('tts-rate-slider') as HTMLInputElement;
  const tools = document.createElement('div');
  tools.className = 'desk-audio-tools';
  const details = button('Voice and playback settings', ChevronDown, () => id('tts-tune-btn').click());
  details.addEventListener('click', e => e.stopPropagation());
  details.classList.add('desk-voice');
  const label = document.createElement('span');
  details.prepend(label);
  function voiceName() {
    const opt = voice.selectedOptions[0];
    let name = opt?.textContent || engine.selectedOptions[0]?.textContent || 'Voice';
    if (engine.value === 'piper' && opt && !opt.disabled) {
      name = name.replace(/^[a-z]{2}[_-][A-Z]{2}[-_]/, '').replace(/[-_]/g,' ').replace(/\b\w/g, s => s.toUpperCase());
    }
    if (engine.value === 'voca') name = name.replace(/^Tiny Voca\s*·\s*/, '');
    label.textContent = name;
    details.title = name + ' · Voice and playback settings';
  }
  observe(voice, voiceName, { childList: true });
  voice.addEventListener('change', voiceName);
  observe(panel, voiceName);
  const mini = button('Compact player', Minimize, () => {
    prefs.mini = !prefs.mini; save(); compact();
  });
  function compact() {
    panel.classList.toggle('desk-mini', prefs.mini);
    pressed(mini, prefs.mini);
    mini.replaceChildren(icon(prefs.mini ? Maximize : Minimize));
  }
  compact();
  const speed = one('#tts-panel .focus-speed');
  const presets = document.createElement('div');
  presets.className = 'desk-presets';
  for (const v of [0.75,1,1.25,1.5,2]) {
    const b = document.createElement('button');
    b.textContent = v + '×';
    b.onclick = () => { rate.value = String(v); rate.dispatchEvent(new Event('input', { bubbles:true })); };
    presets.append(b);
  }
  rate.step = '0.05';
  const speedBtn = button('Playback speed', SlidersHorizontal, () => id('tts-tune-btn').click());
  speedBtn.addEventListener('click', e => e.stopPropagation());
  observe(id('tts-rate-label'), () => {
    speedBtn.replaceChildren(Number(rate.value) + '×');
    for (const b of presets.children) pressed(b as HTMLElement, b.textContent === speedBtn.textContent);
  }, {childList:true});
  const back = button('Back about 10 seconds', RotateCcw, () => skip(-10));
  const forward = button('Forward about 10 seconds', RotateCw, () => skip(10));
  for (const b of [back, forward]) {
    b.classList.add('desk-skip');
    b.append('10');
  }
  id('tts-prev').before(details, back);
  id('tts-next').after(forward);
  id('tts-tune-btn').before(speedBtn, mini);
  tools.append(engine, voice, id('tts-setup'), id('tts-natural-rate-label'), id('tts-hl-btn'), id('tts-tw-btn'), id('tts-cache-btn'));
  tune.prepend(tools, speed, presets);
}

function resizePanel(panel: HTMLElement) {
  const grip = document.createElement('div');
  grip.className = 'desk-grip';
  grip.role = 'separator';
  grip.setAttribute('aria-orientation', 'vertical');
  grip.setAttribute('aria-label', 'Panel width');
  grip.tabIndex = 0;
  function width(px: number) {
    prefs.width = Math.max(320, Math.min(620, px));
    root.style.setProperty('--desk-panel', prefs.width + 'px');
    grip.setAttribute('aria-valuenow', String(prefs.width));
  }
  grip.setAttribute('aria-valuemin','320');
  grip.setAttribute('aria-valuemax','620');
  width(prefs.width);
  grip.onpointerdown = e => { e.preventDefault(); grip.setPointerCapture(e.pointerId); };
  grip.onpointermove = e => {
    if (grip.hasPointerCapture(e.pointerId)) width(innerWidth - e.clientX);
  };
  grip.onlostpointercapture = save;
  grip.onkeyup = e => e.stopPropagation();
  grip.onkeydown = e => {
    if (!['ArrowLeft','ArrowRight'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    width(prefs.width + (e.key === 'ArrowLeft' ? 16 : -16)); save();
  };
  panel.prepend(grip);
}

interface Hooks {
  render: () => void;
  refresh: () => void;
  notify: (message: string) => void;
  translate: (word: string) => Promise<string>;
  chat: () => void;
  skip: (seconds: number) => void;
}
export function pinned() {
  return prefs.dock && root.dataset.layout !== 'minimal' && innerWidth >= 960 && !root.classList.contains('chat-docked');
}
function learning(hooks: Hooks) {
  const dict = id('dict-popover');
  const chat = id('chat-modal');
  const pin = button('Dock dictionary', PanelRight, () => {
    prefs.dock = !prefs.dock; save(); sync();
  });
  const head = document.createElement('div');
  head.className = 'desk-dict-head';
  head.append('Dictionary', pin);
  dict.prepend(head);
  const translate = document.createElement('button');
  translate.className = 'desk-translate';
  translate.textContent = 'Translate into Sinhala';
  const result = document.createElement('p');
  result.className = 'desk-sinhala';
  result.lang = 'si';
  let request = 0;
  translate.onclick = async () => {
    const token = ++request;
    translate.disabled = true;
    result.textContent = '…';
    try {
      const answer = await hooks.translate(id('dict-word').textContent || '');
      if (token === request) result.textContent = answer;
    } catch (e) {
      if (token === request) result.textContent = String(e);
    } finally { if (token === request) translate.disabled = false; }
  };
  const ask = document.createElement('button');
  ask.className = 'desk-translate';
  ask.textContent = 'Ask in AI chat';
  ask.onclick = () => {
    const word = id('dict-word').textContent;
    hooks.chat();
    if (chat.hidden) return;
    const input = id('chat-input') as HTMLTextAreaElement;
    if (!input.value) {
      input.value = 'How is “' + word + '” used here?';
      input.dispatchEvent(new Event('input'));
    }
    id('dict-close').click();
    input.focus();
  };
  dict.append(translate, result, ask);
  resizePanel(chat);
  resizePanel(dict);
  function sync() {
    pressed(pin, prefs.dock);
    pin.hidden = innerWidth < 960 || !chat.hidden || root.dataset.layout === 'minimal';
    root.classList.toggle('desk-dict', !dict.hidden && pinned());
  }
  observe(chat, sync);
  observe(root, sync, {attributes:true, attributeFilter:['data-layout']});
  observe(dict, () => {
    if (dict.hidden) request++;
    sync();
  });
  observe(id('dict-word'), () => {
    request++; result.textContent = ''; translate.disabled = false;
    dict.scrollTop = 0;
  }, {childList:true});
  window.addEventListener('resize', sync);
}

export function extras(meanings: { synonyms?: string[]; definitions: {example?: string; synonyms?: string[]}[] }[]) {
  const defs = meanings.flatMap(m => m.definitions);
  const words = [...new Set([...meanings, ...defs].flatMap(d => d.synonyms || []))].slice(0,10);
  const examples = defs.map(d => d.example).filter(Boolean).slice(0,4);
  for (const [name, text] of [['Synonyms', words.join(', ')], ['Examples', examples.join('\n\n')]]) {
    if (!text) continue;
    const box = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = name;
    box.append(summary, text);
    id('dict-meanings').append(box);
  }
}

export function pageTurn() {
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
    id('viewer').animate([{opacity:.78},{opacity:1}], {duration:170, easing:'ease-out'});
}

function milestones(notify: Hooks['notify']) {
  let prev = -1;
  observe(root, () => { prev = -1; }, {attributes:true, attributeFilter:['data-screen']});
  const fill = id('progress-fill');
  observe(fill, () => {
    const pct = parseFloat(fill.style.width);
    if (!Number.isFinite(pct) || root.dataset.screen !== 'reader') return;
    if (prev > 0 && pct - prev < 3 && [25,50,75,100].some(n => prev < n && pct >= n)) {
      notify(Math.floor(pct) + '% read');
    }
    prev = pct;
  }, {attributes:true, attributeFilter:['style']});
}


async function titleBar(notify: Hooks['notify']) {
  if (!isTauri() || !/Win/.test(navigator.platform)) return;
  const win = getCurrentWindow();
  const row = document.createElement('div');
  row.className = 'desk-title';
  row.hidden = true;
  const caption = document.createElement('div');
  caption.setAttribute('data-tauri-drag-region', '');
  caption.textContent = 'Read';
  row.append(caption, button('Minimize', Minus, () => void win.minimize()),
    button('Maximize or restore', Square, () => void win.toggleMaximize()),
    button('Close window', X, () => void win.close()));
  document.body.prepend(row);
  const label = document.createElement('label');
  const check = document.createElement('input');
  check.type = 'checkbox';
  label.append(check, ' Use compact window title bar');
  one('#settings-appearance .desk-paper').append(label);
  async function change(active: boolean) {
    check.disabled = true;
    try {
      await win.setDecorations(!active);
      row.hidden = !active;
      root.classList.toggle('desk-custom', active);
      prefs.customBar = active;
      save();
    } catch { notify('Could not switch the window title bar.'); }
    check.checked = !row.hidden;
    check.disabled = false;
  }
  check.onchange = () => void change(check.checked);
  if (prefs.customBar) await change(true);
}

export function install(hooks: Hooks) {
  fonts(document);
  one('[data-control="quicktheme"]').previousElementSibling!.textContent = 'App theme';
  const themeTitle = one('#settings-appearance .theme-grid').previousElementSibling!;
  themeTitle.querySelector('h3')!.textContent = 'App theme';
  themeTitle.querySelector('p')!.textContent = 'Choose the interface colors. The reading page can use its own palette.';
  one('[data-control="font"]').insertAdjacentHTML('beforeend',
    '<button data-value="source">Source Sans 3</button><button data-value="sinhala">සිංහල</button>');
  one('[data-control="quicktheme"]').parentElement!.after(paperControls(hooks.refresh));
  themeTitle.before(paperControls(hooks.refresh));
  const pdf=document.createElement('label');
  pdf.innerHTML='<span>PDF reader</span><select aria-label="PDF reader"><option value="read">Read · Study tools</option><option value="browser">Browser · Original viewer</option></select><small>Applies when opening a PDF.</small>';
  const choice=pdf.querySelector('select')!;
  choice.value=useBrowserPdf()?'browser':'read';
  choice.onchange=()=>localStorage.setItem(pdfKey,choice.value);
  one('#settings-appearance .desk-paper').append(pdf);
  setPaper();
  library(hooks.render);
  toolbar(hooks.notify);
  audio(hooks.skip);
  learning(hooks);
  milestones(hooks.notify);
  void titleBar(hooks.notify);
}
