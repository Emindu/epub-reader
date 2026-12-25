/* The library as a 3D bookshelf. Books stand spine out, as thick as they are
   long, bound in cloth or leather coloured from their covers. Choosing one
   pulls it off the shelf, turns it to face you and opens it. */

export interface ShelfBook {
  id: string;
  title: string;
  author: string;
  kind: 'epub' | 'pdf' | 'text' | 'article';
  pages: number;
  progress: number;
  finished: boolean;
  cloud: boolean;
  /** Binding colour when there is no cover to take one from. */
  color: string;
  /** Puts the cover picture into `target` when it scrolls into view. */
  cover(target: HTMLElement): void;
  open(): Promise<void>;
}

type RGB = [number, number, number];
const hash = (s: string, salt: number) => {
  let h = salt * 2654435761 >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return ((h ^ h >>> 15) >>> 0) / 4294967296;
};
const css = (c: RGB) => `rgb(${c.map(Math.round).join(' ')})`;

/* ---- Materials --------------------------------------------------------- */
function tile(size: number, paint: (u: number, v: number) => [number, number]): string {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const x = c.getContext('2d')!, img = x.createImageData(size, size);
  for (let v = 0; v < size; v++) for (let u = 0; u < size; u++) {
    const [light, alpha] = paint(u, v), i = (v * size + u) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = light;
    img.data[i + 3] = alpha * 255;
  }
  x.putImageData(img, 0, 0);
  return `url(${c.toDataURL()})`;
}

function materials(): Record<'cloth' | 'leather', string> {
  let seed = 5;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // Cloth: threads passing over and under one another.
  const slub = Array.from({ length: 48 }, () => 0.6 + 0.8 * rnd());
  const cloth = tile(48, (u, v) => {
    const over = (Math.floor(u / 2) + Math.floor(v / 2)) % 2 === 0;
    const edge = over ? v % 2 : u % 2;
    return [edge ? 0 : 255, (edge ? 0.2 : 0.11) * (over ? slub[Math.floor(v / 2)] : slub[24 + Math.floor(u / 2)])];
  });
  // Leather: small rounded cells with dark creases between them.
  const size = 96;
  const cells = Array.from({ length: 210 }, () => [rnd() * size, rnd() * size]);
  const leather = tile(size, (u, v) => {
    let a = 1e9, b = 1e9, ax = 0, ay = 0;
    for (const [cx, cy] of cells) {
      let dx = u - cx, dy = v - cy;
      dx -= Math.round(dx / size) * size;
      dy -= Math.round(dy / size) * size;
      const d = dx * dx + dy * dy;
      if (d < a) { b = a; a = d; ax = dx; ay = dy; } else if (d < b) b = d;
    }
    const crease = Math.sqrt(b) - Math.sqrt(a);
    if (crease < 1.1) return [0, 0.24 * (1 - crease / 1.1) + 0.05];
    const lit = -(ax + ay) / 9;
    return lit > 0 ? [255, Math.min(0.2, lit * 0.16)] : [0, Math.min(0.2, -lit * 0.16)];
  });
  return { cloth, leather };
}
let made: ReturnType<typeof materials> | null = null;

/** The colour a binder would match to a cover: strong rather than average. */
function clothFrom(img: HTMLImageElement): RGB | null {
  const c = document.createElement('canvas');
  c.width = c.height = 16;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  try {
    x.drawImage(img, 0, 0, 16, 16);
    const d = x.getImageData(0, 0, 16, 16).data;
    const bins = new Map<number, [number, number, number, number]>();
    for (let i = 0; i < d.length; i += 4) {
      const hi = Math.max(d[i], d[i + 1], d[i + 2]), lo = Math.min(d[i], d[i + 1], d[i + 2]);
      const weight = 0.12 + (hi ? (hi - lo) / hi : 0) * (hi / 255);
      const key = (d[i] >> 6) * 16 + (d[i + 1] >> 6) * 4 + (d[i + 2] >> 6);
      const b = bins.get(key) || [0, 0, 0, 0];
      b[0] += d[i] * weight; b[1] += d[i + 1] * weight; b[2] += d[i + 2] * weight; b[3] += weight;
      bins.set(key, b);
    }
    const best = [...bins.values()].sort((a, b) => b[3] - a[3])[0];
    return bound([best[0] / best[3], best[1] / best[3], best[2] / best[3]]);
  } catch { return null; }
}
const lightness = (c: RGB) => (c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11) / 255;
/** Keeps bindings within the range of real dyed cloth and hide. */
function bound(c: RGB): RGB {
  const l = lightness(c);
  if (l > 0.62) return c.map(v => v * 0.62 / l) as RGB;
  if (l < 0.13) return c.map(v => v + (0.13 - l) * 255) as RGB;
  return c;
}
function parse(color: string): RGB {
  const n = parseInt(color.replace('#', ''), 16);
  return [n >> 16 & 255, n >> 8 & 255, n & 255];
}

/* ---- One book ---------------------------------------------------------- */
interface Size { t: number; h: number; d: number }
function sizeOf(b: ShelfBook, scale: number): Size {
  const r = hash(b.id, 3);
  const h = b.kind === 'article' ? 138 + r * 16 : b.kind === 'pdf' ? 184 + r * 16 : 162 + r * 30;
  const thin = b.kind === 'article' ? 13 : 19;
  return {
    t: Math.round(Math.max(thin, Math.min(58, thin - 4 + b.pages * 0.088)) * scale),
    h: Math.round(h * scale), d: Math.round(h * 0.66 * scale),
  };
}
const bindingOf = (b: ShelfBook) => b.kind === 'article' ? 'paper' : b.kind === 'text' || hash(b.id, 7) > 0.42 ? 'cloth' : 'leather';

function dye(node: HTMLElement, c: RGB): void {
  node.style.setProperty('--dye', css(c));
  node.dataset.foil = lightness(c) > 0.5 ? 'dark' : 'gold';
}

/** Title and author lettered as large as this spine has room for. */
function spine(b: ShelfBook, { t, h }: Pick<Size, 't' | 'h'>): HTMLElement {
  const s = document.createElement('span');
  s.className = 'sb-face sb-spine';
  const title = document.createElement('span');
  title.className = 'sb-title';
  title.textContent = b.title;
  s.append(title);
  const by = b.author.split(/[,&;]/)[0].trim().split(/\s+/).pop() || '';
  const signed = !!by && b.kind !== 'article' && t >= 22 && by.length * 7.4 < h * 0.36;
  const room = h - (bindingOf(b) === 'leather' ? 58 : 34) - (signed ? by.length * 7.4 + 8 : 0);
  const need = b.title.length * 0.5;
  const lines = t >= 34 && need * 13 > room ? 2 : 1;
  const size = Math.max(9, Math.min(t < 22 ? 11 : 14, room * lines * (lines > 1 ? 0.86 : 1) / need, (t - 5) / lines / 1.1));
  title.style.setProperty('--fs', `${size.toFixed(1)}px`);
  if (lines > 1 && need * size <= room * 2 * 0.9) title.dataset.two = '';
  if (signed) {
    const name = document.createElement('span');
    name.className = 'sb-author';
    name.textContent = by;
    s.append(name);
  }
  return s;
}

/* ---- The shelves ------------------------------------------------------- */
export class Bookshelf {
  private books: ShelfBook[] = [];
  private width = 0;
  private watch: ResizeObserver;
  private covers = new Map<string, HTMLImageElement>();
  private busy = false;

  constructor(private root: HTMLElement) {
    this.watch = new ResizeObserver(() => {
      if (root.clientWidth && Math.abs(root.clientWidth - this.width) > 4 && !this.busy) this.build();
    });
    this.watch.observe(root);
  }

  show(books: ShelfBook[]): void {
    this.books = books;
    if (!this.busy) this.build();
  }

  private build(): void {
    const { root } = this;
    this.width = root.clientWidth;
    if (!this.width) return;
    if (!made) {
      made = materials();
      document.documentElement.style.setProperty('--cloth', made.cloth);
      document.documentElement.style.setProperty('--leather', made.leather);
    }
    const narrow = this.width < 560;
    const scale = narrow ? 0.88 : 1;
    const room = this.width - (narrow ? 36 : 76);
    root.replaceChildren();
    let row: HTMLElement | null = null, used = 0, tallest = 0;
    const finish = (last = false) => {
      if (!row) return;
      row.style.setProperty('--tall', `${tallest}px`);
      // A row with space left at the end lets its last book lean on the others.
      const end = row.lastElementChild as HTMLElement | null;
      if (last && end && row.childElementCount > 2 && room - used > 60) end.classList.add('leans');
    };
    for (const b of this.books) {
      const size = sizeOf(b, scale);
      if (!row || used + size.t + 2 > room) {
        finish();
        const shelf = document.createElement('div');
        shelf.className = 'shelf';
        row = document.createElement('div');
        row.className = 'shelf-row';
        const board = document.createElement('div');
        board.className = 'shelf-board';
        board.innerHTML = '<span class="shelf-label" aria-hidden="true"></span>';
        shelf.append(row, board);
        root.append(shelf);
        used = 0; tallest = 0;
      }
      row.append(this.book(b, size));
      used += size.t + 2;
      tallest = Math.max(tallest, size.h);
    }
    finish(true);
  }

  private book(b: ShelfBook, { t, h, d }: Size): HTMLElement {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'sb';
    node.dataset.binding = bindingOf(b);
    if (t < 22) node.dataset.slim = '';
    const state = b.finished ? 'finished' : b.progress > 0 ? `${Math.round(b.progress * 100)}% read` : b.cloud ? 'in your cloud library' : 'not started';
    node.setAttribute('aria-label', `Open ${b.title}${b.author ? ` by ${b.author}` : ''}, ${state}`);
    node.style.cssText = `--t:${t}px;--h:${h}px;--d:${d}px`;
    dye(node, bound(parse(b.color)));
    const box = document.createElement('span');
    box.className = 'sb-box';
    box.append(spine(b, { t, h }));
    for (const side of ['front', 'back', 'top']) {
      const f = document.createElement('span');
      f.className = `sb-face sb-${side}`;
      box.append(f);
    }
    if (b.progress > 0 && !b.finished) {
      const ribbon = document.createElement('span');
      ribbon.className = 'sb-ribbon';
      ribbon.style.setProperty('--at', String(b.progress));
      box.append(ribbon);
    }
    node.append(box);

    // Holds the cover picture, unseen, until the book is pulled out.
    const probe = document.createElement('span');
    probe.className = 'sb-probe';
    node.append(probe);
    const known = this.covers.get(b.id);
    const useCover = (img: HTMLImageElement) => {
      this.covers.set(b.id, img);
      if (b.kind === 'article') return;
      const c = clothFrom(img);
      if (c) dye(node, c);
    };
    if (known) useCover(known);
    else {
      probe.addEventListener('load', e => useCover(e.target as HTMLImageElement), true);
      b.cover(probe);
    }

    const label = () => node.closest('.shelf')?.querySelector<HTMLElement>('.shelf-label');
    const say = () => { const l = label(); if (l) { l.textContent = [b.title, b.author, state].filter(Boolean).join('  ·  '); l.classList.add('on'); } };
    const hush = () => label()?.classList.remove('on');
    node.addEventListener('pointerenter', say);
    node.addEventListener('focus', say);
    node.addEventListener('pointerleave', hush);
    node.addEventListener('blur', hush);
    node.addEventListener('click', () => void this.pull(node, b));
    return node;
  }

  /** Off the shelf, round to face the reader, and open. */
  private async pull(node: HTMLElement, b: ShelfBook): Promise<void> {
    if (this.busy) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !node.animate) { await b.open(); return; }
    this.busy = true;
    const from = node.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    const H = Math.min(vh * 0.64, 560, vw * 1.05), W = Math.round(H * 0.68);
    const T = Math.max(12, Math.round(from.width * H / from.height));
    const scene = document.createElement('div');
    scene.className = 'pull';
    scene.setAttribute('aria-hidden', 'true');
    scene.innerHTML = `<div class="pull-dim"></div><div class="pull-book"><div class="pull-back"></div><div class="pull-edge head"></div><div class="pull-edge tail"></div><div class="pull-edge fore"></div><div class="pull-page"></div><div class="pull-cover"><div class="pull-face"></div><div class="pull-lining"></div></div></div>`;
    const body = scene.querySelector<HTMLElement>('.pull-book')!;
    body.style.cssText = `--t:${T}px;--h:${H}px;--w:${W}px;--dye:${node.style.getPropertyValue('--dye')}`;
    body.dataset.binding = node.dataset.binding;
    body.dataset.foil = node.dataset.foil;
    if (node.dataset.slim !== undefined) body.dataset.slim = '';
    const s = spine(b, { t: node.offsetWidth, h: node.offsetHeight });
    s.classList.add('pull-spine');
    s.style.setProperty('--grow', String(H / from.height));
    body.append(s);
    const face = scene.querySelector<HTMLElement>('.pull-face')!;
    const cover = this.covers.get(b.id);
    if (cover) {
      const img = new Image();
      img.alt = '';
      img.src = cover.src;
      face.append(img);
    } else {
      const t = document.createElement('span'), a = document.createElement('span');
      t.className = 'pull-title'; t.textContent = b.title;
      a.className = 'pull-author'; a.textContent = b.author;
      face.append(t, a);
    }
    document.body.append(scene);
    node.style.visibility = 'hidden';

    const k = from.height / H;
    const x = from.left + from.width / 2 - vw / 2, y = from.top + from.height / 2 - vh / 2;
    const deep = -W / 2 * k;
    const pose = (px: number, py: number, pz: number, size: number, turn: number, tip = 0) =>
      `translate3d(${px}px,${py}px,${pz}px) scale3d(${size},${size},${size}) rotateX(${tip}deg) rotateY(${turn}deg)`;
    const ease = 'cubic-bezier(.45,.05,.25,1)';
    scene.querySelector('.pull-dim')!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 520, fill: 'forwards', easing: 'ease-in' });
    const out = body.animate([
      { transform: pose(x, y, deep, k, 90), easing: 'cubic-bezier(.4,0,.6,1)' },
      { transform: pose(x * 0.94, y * 0.94 - 6, deep + 130, k, 90, -3), offset: 0.3, easing: ease },
      { transform: pose(0, 0, 0, 1, 0) },
    ], { duration: 980, fill: 'forwards' });
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
    // The reader loads behind the scene, which is opaque by now.
    await wait(600);
    const opened = b.open().catch(() => {});
    await out.finished.catch(() => {});
    await wait(90);
    const swing = { duration: 760, fill: 'forwards' as const, easing: 'cubic-bezier(.5,0,.3,1)' };
    scene.querySelector('.pull-cover')!.animate([{ transform: 'translateZ(calc(var(--t) / 2)) rotateY(0deg)' }, { transform: 'translateZ(calc(var(--t) / 2)) rotateY(-176deg)' }], swing);
    body.animate([{ transform: pose(0, 0, 0, 1, 0) }, { transform: pose(W * 0.55, 0, 120, 1.1, 0) }], swing);
    await Promise.all([wait(700), opened]);
    await scene.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, fill: 'forwards' }).finished.catch(() => {});
    scene.remove();
    node.style.visibility = '';
    this.busy = false;
  }
}
