// Interactive lessons: one HTML file with TeX equations, tap-to-open answers and
// live figures (format: docs/lessons.md; e-reader version: sync-server/lesson-epub.mjs).
//
// A lesson comes from outside the app, and this page holds the reader's sign-in and
// keys. So the text is cleaned of everything that can run or imitate the app, and the
// interactive parts are added here. Only a live figure runs the lesson's own script,
// each in a frame with no access to this page, its storage, or the network.
import DOMPurify from 'dompurify';
import katex from 'katex';
import 'katex/dist/katex.min.css';                          // the fonts, which only a whole page can load
import katexCss from 'katex/dist/katex.min.css?inline';     // the layout, for the equations' shadow roots
import './lesson.css';
// @ts-expect-error plain ESM helper with no type declarations
import { splitMath, spokenTex, texMacros, TEX_OPTIONS } from '../../sync-server/lesson-math.mjs';

const parse = (source: string) => new DOMParser().parseFromString(source, 'text/html');
const metaOf = (doc: Document, name: string) => doc.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content.trim() || '';

export function lessonInfo(source: string): { title: string; author: string } {
  const doc = parse(source);
  return { title: doc.title.trim() || doc.querySelector('h1')?.textContent?.trim() || '', author: metaOf(doc, 'author') };
}

/** Class names with a meaning here. Any other could pick up the app's own styles. */
const CLASSES = new Set(['steps', 'choices', 'live', 'note']);

function clean(doc: Document): DocumentFragment {
  const body = DOMPurify.sanitize(doc.body.innerHTML, {
    USE_PROFILES: { html: true, svg: true, svgFilters: true, mathMl: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'select', 'textarea', 'dialog', 'audio', 'video', 'canvas', 'image', 'feImage'],
    FORBID_ATTR: ['style', 'name', 'slot', 'part', 'tabindex', 'role', 'popover', 'popovertarget', 'autofocus', 'hidden', 'srcset', 'background'],
    ALLOW_DATA_ATTR: false,
    ADD_ATTR: ['data-correct', 'data-note', 'data-live', 'data-height'],
    RETURN_DOM_FRAGMENT: true,
  }) as unknown as DocumentFragment;
  for (const node of body.querySelectorAll('*')) {
    const keep = [...node.classList].filter(c => CLASSES.has(c));
    if (keep.length) node.setAttribute('class', keep.join(' ')); else node.removeAttribute('class');
    // The app finds its own parts by id, so a lesson's ids get a prefix, and so do links to them.
    if (node.id) node.id = 'lesson-' + node.id;
    for (const a of [...node.attributes]) {
      if (a.name === 'href' && a.value.startsWith('#')) a.value = '#lesson-' + a.value.slice(1);
      else if (a.value.includes('url(')) a.value = a.value.replace(/url\(\s*(['"]?)#/g, 'url($1#lesson-');
    }
    if (node instanceof HTMLAnchorElement && !node.getAttribute('href')?.startsWith('#')) { node.target = '_blank'; node.rel = 'noopener noreferrer'; }
  }
  // Into this page's document before equations are added: moving them there later would drop their style sheet.
  return document.adoptNode(body);
}

/* ------------------------------------------------------------ equations */

let katexSheet: CSSStyleSheet | undefined;

/**
 * An equation. What is drawn sits in a shadow root, and the element's own text is the
 * equation in words: read-aloud, search and chat get those, and saved highlights,
 * which count characters, don't depend on how KaTeX draws.
 */
function equation(tex: string, display: boolean, macros: Record<string, string>): HTMLElement {
  const host = document.createElement('span');
  host.className = display ? 'lesson-math display' : 'lesson-math';
  let drawn: string;
  try { drawn = katex.renderToString(tex, { ...TEX_OPTIONS, output: 'html', displayMode: display, throwOnError: true, macros }); }
  catch (err) {
    console.warn('Equation not understood:', tex, err);
    const code = document.createElement('code');
    code.textContent = tex;
    return code;
  }
  host.textContent = spokenTex(tex);
  if (!katexSheet) {
    katexSheet = new CSSStyleSheet();
    katexSheet.replaceSync(katexCss.replace(/@font-face\s*{[^}]*}/g, '') +
      `:host{position:relative}.say{position:absolute;inset:0;overflow:hidden;opacity:0;font-size:.3em;line-height:1;pointer-events:none}
       .katex-display{margin:0}:host(.broken) .katex-display>.katex{white-space:normal}:host(.broken) .katex-base{margin:.2em 0}`);
  }
  const root = host.attachShadow({ mode: 'open' });
  root.adoptedStyleSheets = [katexSheet];
  root.innerHTML = `<span aria-hidden="true">${drawn}</span><span class="say"><slot></slot></span>`;
  return host;
}

function drawEquations(root: Node, macros: Record<string, string>): void {
  root.normalize();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (/\\[([]|\$\$/.test(node.data) && !node.parentElement?.closest('pre, code, kbd, samp, svg, math')) texts.push(node);
  }
  for (const node of texts) {
    const parts = splitMath(node.data) as { text?: string; tex?: string; display?: boolean }[];
    if (!parts.some(p => p.tex !== undefined)) continue;
    node.replaceWith(...parts.map(p => p.tex === undefined ? p.text! : equation(p.tex, !!p.display, macros)));
  }
}

/**
 * A long equation gets a little smaller to fit. When that is not enough it breaks into
 * lines at its relations and sums, and only what cannot break (a wide matrix) gets
 * smaller still, and in the end slides sideways.
 */
const SMALL = .8, SMALLEST = .66;

function fitEquations(container: HTMLElement, changed: () => void): () => void {
  const waiting = new Set<HTMLElement>();
  let frame = 0;
  const fit = () => {
    frame = 0;
    const shown = [...waiting].filter(e => e.clientWidth > 0);
    waiting.clear();
    const before = shown.map(e => e.style.getPropertyValue('--fit'));
    const room = (list: HTMLElement[]) => list.map(e => e.clientWidth / e.scrollWidth);
    const size = (e: HTMLElement, to: number) => {
      if (to >= .999) return;
      e.style.setProperty('--fit', Math.max(SMALLEST, Math.floor(to * 100) / 100).toFixed(2));
      e.classList.toggle('long', to < SMALLEST);
    };
    shown.forEach(e => { e.style.removeProperty('--fit'); e.classList.remove('long', 'broken'); });
    const whole = room(shown);
    const broken = shown.filter((_, i) => whole[i] < SMALL);
    shown.forEach((e, i) => { if (whole[i] >= SMALL) size(e, whole[i]); });
    broken.forEach(e => { e.classList.add('broken'); e.style.setProperty('--fit', '.9'); });
    const lines = room(broken);
    broken.forEach((e, i) => size(e, lines[i] >= .999 ? .9 : lines[i] * .9));
    if (shown.some((e, i) => e.style.getPropertyValue('--fit') !== before[i])) changed();
  };
  const ask = (list: Iterable<HTMLElement>) => { for (const e of list) waiting.add(e); frame ||= requestAnimationFrame(fit); };
  const all = [...container.querySelectorAll<HTMLElement>('.lesson-math.display')];
  // Runs at first, when the width or text size changes, and when a step shows an equation.
  // A closed answer already has a size, so opening one is no change of size and needs its own call.
  // The parts of each equation are watched too: they change size when the maths fonts arrive.
  const sizes = new ResizeObserver(entries => ask(entries.map(({ target }) => {
    const root = target.getRootNode();
    return (root instanceof ShadowRoot ? root.host : target) as HTMLElement;
  })));
  for (const e of all) { sizes.observe(e); e.shadowRoot?.querySelectorAll('.katex-base').forEach(b => sizes.observe(b)); }
  container.addEventListener('toggle', e => ask((e.target as Element).querySelectorAll<HTMLElement>('.lesson-math.display')), true);
  return () => { cancelAnimationFrame(frame); sizes.disconnect(); };
}

/* ------------------------------------------------------------ steps and choices */

function control(label: string, press: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'lesson-btn';
  // Drawn by the style sheet: text here would count as part of the lesson.
  button.setAttribute('aria-label', label);
  button.addEventListener('click', press);
  return button;
}

/** <ol class="steps">: a derivation, one line at a time. */
function openSteps(list: HTMLElement, changed: () => void): void {
  const steps = [...list.children] as HTMLElement[];
  if (steps.length < 2) return;
  steps.slice(1).forEach(s => { s.hidden = true; });
  const bar = document.createElement('div');
  bar.className = 'lesson-bar';
  const show = (n: number) => {
    const waiting = steps.filter(s => s.hidden);
    waiting.slice(0, n).forEach(s => { s.hidden = false; });
    if (waiting.length <= n) bar.hidden = true;
    changed();
  };
  bar.append(control('Next step', () => show(1)), control('Show all', () => show(steps.length)));
  list.after(bar);
}

/** <ul class="choices">: tap an answer to see whether it is right, and why. */
function openChoices(list: HTMLElement, macros: Record<string, string>, changed: () => void): void {
  for (const item of [...list.children] as HTMLElement[]) {
    const right = item.hasAttribute('data-correct');
    const note = document.createElement('small');
    note.className = 'lesson-why';
    note.hidden = true;
    note.append(` ${right ? 'Right.' : 'Not this one.'} ${item.dataset.note || ''}`);
    drawEquations(note, macros);
    item.append(note);
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    const choose = () => {
      item.classList.add(right ? 'right' : 'wrong');
      note.hidden = false;
      changed();
    };
    item.addEventListener('click', e => { if (!(e.target as Element).closest('a')) choose(); });
    item.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); choose(); } });
  }
}

/* ------------------------------------------------------------ live figures */

const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";
// Runs before the lesson's script: colours, `root` to draw in, and the height reported back.
const FRAME_START = `const root=document.getElementById('root');
addEventListener('message',e=>{if(e.source!==parent||!e.data||!e.data.colors)return;for(const k in e.data.colors)document.documentElement.style.setProperty(k,e.data.colors[k]);dispatchEvent(new Event('themechange'));parent.postMessage({here:true},'*')});
new ResizeObserver(()=>parent.postMessage({height:Math.ceil(root.getBoundingClientRect().height)},'*')).observe(root);
addEventListener('error',()=>parent.postMessage({failed:true},'*'));`;

const colors = () => {
  const css = getComputedStyle(document.documentElement);
  return { '--ink': css.getPropertyValue('--text').trim(), '--paper': css.getPropertyValue('--bg').trim(), '--accent': css.getPropertyValue('--accent').trim() };
};

/** Shows the figure's script at work in place of its still picture. Returns a function that ends it. */
function openLive(figure: HTMLElement, script: string, changed: () => void): () => void {
  const still = [...figure.children]   // a drawing has no .hidden, so the attribute is set
   .filter(c => c.tagName !== 'FIGCAPTION');
  const frame = document.createElement('iframe');
  frame.className = 'lesson-frame';
  frame.setAttribute('sandbox', 'allow-scripts');      // no allow-same-origin: the frame is a stranger to this page
  frame.referrerPolicy = 'no-referrer';
  frame.title = figure.querySelector('figcaption')?.textContent?.trim() || 'Interactive figure';
  frame.style.height = `${Math.min(1200, Math.max(60, Number(figure.dataset.height) || 240))}px`;
  let loads = 0, silent = 0;
  const stop = () => { clearTimeout(silent); removeEventListener('message', hear); themes.disconnect(); };
  const giveUp = () => { stop(); frame.remove(); still.forEach(s => s.removeAttribute('hidden')); changed(); };
  const paint = () => frame.contentWindow?.postMessage({ colors: colors() }, '*');
  const hear = (e: MessageEvent) => {
    if (e.source !== frame.contentWindow || !e.data) return;
    if (e.data.here) clearTimeout(silent);
    if (e.data.failed) { console.warn('A live figure stopped with an error; showing its still picture.'); giveUp(); return; }
    const height = Number(e.data.height);
    if (height > 0 && Math.abs(height - frame.clientHeight) > 1) { frame.style.height = `${Math.min(2000, Math.max(40, height))}px`; changed(); }
  };
  const themes = new MutationObserver(paint);
  addEventListener('message', hear);
  themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-appearance'] });
  // A second load, or no answer after the first, means the script went to another page.
  frame.addEventListener('load', () => {
    if (++loads > 1) { giveUp(); return; }
    silent = window.setTimeout(giveUp, 4000);
    paint();
  });
  const vars = Object.entries(colors()).map(([k, v]) => `${k}:${v.replace(/[<>{};]/g, '')}`).join(';');
  // Inside a script element only "</script" and "<!--" could end or change it.
  const safe = script.replace(/<\/(?=script)/gi, '<\\/').replace(/<!--/g, '<\\!--');
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}">
<meta name="viewport" content="width=device-width"><style>:root{${vars}}html,body{margin:0;overflow:hidden;background:transparent;color:var(--ink);font:16px/1.4 system-ui,sans-serif}#root{display:flow-root;max-width:620px;margin:auto}input[type=range]{width:100%;margin:0;accent-color:var(--accent)}svg,canvas{display:block;max-width:100%;max-height:340px;margin:auto;touch-action:none}</style></head>
<body><div id="root"></div><script>${FRAME_START}</script><script>${safe}</script></body></html>`;
  still.forEach(s => s.setAttribute('hidden', ''));
  figure.prepend(frame);
  return stop;
}

/* ------------------------------------------------------------ the lesson */

/**
 * Draws a lesson into `container`. `changed` is called whenever something opened or
 * grew, as the pages of the Book layout then have to be made again; `goTo` follows a
 * link inside the lesson. Returns a function that ends the live figures.
 */
export function renderLesson(container: HTMLElement, source: string, changed: () => void, goTo: (target: HTMLElement) => void): () => void {
  const doc = parse(source);
  const macros = texMacros(metaOf(doc, 'tex-macros')) as Record<string, string>;
  const scripts: string[] = [];
  doc.querySelectorAll('[data-live]').forEach(n => n.removeAttribute('data-live'));
  for (const figure of doc.querySelectorAll('figure.live')) {
    const code = [...figure.querySelectorAll('script:not([src])')].map(s => s.textContent || '').join('\n;\n');
    if (code.trim()) figure.setAttribute('data-live', String(scripts.push(code) - 1));
  }
  const body = clean(doc);
  drawEquations(body, macros);
  container.classList.add('lesson');
  container.replaceChildren(body);
  container.querySelectorAll<HTMLElement>('ol.steps, ul.steps').forEach(l => openSteps(l, changed));
  container.querySelectorAll<HTMLElement>('ol.choices, ul.choices').forEach(l => openChoices(l, macros, changed));
  container.addEventListener('toggle', changed, true);
  container.addEventListener('click', e => {
    const link = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link) return;
    e.preventDefault();
    const target = [...container.querySelectorAll<HTMLElement>('[id]')].find(n => '#' + n.id === link.getAttribute('href'));
    if (!target) return;
    for (let p = target.closest('details'); p; p = p.parentElement?.closest('details') ?? null) p.open = true;
    goTo(target);
  });
  const stops = [...container.querySelectorAll<HTMLElement>('figure[data-live]')]
    .map(f => openLive(f, scripts[Number(f.dataset.live)] || '', changed));
  stops.push(fitEquations(container, changed));
  return () => stops.forEach(stop => stop());
}
