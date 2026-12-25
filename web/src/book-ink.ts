/* Pen, pencil and highlighter for the Book layout.

   Each stroke is tied to the words it was drawn beside, not to a page number,
   because pages re-form whenever the window or type size changes. On the layout
   it was drawn in it reappears exactly; after a change it follows its words.
   Highlighter ink lies under the print and everything else over it. */

export type InkTool = 'pen' | 'pencil' | 'marker';
export type InkMode = InkTool | 'eraser';

export interface Stroke {
  id: string;
  tool: InkTool;
  color: string;
  /** Where in the text it belongs (see InkHost.anchorAt). */
  anchor: string;
  /** x, y, pressure triples from the anchor's top left, at 100% type size. */
  pts: number[];
  /** For a highlighter run along a line: how wide its words were, at 100% type size. */
  w?: number;
  /** Drawn in a margin: x is counted from that edge of the text, so it stays in the margin. */
  side?: 'l' | 'r';
}

type Box = { x: number; y: number; w: number; h: number };

export interface InkHost {
  /** The paper in the coordinates of the top window. */
  paper(): { x: number; y: number; w: number; h: number };
  /** The text nearest to a drawing, and where it is now. */
  anchorAt(x0: number, x1: number, y: number): { side?: 'l' | 'r'; anchor: string; x: number; y: number } | null;
  /** The words of one line between two points, or null when there is no such line. */
  wordsAt(x0: number, x1: number, y: number): { anchor: string; x: number; y: number; w: number } | null;
  /** Where a stroke's words are now, or null when they are not on the open pages.
      `lines` is given when highlighted words no longer sit as they did. */
  locate(stroke: Stroke): { x: number; y: number; lines?: Box[] } | null;
  /** Type size, 1 = 100%. */
  scale(): number;
  dark(): boolean;
  /** The pages are printed, so the ink has to blend with what is there; and a
      highlighter with a finer tip suits their smaller print. */
  printed(): boolean;
  /** Where on the paper a point on the screen is. */
  toPaper(x: number, y: number): { x: number; y: number };
  /** Measures many places at once. */
  flat<T>(measure: () => T): T;
  /** Pixels to draw for each unit of paper. */
  resolution(): number;
  /** A page is on its way over. */
  turning(): boolean;
  changed(strokes: Stroke[]): void;
  /** A finger swipe while a stylus is doing the drawing. */
  swipe(dir: 'prev' | 'next'): void;
  wheel(e: WheelEvent): void;
}

export const INKS: Record<InkTool, { name: string; light: string; dark: string }[]> = {
  pen: [
    { name: 'Blue-black', light: '#1c2a4a', dark: '#c9d6f2' },
    { name: 'Blue', light: '#1d4fb8', dark: '#8ab4ff' },
    { name: 'Red', light: '#b3261e', dark: '#ff9d94' },
    { name: 'Green', light: '#1d6b45', dark: '#8fdcb4' },
  ],
  pencil: [
    { name: 'Graphite', light: '#3d3d42', dark: '#c8c8cc' },
    { name: 'Red pencil', light: '#b0453a', dark: '#f0988e' },
    { name: 'Blue pencil', light: '#3f62a8', dark: '#9db9f0' },
    { name: 'Sepia', light: '#7a5230', dark: '#d9b48f' },
  ],
  marker: [
    { name: 'Yellow', light: '#ffe03a', dark: '#8a7400' },
    { name: 'Green', light: '#9cec6a', dark: '#3f7a1c' },
    { name: 'Pink', light: '#ff9cc4', dark: '#8c3158' },
    { name: 'Blue', light: '#8fd3ff', dark: '#1f6690' },
  ],
};
const inkOf = (tool: InkTool, name: string, dark: boolean) => {
  const ink = INKS[tool].find(i => i.name === name) || INKS[tool][0];
  return dark ? ink.dark : ink.light;
};

const WIDTH: Record<InkTool, number> = { pen: 2.1, pencil: 1.9, marker: 19 };

/** The tooth of the paper: a pencil only marks the high spots. */
let toothTile: HTMLCanvasElement | null = null;
function tooth(): HTMLCanvasElement {
  if (toothTile) return toothTile;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d')!;
  const img = x.createImageData(128, 128);
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < img.data.length; i += 4) img.data[i + 3] = 70 + 185 * rnd() ** 0.55;
  x.putImageData(img, 0, 0);
  return toothTile = c;
}

type P = { x: number; y: number; w: number };

/** One outline for the whole stroke, so that see-through ink never doubles up
    where its pieces join. Every piece winds the same way to avoid holes. */
function outline(points: P[], flat: boolean): Path2D {
  const path = new Path2D();
  const quad = (q: [number, number][]) => {
    let area = 0;
    q.forEach(([x, y], i) => { const [u, v] = q[(i + 1) % 4]; area += x * v - u * y; });
    if (area < 0) q.reverse();
    q.forEach(([x, y], i) => i ? path.lineTo(x, y) : path.moveTo(x, y));
    path.closePath();
  };
  points.forEach((p, i) => {
    const r = p.w / 2;
    if (!flat) { path.moveTo(p.x + r, p.y); path.arc(p.x, p.y, r, 0, Math.PI * 2); }
    const b = points[i + 1];
    if (!b) return;
    if (flat) {
      // A chisel tip held upright: the mark is as tall as the tip whatever its direction.
      const t = 2.2;
      quad([[p.x - t, p.y - r], [b.x - t, b.y - b.w / 2], [b.x - t, b.y + b.w / 2], [p.x - t, p.y + r]]);
      quad([[p.x - t, p.y - r], [p.x + t, p.y - r], [p.x + t, p.y + r], [p.x - t, p.y + r]]);
      quad([[b.x - t, b.y - b.w / 2], [b.x + t, b.y - b.w / 2], [b.x + t, b.y + b.w / 2], [b.x - t, b.y + b.w / 2]]);
      return;
    }
    const d = Math.hypot(b.x - p.x, b.y - p.y);
    if (d < 0.01) return;
    const nx = -(b.y - p.y) / d, ny = (b.x - p.x) / d;
    quad([[p.x + nx * r, p.y + ny * r], [b.x + nx * b.w / 2, b.y + ny * b.w / 2],
      [b.x - nx * b.w / 2, b.y - ny * b.w / 2], [p.x - nx * r, p.y - ny * r]]);
  });
  return path;
}

/** Rounds off the corners between the samples a pointer delivers. */
function smooth(points: P[]): P[] {
  if (points.length < 3) return points;
  const out: P[] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const a = out[out.length - 1], c = points[i], n = points[i + 1];
    const e = { x: (c.x + n.x) / 2, y: (c.y + n.y) / 2, w: (c.w + n.w) / 2 };
    const steps = Math.max(1, Math.min(10, Math.ceil(Math.hypot(e.x - a.x, e.y - a.y) / 2.5)));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps, u = 1 - t;
      out.push({ x: u * u * a.x + 2 * u * t * c.x + t * t * e.x, y: u * u * a.y + 2 * u * t * c.y + t * t * e.y, w: a.w + (e.w - a.w) * t });
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

export class InkLayer {
  mode: InkMode | null = null;
  color: Record<InkTool, string> = { pen: INKS.pen[0].name, pencil: INKS.pencil[0].name, marker: INKS.marker[0].name };
  strokes: Stroke[] = [];

  private under = document.createElement('canvas');
  private over = document.createElement('canvas');
  private live: { tool: InkTool; pts: number[]; id: number } | null = null;
  private rubbing = -1;
  private swiping: { id: number; x: number; y: number } | null = null;
  private pen = false;              // a stylus has been used, so fingers no longer draw
  private history: Stroke[][] = [];
  private frame = 0;
  private drawn = '';               // where everything was when last painted
  private follow = 0;
  private stop = new AbortController();

  constructor(private stage: HTMLElement, viewer: HTMLElement, private host: InkHost) {
    this.under.className = 'book-ink under';
    this.over.className = 'book-ink over';
    viewer.before(this.under);
    viewer.after(this.over);
    const { signal } = this.stop;
    const o = this.over;
    o.addEventListener('pointerdown', e => this.down(e), { signal });
    o.addEventListener('pointermove', e => this.move(e), { signal });
    o.addEventListener('pointerup', e => this.up(e), { signal });
    o.addEventListener('pointercancel', e => this.up(e), { signal });
    // Text can move without a page turn: a new type size, a late font or picture.
    this.follow = window.setInterval(() => {
      if (this.strokes.length && !document.hidden && !host.turning() && this.where() !== this.drawn) this.redraw();
    }, 150);
    o.addEventListener('wheel', e => host.wheel(e), { signal, passive: true });
  }

  destroy(): void {
    this.stop.abort();
    cancelAnimationFrame(this.frame);
    clearInterval(this.follow);
    this.under.remove();
    this.over.remove();
    delete document.documentElement.dataset.ink;
  }

  use(mode: InkMode | null): void {
    this.mode = mode;
    if (mode) document.documentElement.dataset.ink = mode;
    else delete document.documentElement.dataset.ink;
  }

  get canUndo(): boolean { return this.history.length > 0; }
  undo(): void {
    const last = this.history.pop();
    if (!last) return;
    this.strokes = last;
    this.redraw();
    this.host.changed(this.strokes);
  }
  private commit(next: Stroke[]): void {
    this.history.push(this.strokes);
    if (this.history.length > 60) this.history.shift();
    this.strokes = next;
    this.host.changed(next);
  }

  private tip(tool: InkTool): number { return WIDTH[tool] * (tool === 'marker' && this.host.printed() ? 0.66 : 1); }

  /* ---- Drawing on a canvas ---- */
  private fill(ctx: CanvasRenderingContext2D, tool: InkTool, color: string, pts: number[], ox: number, oy: number, k: number): void {
    const width = this.tip(tool) * k;
    const raw: P[] = [];
    for (let i = 0; i < pts.length; i += 3) {
      const force = pts[i + 2];
      const w = tool === 'marker' ? width : width * (tool === 'pen' ? 0.45 + 1.1 * force : 0.7 + 0.6 * force);
      raw.push({ x: ox + pts[i] * k, y: oy + pts[i + 1] * k, w });
    }
    if (tool === 'marker' && raw.length === 1) raw.push({ ...raw[0], x: raw[0].x + 1 });
    const path = outline(smooth(raw), tool === 'marker');
    const ink = inkOf(tool, color, this.host.dark());
    ctx.save();
    if (tool === 'marker') { ctx.globalAlpha = this.host.dark() ? 0.6 : this.host.printed() ? 0.7 : 0.5; ctx.fillStyle = ink; ctx.fill(path); }
    else if (tool === 'pen') {
      // Ink soaks a hair's breadth into the fibres around the line.
      ctx.fillStyle = ctx.strokeStyle = ink;
      ctx.globalAlpha = 0.95;
      ctx.fill(path);
    } else {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 128;
      const t = tile.getContext('2d')!;
      t.drawImage(tooth(), 0, 0);
      t.globalCompositeOperation = 'source-in';
      t.fillStyle = ink;
      t.fillRect(0, 0, 128, 128);
      const pattern = ctx.createPattern(tile, 'repeat')!;
      const paper = this.host.paper();
      pattern.setTransform(new DOMMatrix().translate(paper.x, paper.y).scale(0.62));
      ctx.globalAlpha = 0.82;
      ctx.fillStyle = pattern;
      ctx.fill(path);
    }
    ctx.restore();
  }

  private placed() { return this.host.flat(() => this.findPlaces()); }
  private findPlaces(): { s: Stroke; x: number; y: number; pts: number[] }[] {
    const out = [], k = this.host.scale();
    for (const s of this.strokes) {
      const at = this.host.locate(s);
      if (!at) continue;
      if (!at.lines) { out.push({ s, x: at.x, y: at.y, pts: s.pts }); continue; }
      // The lines have re-formed, so run the highlighter over the same words again.
      for (const l of at.lines) out.push({ s, x: l.x, y: l.y + l.h / 2, pts: [0, 0, 0.5, l.w / k, 0, 0.5] });
    }
    return out;
  }

  /** Paints the strokes on the open pages; `ctx` maps top-window coordinates. */
  paint(ctx: CanvasRenderingContext2D, layer: 'under' | 'over'): void {
    const k = this.host.scale();
    for (const { s, x, y, pts } of this.placed()) {
      if ((s.tool === 'marker') === (layer === 'under')) this.fill(ctx, s.tool, s.color, pts, x, y, k);
    }
  }

  private where(): string {
    const p = this.host.paper();
    return this.host.flat(() => JSON.stringify([p.x, p.y, p.w, p.h, this.host.resolution(), this.host.scale(), this.host.dark(), this.strokes.map(s => this.host.locate(s))]));
  }

  redraw(): void {
    this.drawn = this.where();
    const box = this.stage.getBoundingClientRect(), paper = this.host.paper();
    const dpr = Math.min(this.host.resolution(), Math.sqrt(14e6 / (box.width * box.height || 1)));
    for (const [c, layer] of [[this.under, 'under'], [this.over, 'over']] as const) {
      const w = Math.round(box.width * dpr), h = Math.round(box.height * dpr);
      if (c.width !== w) c.width = w;
      if (c.height !== h) c.height = h;
      const ctx = c.getContext('2d')!;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.setTransform(dpr, 0, 0, dpr, -box.left * dpr, -box.top * dpr);
      ctx.save();
      ctx.beginPath();
      ctx.rect(paper.x, paper.y, paper.w, paper.h);
      ctx.clip();
      this.paint(ctx, layer);
      const l = this.live;
      if (l && (l.tool === 'marker') === (layer === 'under')) this.fill(ctx, l.tool, this.color[l.tool], l.pts, 0, 0, 1);
      ctx.restore();
    }
  }
  private soon(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.redraw());
  }

  /* ---- Input ---- */
  private inside(e: PointerEvent): boolean {
    const p = this.host.paper(), at = this.host.toPaper(e.clientX, e.clientY);
    return at.x >= p.x && at.x <= p.x + p.w && at.y >= p.y && at.y <= p.y + p.h;
  }

  private down(e: PointerEvent): void {
    // A second finger means zooming, not drawing.
    if (this.live && e.pointerType === 'touch') { this.live = null; this.soon(); return; }
    if (!this.mode || e.button || this.live) return;
    if (e.pointerType === 'pen') this.pen = true;
    if (e.pointerType === 'touch' && this.pen) { this.swiping = { id: e.pointerId, x: e.clientX, y: e.clientY }; return; }
    if (!this.inside(e)) return;
    e.preventDefault();
    this.over.setPointerCapture(e.pointerId);
    if (this.mode === 'eraser') { this.rubbing = e.pointerId; this.rub(e); return; }
    this.live = { tool: this.mode, pts: [], id: e.pointerId };
    this.sample(e);
    this.soon();
  }

  private sample(e: PointerEvent): void {
    const l = this.live!, n = l.pts.length, at = this.host.toPaper(e.clientX, e.clientY);
    const dx = n ? at.x - l.pts[n - 3] : 9, dy = n ? at.y - l.pts[n - 2] : 9;
    const step = Math.hypot(dx, dy);
    if (step < 0.8) return;
    // A mouse has no pressure: a slow hand presses harder than a quick one.
    const aim = e.pointerType === 'pen' && e.pressure ? e.pressure : n ? Math.max(0.2, 0.72 - step / 60) : 0.5;
    const force = n ? l.pts[n - 1] * 0.7 + aim * 0.3 : aim;
    l.pts.push(at.x, at.y, Math.round(force * 100) / 100);
  }

  private move(e: PointerEvent): void {
    if (this.rubbing === e.pointerId) { for (const c of e.getCoalescedEvents?.() ?? [e]) this.rub(c); return; }
    if (this.live?.id !== e.pointerId) return;
    const all = e.getCoalescedEvents?.() ?? [];
    for (const c of all.length ? all : [e]) this.sample(c);
    this.soon();
  }

  private up(e: PointerEvent): void {
    if (this.swiping?.id === e.pointerId) {
      const dx = e.clientX - this.swiping.x, dy = e.clientY - this.swiping.y;
      this.swiping = null;
      if (e.type === 'pointerup' && Math.abs(dx) > 45 && Math.abs(dx) > 1.6 * Math.abs(dy)) this.host.swipe(dx < 0 ? 'next' : 'prev');
      return;
    }
    if (this.rubbing === e.pointerId) { this.rubbing = -1; return; }
    const l = this.live;
    if (l?.id !== e.pointerId) return;
    this.live = null;
    const pts = l!.pts;
    const xs = pts.filter((_, i) => i % 3 === 0), ys = pts.filter((_, i) => i % 3 === 1);
    const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
    const run = l!.tool === 'marker' && level(pts)
      ? this.host.wordsAt(Math.min(...xs), Math.max(...xs), mid(ys)) : null;
    const at = run ?? this.host.anchorAt(Math.min(...xs), Math.max(...xs), mid(ys));
    if (at) {
      const k = this.host.scale();
      const round = (v: number) => Math.round(v * 10) / 10;
      const rel = pts.map((v, i) => i % 3 === 0 ? round((v - at.x) / k) : i % 3 === 1 ? round((v - at.y) / k) : v);
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      this.commit([...this.strokes, { id, tool: l!.tool, color: this.color[l!.tool], anchor: at.anchor, pts: rel, ...(run && { w: round(run.w / k) }), ...('side' in at && { side: at.side }) }]);
    }
    this.redraw();
  }

  private rub(e: PointerEvent): void {
    const k = this.host.scale(), reach = 9, at = this.host.toPaper(e.clientX, e.clientY);
    const hit = new Set<Stroke>();
    for (const { s, x, y, pts } of this.placed()) {
      const r = reach + (s.tool === 'marker' ? this.tip('marker') * k / 2 : 0);
      for (let i = 0; i < pts.length; i += 3) {
        const ax = x + pts[i] * k, ay = y + pts[i + 1] * k;
        const j = Math.min(i + 3, pts.length - 3);
        const bx = x + pts[j] * k, by = y + pts[j + 1] * k;
        const len = (bx - ax) ** 2 + (by - ay) ** 2;
        const t = len ? Math.max(0, Math.min(1, ((at.x - ax) * (bx - ax) + (at.y - ay) * (by - ay)) / len)) : 0;
        if (Math.hypot(at.x - ax - t * (bx - ax), at.y - ay - t * (by - ay)) <= r) { hit.add(s); break; }
      }
    }
    if (hit.size) { this.commit(this.strokes.filter(s => !hit.has(s))); this.redraw(); }
  }
}

/** A highlighter run along a line of print is steadied, not ruled straight.
    False when the stroke is something else. */
function level(pts: number[]): boolean {
  const n = pts.length / 3;
  if (n < 3) return false;
  let sx = 0, sy = 0, sxx = 0, sxy = 0, lo = Infinity, hi = -Infinity, top = Infinity, bottom = -Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], y = pts[i + 1];
    sx += x; sy += y; sxx += x * x; sxy += x * y;
    lo = Math.min(lo, x); hi = Math.max(hi, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  if (hi - lo < 30 || (hi - lo) < 4 * (bottom - top)) return false;
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1) * 0.35, base = sy / n, mid = sx / n;
  for (let i = 0; i < pts.length; i += 3) pts[i + 1] = pts[i + 1] * 0.2 + (base + slope * (pts[i] - mid)) * 0.8;
  return true;
}
