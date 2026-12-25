/* PDFs in the Book layout: each page of the file is a printed page of the open
   book. The print itself goes onto the paper's own canvas (book-view.ts), so it
   takes on the paper chosen for the book and turns with it. Over it lies the
   file's text, unseen but selectable, with its links and saved annotations.
   Read-aloud, annotations and AI access are the ones the PDF viewer uses. */

import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { TextLayerBuilder } from 'pdfjs-dist/web/pdf_viewer.mjs';
import viewerCss from 'pdfjs-dist/web/pdf_viewer.css?inline';
import { ChevronLeft, ChevronRight, X } from 'lucide';
import { annotations } from '../../src/pdf/annotations';
import { pdfAccess } from '../../src/pdf/access';
import { button, element, type Hooks } from '../../src/pdf/common';
import { extractor } from '../../src/pdf/flow';
import type { StudyReader } from '../../src/pdf/reader';
import { narration } from '../../src/pdf/speech';
import type { BookStage, PrintedPages, TurnDir } from './book-view';
import '../../src/pdf/reader.css';
import './book-pdf.css';

type Side = 'left' | 'right';
type Rect = { x: number; y: number; w: number; h: number };
interface Picture { canvas: HTMLCanvasElement; night?: HTMLCanvasElement; photos: Rect[] }
interface Sheet { div: HTMLElement; ready: Promise<void> }

const MAX_PIXELS = 12e6;
const wait = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

/** Height over width of the usual page. A few odd ones do not count. */
export async function pageRatio(doc: PDFDocumentProxy): Promise<number> {
  const n = doc.numPages, some = Math.min(n, 9);
  const at = new Set(Array.from({ length: some }, (_, i) => 1 + Math.round(i * (n - 1) / Math.max(1, some - 1))));
  const all = await Promise.all([...at].map(async p => {
    const v = (await doc.getPage(p)).getViewport({ scale: 1 });
    return v.height / v.width;
  }));
  all.sort((a, b) => a - b);
  return Math.max(0.4, Math.min(2.2, all[all.length >> 1]));
}

export class BookPdf implements PrintedPages {
  readonly reader: StudyReader;
  stage!: BookStage;
  private total: number;
  private page: number;              // where the reader is
  private open: number;              // a page of the opening that is showing
  private moves = 0;
  private seen = 0;
  private stop = new AbortController();
  private host = element('div', 'bp-host');
  private scroll = element('div', 'rp-scroll');
  private viewer = element('div', 'pdfViewer');
  private overlay = element('div', 'bp-notes');
  private pages = new Map<number, PDFPageProxy>();
  private pictures = new Map<number, Picture>();
  private sheets = new Map<number, Sheet>();
  private wanted = new Map<number, number>();
  private printing = false;
  private waiting: (() => void)[] = [];
  private notes: ReturnType<typeof annotations>;
  private voice: ReturnType<typeof narration>;

  constructor(container: HTMLElement, over: HTMLElement, private doc: PDFDocumentProxy, private hooks: Hooks, readonly ratio: number) {
    const { signal } = this.stop;
    this.total = doc.numPages;
    this.page = this.open = Math.max(1, Math.min(this.total, hooks.page));
    const style = element('style');
    style.textContent = `@scope (.bp-host) {${viewerCss.replace(/:root/g, ':scope')}}`;
    // Narration looks here for the reflowed text, which the Book layout has not got.
    const paper = element('div', 'rs-paper');
    paper.append(element('article'));
    paper.hidden = true;
    this.scroll.append(this.viewer);
    this.host.append(style, this.scroll, paper);
    container.replaceChildren(this.host);
    over.append(this.overlay);
    this.overlay.addEventListener('click', e => e.stopPropagation());

    const current = () => this.page, go = (n: number) => { void this.go(n); };
    const extract = extractor(doc);
    this.notes = annotations(this.overlay, this.viewer, element('div'), { ...hooks, seen: r => this.onScreen(r) }, signal,
      go, () => {}, () => this.stage?.refresh(), () => {});
    this.voice = narration(this.host, hooks, this.total, extract, () => 'auto', current, go, signal);
    const access = pdfAccess(this.host, hooks, this.total, this.notes, extract, current, go, signal);
    document.addEventListener('keydown', e => this.key(e), { signal, capture: true });
    this.reader = {
      addNote: this.notes.addNote, access, voice: this.voice, go,
      zoom: percent => this.stage.zoomTo(percent / 100),
      bookmarksChanged: () => {},
      focus: () => this.bare(document.documentElement.dataset.bookBare === undefined),
      destroy: () => this.destroy(),
    };
  }

  private destroy(): void {
    this.hooks.stopListening();
    this.stop.abort();
    this.bare(false);
    this.overlay.remove();
    this.host.remove();
    this.wanted.clear();
    this.pictures.clear();
    this.waiting.splice(0).forEach(done => done());
  }

  /** Hides the bars, leaving only the book. */
  private bare(on: boolean): void {
    if (on) { document.documentElement.dataset.bookBare = ''; this.hooks.notify('Press F or Esc to bring the bars back.'); }
    else delete document.documentElement.dataset.bookBare;
  }

  private key(e: KeyboardEvent): void {
    if (document.documentElement.dataset.screen !== 'reader' || document.querySelector('dialog[open],.modal-backdrop:not([hidden])')) return;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.openFind();
    } else if (e.key === 'Escape') {
      this.bare(false);
      this.closeFind();
      this.notes.reset();
    }
  }

  private onScreen(r: DOMRect): DOMRect {
    const { scene } = this.stage;
    const at = [scene.toScreen(r.left, r.top), scene.toScreen(r.right, r.top), scene.toScreen(r.left, r.bottom), scene.toScreen(r.right, r.bottom)];
    const xs = at.map(p => p.x), ys = at.map(p => p.y), x = Math.min(...xs), y = Math.min(...ys);
    return new DOMRect(x, y, Math.max(...xs) - x, Math.max(...ys) - y);
  }

  /* ---- Which pages are open. Page 1 is on the right, as in any book. ---- */
  private opening(n: number): Record<Side, number> {
    const inside = (p: number) => p >= 1 && p <= this.total ? p : 0;
    if (!this.stage?.spread) return { left: 0, right: n };
    return { left: inside(n - n % 2), right: inside(n - n % 2 + 1) };
  }
  private shown(n = this.open): number[] { const o = this.opening(n); return [o.left, o.right].filter(Boolean); }
  private neighbour(dir: TurnDir, n = this.open): number {
    const shown = this.shown(n);
    const next = dir === 'next' ? Math.max(...shown) + 1 : Math.min(...shown) - 1;
    return next < 1 || next > this.total ? 0 : dir === 'next' ? next : Math.min(...this.shown(next));
  }
  /** The last page in view, which is how far the reader has got. */
  get reached(): number { return Math.max(...this.shown()); }
  get label(): string { return this.shown().join('–'); }
  get position(): string { return String(this.shown()[0]); }

  /** Moves the pages by one opening. The book calls this while a leaf turns. */
  async step(dir: TurnDir): Promise<void> {
    const next = this.neighbour(dir);
    if (next) await this.show(next);
  }

  /** Shows a page, by turning to it when it is the next one along. */
  async go(n: number): Promise<void> {
    n = Math.max(1, Math.min(this.total, Math.round(n)));
    if (!Number.isFinite(n)) return;
    const here = this.shown();
    if (here.includes(n)) {
      this.moves++;
      this.arrived(n);
      this.voice.redraw();
      this.stage.showPage(this.opening(n).left === n ? 'left' : 'right');
      return;
    }
    this.page = n;
    const dir = n > this.open ? 'next' : 'prev';
    if (this.shown(this.neighbour(dir) || this.open).includes(n)) await this.stage.turn(dir, () => this.show(n));
    else { await this.show(n); this.stage.refresh(); }
    if (this.open === n) this.stage.showPage(this.opening(n).left === n ? 'left' : 'right');
  }

  async show(n: number): Promise<void> {
    const move = ++this.moves;
    this.page = n;
    const width = this.printWidth();
    const pages = this.shown(n);
    pages.forEach(p => this.ask(p, width, true));
    const until = performance.now() + 1500;
    while (pages.some(p => !this.pictures.has(p)) && performance.now() < until && !this.stop.signal.aborted) {
      await Promise.race([new Promise<void>(done => this.waiting.push(done)), wait(until - performance.now())]);
    }
    if (move !== this.moves || this.stop.signal.aborted) return;
    this.open = n;
    this.arrived(n);
  }
  private arrived(n: number): void {
    this.page = n;
    this.hooks.progress(n);
  }

  /* ---- Printing ---- */
  /** Pixels across a page at its present size. */
  private printWidth(): number { return this.stage.pageWidth * this.stage.sharpness; }

  private ask(n: number, width: number, first = false): void {
    const have = this.pictures.get(n)?.canvas.width ?? 0;
    const page = this.pages.get(n);
    if (page) {
      const v = page.getViewport({ scale: 1 }), fit = this.fit(n, 1, this.ratio);
      width = Math.min(width * fit.w, Math.sqrt(MAX_PIXELS * v.width / v.height));
    }
    // Good enough, and not so big that shrinking it makes the print shimmer.
    if (have && width <= have * 1.02 && width >= have * 0.6) { this.wanted.delete(n); return; }
    if (first) { const rest = [...this.wanted].filter(([p]) => p !== n); this.wanted = new Map([[n, width], ...rest]); }
    else this.wanted.set(n, width);
    void this.print();
  }

  private async print(): Promise<void> {
    if (this.printing) return;
    this.printing = true;
    try {
      while (this.wanted.size && !this.stop.signal.aborted) {
        const [n, width] = this.wanted.entries().next().value!;
        this.wanted.delete(n);
        try { await this.printPage(n, width); }
        catch (err) {
          if (this.stop.signal.aborted) return;
          console.warn(`Page ${n} could not be drawn`, err);
          if (!this.pictures.has(n)) this.pictures.set(n, { canvas: this.blank(n), photos: [] });
        }
        this.waiting.splice(0).forEach(done => done());
        if (this.shown().includes(n)) this.stage.refresh();
      }
    } finally { this.printing = false; }
  }

  private blank(n: number): HTMLCanvasElement {
    const c = element('canvas');
    c.width = 60; c.height = 30;
    const x = c.getContext('2d')!;
    x.fillStyle = '#fff';
    x.fillRect(0, 0, 60, 30);
    x.fillStyle = '#777';
    x.font = '3px sans-serif';
    x.fillText(`Page ${n} could not be drawn`, 8, 16);
    return c;
  }

  private async load(n: number): Promise<PDFPageProxy> {
    const page = this.pages.get(n) ?? await this.doc.getPage(n);
    this.pages.set(n, page);
    return page;
  }

  private async printPage(n: number, width: number): Promise<void> {
    const known = this.pages.has(n);
    const page = await this.load(n);
    if (!known) width *= this.fit(n, 1, this.ratio).w;
    const size = page.getViewport({ scale: 1 });
    width = Math.max(40, Math.min(width, Math.sqrt(MAX_PIXELS * size.width / size.height)));
    const viewport = page.getViewport({ scale: width / size.width });
    const canvas = element('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const task = page.render({ canvas, viewport, recordImages: true });
    const cancel = () => task.cancel();
    this.stop.signal.addEventListener('abort', cancel, { once: true });
    try { await task.promise; }
    finally { this.stop.signal.removeEventListener('abort', cancel); }
    // Three corners of each picture, as fractions of the page.
    const photos: Rect[] = [];
    const c: ArrayLike<number> = (page as unknown as { imageCoordinates: ArrayLike<number> | null }).imageCoordinates ?? [];
    for (let i = 0; i + 5 < c.length; i += 6) {
      const xs = [c[i], c[i + 2], c[i + 4], c[i + 2] + c[i + 4] - c[i]], ys = [c[i + 1], c[i + 3], c[i + 5], c[i + 3] + c[i + 5] - c[i + 1]];
      const x = Math.max(0, Math.min(...xs)), y = Math.max(0, Math.min(...ys));
      const w = Math.min(1, Math.max(...xs)) - x, h = Math.min(1, Math.max(...ys)) - y;
      if (w > 0.03 && h > 0.02) photos.push({ x, y, w, h });
    }
    this.pictures.set(n, { canvas, photos });
  }

  /** For a dark theme: light print on a dark page, with photographs left alone. */
  private night(picture: Picture): HTMLCanvasElement {
    if (picture.night) return picture.night;
    const { canvas, photos } = picture;
    const c = element('canvas');
    c.width = canvas.width; c.height = canvas.height;
    const x = c.getContext('2d')!;
    x.drawImage(canvas, 0, 0);
    x.globalCompositeOperation = 'difference';
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);
    x.globalCompositeOperation = 'color';           // keep each colour's hue
    x.drawImage(canvas, 0, 0);
    x.globalCompositeOperation = 'multiply';        // and take the glare off
    x.fillStyle = '#dcd8d0';
    x.fillRect(0, 0, c.width, c.height);
    return picture.night = photos.length ? this.withPhotos(c, canvas, photos) : c;
  }
  private withPhotos(c: HTMLCanvasElement, from: HTMLCanvasElement, photos: Rect[]): HTMLCanvasElement {
    const x = c.getContext('2d')!;
    for (const p of photos) {
      // A picture of the whole page is a scan: that is print, not a photograph.
      if (p.w * p.h > 0.6 || isPrint(from, p)) continue;
      const r = [p.x * c.width, p.y * c.height, p.w * c.width, p.h * c.height] as const;
      x.globalCompositeOperation = 'source-over';
      x.drawImage(from, ...r, ...r);
      x.fillStyle = 'rgba(0,0,0,.14)';
      x.fillRect(...r);
    }
    return c;
  }

  /** Where page n lies on a sheet of the given size: whole, and in the middle. */
  private fit(n: number, w: number, h: number): Rect {
    const v = this.pages.get(n)?.getViewport({ scale: 1 });
    const ratio = v ? v.height / v.width : this.ratio;
    // Pages of nearly the usual shape fill the sheet.
    if (Math.abs(ratio / (h / w) - 1) < 0.015) return { x: 0, y: 0, w, h };
    const k = Math.min(w, h / ratio);
    return { x: (w - k) / 2, y: (h - k * ratio) / 2, w: k, h: k * ratio };
  }

  paint(ctx: CanvasRenderingContext2D, side: Side, w: number, h: number, dark: boolean): void {
    const n = this.opening(this.open)[side], picture = n && this.pictures.get(n);
    if (!picture) return;
    const r = this.fit(n, w, h);
    ctx.save();
    ctx.imageSmoothingQuality = 'high';
    ctx.globalCompositeOperation = dark ? 'screen' : 'multiply';
    ctx.drawImage(dark ? this.night(picture) : picture.canvas, r.x, r.y, r.w, r.h);
    ctx.restore();
  }

  /** The other side of the leaf, for paper thin enough to see through. */
  behind(ctx: CanvasRenderingContext2D, side: Side, w: number, h: number, dark: boolean): void {
    const n = this.opening(this.open)[side], back = !n ? 0 : side === 'left' ? n - 1 : n + 1;
    const picture = this.pictures.get(back);
    if (!picture) return;
    const r = this.fit(back, w, h);
    ctx.save();
    ctx.globalCompositeOperation = dark ? 'screen' : 'multiply';
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(dark ? this.night(picture) : picture.canvas, r.x, r.y, r.w, r.h);
    ctx.restore();
  }

  /** Saved annotations, for the picture of a page that is about to turn. */
  marks(ctx: CanvasRenderingContext2D, side: Side, w: number, h: number): void {
    const n = this.opening(this.open)[side];
    if (!n) return;
    const r = this.fit(n, w, h);
    for (const m of this.notes.items()) {
      if (m.page !== n) continue;
      ctx.save();
      ctx.fillStyle = ctx.strokeStyle = m.color;
      for (const [x, y, bw, bh] of m.boxes) {
        const b = [r.x + x * r.w, r.y + y * r.h, bw * r.w, bh * r.h] as const;
        if (m.kind === 'Underline') { ctx.globalAlpha = 1; ctx.fillRect(b[0], b[1] + b[3] - 2, b[2], 2); }
        else if (m.kind === 'Area') { ctx.globalAlpha = 0.12; ctx.fillRect(...b); ctx.globalAlpha = 1; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.strokeRect(...b); }
        else { ctx.globalAlpha = 0.38; ctx.fillRect(...b); }
      }
      if (m.points) {
        ctx.lineWidth = 0.003 * r.w;
        ctx.lineCap = ctx.lineJoin = 'round';
        ctx.beginPath();
        for (const [x, y] of m.points) ctx.lineTo(r.x + x * r.w, r.y + y * r.h);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /** The paper has been drawn: put the text over it and get the next pages ready. */
  settled(): void {
    if (this.stop.signal.aborted) return;
    const { box, spread, pageWidth: pw } = this.stage;
    const o = this.opening(this.open), width = this.printWidth();
    const next = this.neighbour('next'), prev = this.neighbour('prev');
    const near = [...(next ? this.shown(next) : []), ...(prev ? this.shown(prev) : [])];
    for (const n of near) this.ask(n, width);
    for (const n of this.shown()) this.ask(n, width, true);
    const keep = new Set([...this.shown(), ...near]);
    for (const n of this.pictures.keys()) if (!keep.has(n)) { this.pictures.delete(n); this.pages.get(n)?.cleanup(); }
    for (const n of this.wanted.keys()) if (!keep.has(n)) this.wanted.delete(n);

    let fresh = false;
    const shown = new Set<number>();
    for (const side of ['left', 'right'] as const) {
      const n = o[side];
      if (!n || !this.pages.has(n)) continue;
      shown.add(n);
      let sheet = this.sheets.get(n);
      if (!sheet) { this.sheets.set(n, sheet = this.lay(n)); fresh = true; }
      const left = box.x + (spread && side === 'right' ? pw : 0), r = this.fit(n, pw, box.h);
      Object.assign(sheet.div.style, { left: `${left + r.x}px`, top: `${box.y + r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
      sheet.div.style.setProperty('--total-scale-factor', String(r.w / this.pages.get(n)!.getViewport({ scale: 1 }).width));
      sheet.div.style.setProperty('--scale-factor', sheet.div.style.getPropertyValue('--total-scale-factor'));
    }
    for (const [n, { div }] of this.sheets) if (!shown.has(n)) { div.remove(); this.sheets.delete(n); }
    if (fresh) this.voice.redraw();
    const zoom = Math.round(this.stage.scene.zoom * 100);
    if (zoom !== this.seen) this.hooks.scale(this.seen = zoom);
  }

  /** The unseen text of a page, its links and its annotations. */
  private lay(n: number): Sheet {
    const page = this.pages.get(n)!;
    const div = element('div', 'page');
    div.dataset.pageNumber = String(n);
    div.dataset.loaded = 'true';
    const viewport = page.getViewport({ scale: 1 });
    const text = new TextLayerBuilder({ pdfPage: page, abortSignal: this.stop.signal });
    div.append(text.div);
    // In reading order, whichever page is ready first.
    const after = [...this.viewer.children].find(c => Number((c as HTMLElement).dataset.pageNumber) > n);
    this.viewer.insertBefore(div, after ?? null);
    this.notes.paint(div);
    const ready = text.render({ viewport } as Parameters<TextLayerBuilder['render']>[0])
      .then(() => { this.voice.redraw(); }).catch(err => { if (!this.stop.signal.aborted) console.warn(`No text for page ${n}`, err); });
    void page.getAnnotations().then(all => {
      for (const a of all) {
        if (a.subtype !== 'Link' || !(a.url || a.dest)) continue;
        const [x0, y0] = viewport.convertToViewportPoint(a.rect[0], a.rect[1]), [x1, y1] = viewport.convertToViewportPoint(a.rect[2], a.rect[3]);
        const link = element('a', 'bp-link');
        Object.assign(link.style, {
          left: `${Math.min(x0, x1) / viewport.width * 100}%`, top: `${Math.min(y0, y1) / viewport.height * 100}%`,
          width: `${Math.abs(x1 - x0) / viewport.width * 100}%`, height: `${Math.abs(y1 - y0) / viewport.height * 100}%`,
        });
        if (a.url) { link.href = a.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.title = a.url; }
        else {
          link.href = '#';
          link.onclick = e => { e.preventDefault(); void this.follow(a.dest); };
        }
        link.setAttribute('aria-label', a.url || 'Link inside this PDF');
        div.append(link);
      }
    }).catch(() => { /* the page still reads without its links */ });
    return { div, ready };
  }
  private async follow(dest: unknown): Promise<void> {
    try {
      const to = typeof dest === 'string' ? await this.doc.getDestination(dest) : dest as unknown[];
      if (to) await this.go(await this.doc.getPageIndex(to[0] as Parameters<PDFDocumentProxy['getPageIndex']>[0]) + 1);
    } catch { this.hooks.notify('This link leads nowhere.'); }
  }

  /** Follows the words being read aloud when the paper is close up. */
  reveal(): void {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const mark = this.viewer.querySelector('.rp-narration i')?.getBoundingClientRect();
      if (mark) this.stage.reveal(mark);
    }));
  }

  /* ---- Pens. A page never re-forms, so a drawing keeps its place on it. ---- */
  /** Drawings are stored at the size they have on a page 600 units wide. */
  get inkScale(): number { return this.stage.pageWidth / 600; }

  private sideAt(x: number): Side { const s = this.stage.sheet; return !this.stage.spread || x >= s.x + s.w / 2 ? 'right' : 'left'; }
  private origin(side: Side): { x: number; y: number } {
    const s = this.stage.sheet;
    return { x: this.stage.spread && side === 'right' ? s.x + s.w / 2 : s.x, y: s.y };
  }

  inkAnchor(x0: number, x1: number): { anchor: string; x: number; y: number } | null {
    const side = this.sideAt((x0 + x1) / 2), n = this.opening(this.open)[side];
    return n ? { anchor: `pdf:${n}@0,0`, ...this.origin(side) } : null;
  }

  inkPlace(anchor: string): { x: number; y: number } | null {
    const m = /^pdf:(\d+)@([\d.]+),([\d.]+)$/.exec(anchor);
    if (!m) return null;
    const o = this.opening(this.open), n = Number(m[1]);
    const side = n === o.left ? 'left' : n === o.right ? 'right' : null;
    if (!side) return null;
    const at = this.origin(side), k = this.inkScale;
    return { x: at.x + Number(m[2]) * k, y: at.y + Number(m[3]) * k };
  }

  /** The words on one line that a highlighter has run over. */
  inkWords(x0: number, x1: number, y: number): { anchor: string; x: number; y: number; w: number } | null {
    const side = this.sideAt((x0 + x1) / 2), n = this.opening(this.open)[side];
    const layer = this.sheets.get(n)?.div.querySelector('.textLayer');
    if (!layer) return null;
    let line: DOMRect | null = null, off = Infinity;
    const spans = [...layer.querySelectorAll<HTMLElement>('span:not(.markedContent)')].flatMap(span => {
      const r = span.getBoundingClientRect(), node = span.firstChild;
      if (!(node instanceof Text) || !node.data.trim() || r.right < x0 || r.left > x1 || r.height > 60) return [];
      const d = Math.abs((r.top + r.bottom) / 2 - y);
      if (d < off && d < r.height) { off = d; line = r; }
      return [{ node, r }];
    });
    if (!line) return null;
    const { top, bottom } = line as DOMRect;
    let l = Infinity, r = -Infinity;
    const range = document.createRange();
    for (const s of spans) {
      const mid = (s.r.top + s.r.bottom) / 2;
      if (mid < top || mid > bottom) continue;
      for (const m of s.node.data.matchAll(/\S+/g)) {
        range.setStart(s.node, m.index);
        range.setEnd(s.node, m.index + m[0].length);
        const b = range.getBoundingClientRect();
        if (b.right < x0 + 4 || b.left > x1 - 4) continue;
        l = Math.min(l, b.left); r = Math.max(r, b.right);
      }
    }
    if (r <= l) return null;
    const o = this.origin(side), k = this.inkScale;
    const fixed = (v: number) => Math.max(0, v / k).toFixed(1);
    return { anchor: `pdf:${n}@${fixed(l - o.x)},${fixed(top - o.y)}`, x: l, y: top, w: r - l };
  }

  /* ---- Find ---- */
  private find: { bar: HTMLElement; input: HTMLInputElement; count: HTMLElement; query: string; hits: { page: number; nth: number }[]; at: number; run: number } | null = null;
  private texts = new Map<number, string>();

  private openFind(): void {
    if (!this.find) {
      const input = element('input');
      input.type = 'search';
      input.placeholder = 'Search this PDF';
      input.setAttribute('aria-label', input.placeholder);
      const count = element('span', 'bp-count');
      count.setAttribute('aria-live', 'polite');
      const bar = element('div', 'bp-find');
      bar.append(input, count, button('Previous match', () => this.hop(-1), ChevronLeft), button('Next match', () => this.hop(1), ChevronRight), button('Close search', () => this.closeFind(), X));
      this.find = { bar, input, count, query: '', hits: [], at: -1, run: 0 };
      let timer = 0;
      input.oninput = () => { clearTimeout(timer); timer = window.setTimeout(() => void this.search(), 250); };
      input.onkeydown = e => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        clearTimeout(timer);
        if (input.value.trim().toLowerCase() !== this.find?.query) void this.search();
        else this.hop(e.shiftKey ? -1 : 1);
      };
      this.overlay.append(bar);
    }
    this.find.input.focus();
    this.find.input.select();
  }
  private closeFind(): void {
    if (!this.find) return;
    this.find.run++;
    this.find.bar.remove();
    this.find = null;
    this.viewer.querySelectorAll('.bp-hit').forEach(n => n.remove());
  }

  private async search(): Promise<void> {
    const f = this.find;
    if (!f) return;
    const run = ++f.run, query = f.query = f.input.value.trim().toLowerCase();
    f.hits = [];
    f.at = -1;
    f.count.textContent = '';
    void this.showHits();
    if (query.length < 2) return;
    for (let n = 1; n <= this.total; n++) {
      if (!this.texts.has(n)) {
        // Joined as the text layer joins it, so that the nth match is the same one there.
        const items = (await (await this.doc.getPage(n)).getTextContent({ includeMarkedContent: true, disableNormalization: true })
          .catch(() => ({ items: [] }))).items as { str?: string; hasEOL?: boolean }[];
        this.texts.set(n, items.map(i => i.str === undefined ? '' : i.str + (i.hasEOL ? ' ' : '')).join('').toLowerCase());
      }
      if (run !== f.run || this.stop.signal.aborted) return;
      const text = this.texts.get(n)!;
      for (let at = text.indexOf(query), nth = 0; at >= 0; at = text.indexOf(query, at + query.length)) f.hits.push({ page: n, nth: nth++ });
      f.count.textContent = f.hits.length ? `${f.hits.length} found` : `Page ${n} of ${this.total}`;
    }
    if (!f.hits.length) { f.count.textContent = 'No matches'; return; }
    const from = Math.min(...this.shown());
    const first = f.hits.findIndex(h => h.page >= from);
    f.at = (first < 0 ? 0 : first) - 1;
    this.hop(1);
  }

  private hop(by: number): void {
    const f = this.find;
    if (!f?.hits.length) return;
    f.at = (f.at + by + f.hits.length) % f.hits.length;
    f.count.textContent = `${f.at + 1} of ${f.hits.length}`;
    void this.go(f.hits[f.at].page).then(() => this.showHits());
  }

  private async showHits(): Promise<void> {
    const f = this.find;
    this.viewer.querySelectorAll('.bp-hit').forEach(n => n.remove());
    if (!f?.query || !f.hits.length) return;
    const now = f.hits[f.at];
    for (const n of this.shown()) {
      const sheet = this.sheets.get(n);
      if (!sheet || !f.hits.some(h => h.page === n)) continue;
      await sheet.ready;
      if (this.find !== f || f.hits[f.at] !== now) return;
      const layer = sheet.div.querySelector('.textLayer')!;
      const nodes: { node: Text | null; from: number }[] = [];
      let text = '';
      const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      while (walk.nextNode()) {
        const node = walk.currentNode;
        if (node instanceof Text) { nodes.push({ node, from: text.length }); text += node.data; }
        else if (node.nodeName === 'BR') text += ' ';
      }
      text = text.toLowerCase();
      const page = sheet.div.getBoundingClientRect();
      const place = (at: number, end: boolean) => {
        const i = nodes.filter(p => end ? p.from < at : p.from <= at).pop()!;
        return [i.node!, Math.min(i.node!.length, at - i.from)] as const;
      };
      for (let at = text.indexOf(f.query), nth = 0; at >= 0; at = text.indexOf(f.query, at + f.query.length), nth++) {
        const range = document.createRange();
        range.setStart(...place(at, false));
        range.setEnd(...place(at + f.query.length, true));
        const here = now?.page === n && now.nth === nth;
        for (const r of range.getClientRects()) {
          if (r.width < 1) continue;
          const box = element('i', here ? 'bp-hit now' : 'bp-hit');
          Object.assign(box.style, {
            left: `${(r.left - page.left) / page.width * 100}%`, top: `${(r.top - page.top) / page.height * 100}%`,
            width: `${r.width / page.width * 100}%`, height: `${r.height / page.height * 100}%`,
          });
          sheet.div.append(box);
          if (here) this.stage.reveal(r);
        }
      }
    }
  }
}

/** Mostly white: a chart or a scanned paragraph, which reads better as light on dark. */
function isPrint(page: HTMLCanvasElement, p: Rect): boolean {
  const c = element('canvas');
  c.width = c.height = 24;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(page, p.x * page.width, p.y * page.height, p.w * page.width, p.h * page.height, 0, 0, 24, 24);
  const d = x.getImageData(0, 0, 24, 24).data;
  let light = 0;
  for (let i = 0; i < d.length; i += 4) if (Math.min(d[i], d[i + 1], d[i + 2]) > 215) light++;
  return light > 24 * 24 * 0.55;
}
