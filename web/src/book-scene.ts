/* Where the open book lies and how the reader looks at it.

   The book lies on a desk, tipped away from the reader, and one matrix says so
   for everything: CSS places the live pages with it, WebGL the moving ones, and
   it turns a pointer's position into a place on the paper. Zooming moves the
   reader closer to the book, so the rest of the app keeps its size.

   Measuring text through a tilt gives boxes that are too big and in the wrong
   place. While a scene is open, anything inside it is therefore measured as if
   the book lay flat (see `flat`); `toScreen` and `toPaper` convert. */

export interface Point { x: number; y: number }
type Measurable = Element | Range;
type Measure = (this: Measurable) => DOMRect;
type MeasureAll = (this: Measurable) => DOMRectList;

const originals = {
  box: [Element.prototype.getBoundingClientRect, Range.prototype.getBoundingClientRect] as Measure[],
  boxes: [Element.prototype.getClientRects, Range.prototype.getClientRects] as MeasureAll[],
};

/** The box around something as it really appears on screen. */
export function seenRect(target: Measurable): DOMRect {
  return originals.box[target instanceof Range ? 1 : 0].call(target);
}

const MIN_ZOOM = 0.6, MAX_ZOOM = 4;

export interface Layout {
  /** The stage. */
  w: number; h: number;
  middle: Point;
  angle: number;
  /** The outermost points of the book: x, y, height. */
  corners: [number, number, number][];
  /** The part of the stage the book may fill. */
  room: { l: number; t: number; r: number; b: number };
}

export class BookScene {
  zoom = 1;
  matrix = new DOMMatrix();
  /** The same view with depth, for a leaf that stands up from the page. */
  deep = new DOMMatrix();

  private pan: Point = { x: 0, y: 0 };
  private rest = new DOMMatrix();                       // the view before zooming
  private deepRest = new DOMMatrix();
  private layout: Layout | null = null;
  private outline = { l: 0, t: 0, r: 0, b: 0 };         // the resting book on screen
  private inverse: number[] = [];
  private depth = 0;

  constructor(private root: HTMLElement, private stage: HTMLElement) {
    const scene = this;
    for (const [i, proto] of [Element.prototype, Range.prototype].entries()) {
      const box = originals.box[i], boxes = originals.boxes[i];
      proto.getBoundingClientRect = function (this: Measurable) {
        return scene.needsFlat(this) ? scene.flat(() => box.call(this)) : box.call(this);
      };
      proto.getClientRects = function (this: Measurable) {
        return scene.needsFlat(this) ? scene.flat(() => boxes.call(this)) : boxes.call(this);
      };
    }
  }

  destroy(): void {
    for (const [i, proto] of [Element.prototype, Range.prototype].entries()) {
      proto.getBoundingClientRect = originals.box[i];
      proto.getClientRects = originals.boxes[i];
    }
    this.root.style.transform = '';
    this.root.classList.remove('flat');
  }

  private needsFlat(target: Measurable): boolean {
    if (this.depth) return false;
    return this.root.contains(target instanceof Range ? target.commonAncestorContainer : target);
  }

  /** Runs `measure` with the book lying flat. Nothing is painted in between. */
  flat<T>(measure: () => T): T {
    if (this.depth++ === 0) this.root.style.transform = 'none';
    try { return measure(); }
    finally { if (--this.depth === 0) this.apply(); }
  }

  /** Tips the book by `angle` degrees and fits it into the stage. */
  place(layout: Layout): void {
    this.layout = layout;
    this.settle();
    this.update();
  }

  /** The view before zooming. Coming closer also means leaning over the book:
      print seen straight on is drawn at full sharpness, and tilted print is not. */
  private settle(): void {
    const { h, middle, corners, room } = this.layout!;
    const angle = this.layout!.angle * Math.max(0, Math.min(1, 1 - (this.zoom - 1) / 0.25));
    const look = (perspective: boolean) => {
      const eye = new DOMMatrix();
      if (perspective) eye.m34 = -1 / Math.max(1500, h * 2.1);
      return eye.rotateAxisAngle(1, 0, 0, angle).translate(-middle.x, -middle.y);
    };
    const deep = look(true);
    const seen = corners.map(c => project(deep, ...c));
    const l = Math.min(...seen.map(p => p.x)), r = Math.max(...seen.map(p => p.x));
    const t = Math.min(...seen.map(p => p.y)), b = Math.max(...seen.map(p => p.y));
    const k = Math.min(1, (room.r - room.l) / (r - l), (room.b - room.t) / (b - t));
    const x = (room.l + room.r) / 2 - k * (l + r) / 2, y = (room.t + room.b) / 2 - k * (t + b) / 2;
    const fit = new DOMMatrix([k, 0, 0, k, x, y]);
    this.deepRest = fit.multiply(deep);
    this.rest = angle ? this.deepRest : fit.multiply(look(false));
    // Seen straight on there is no depth to sort, only one layer over the next.
    this.root.classList.toggle('flat', !angle);
    this.outline = { l: x + k * l, r: x + k * r, t: y + k * t, b: y + k * b };
  }

  private update(): void {
    if (!this.layout) return;
    // Zoomed in, no edge of the book may leave a gap; otherwise it rests in the middle.
    const { w, h } = this.layout, z = this.zoom, o = this.outline;
    const hold = (pan: number, lo: number, hi: number, room: number) => {
      const from = z * lo, to = z * hi;
      if (to - from <= room) return (room - from - to) / 2;
      return Math.max(room - to - 40, Math.min(40 - from, pan));
    };
    this.pan = z === 1 ? { x: 0, y: 0 } : { x: hold(this.pan.x, o.l, o.r, w), y: hold(this.pan.y, o.t, o.b, h) };
    const closer = new DOMMatrix([z, 0, 0, z, this.pan.x, this.pan.y]);
    this.matrix = closer.multiply(this.rest);
    this.deep = closer.multiply(this.deepRest);
    const m = this.matrix;
    this.inverse = invert3([m.m11, m.m21, m.m41, m.m12, m.m22, m.m42, m.m14, m.m24, m.m44]);
    if (!this.depth) this.apply();
  }

  private apply(): void { this.root.style.transform = this.matrix.isIdentity ? 'none' : this.matrix.toString(); }

  /** Moves closer to or further from whatever is at a point on the screen. */
  zoomTo(zoom: number, at?: Point): void {
    const next = Math.abs(zoom - 1) < 0.025 ? 1 : Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
    if (!this.layout || next === this.zoom) return;
    const o = this.stage.getBoundingClientRect();
    const spot = at ?? { x: o.left + this.layout.w / 2, y: o.top + this.layout.h / 2 };
    const paper = this.toPaper(spot.x, spot.y);
    this.zoom = next;
    this.settle();
    const p = project(this.rest, paper.x - o.left, paper.y - o.top, 0);
    this.pan = { x: spot.x - o.left - next * p.x, y: spot.y - o.top - next * p.y };
    this.update();
  }

  slide(dx: number, dy: number): void {
    this.pan = { x: this.pan.x + dx, y: this.pan.y + dy };
    this.update();
  }

  /** From a place on the flat paper to where it is seen (both in window coordinates). */
  toScreen(x: number, y: number): Point {
    const o = this.stage.getBoundingClientRect();
    const p = project(this.matrix, x - o.left, y - o.top, 0);
    return { x: p.x + o.left, y: p.y + o.top };
  }

  /** From a point on the screen to the place on the paper under it. */
  toPaper(x: number, y: number): Point {
    const o = this.stage.getBoundingClientRect(), i = this.inverse;
    const u = x - o.left, v = y - o.top;
    const w = i[6] * u + i[7] * v + i[8];
    return { x: (i[0] * u + i[1] * v + i[2]) / w + o.left, y: (i[3] * u + i[4] * v + i[5]) / w + o.top };
  }
}

function project(m: DOMMatrix, x: number, y: number, z: number): Point {
  const w = m.m14 * x + m.m24 * y + m.m34 * z + m.m44;
  return { x: (m.m11 * x + m.m21 * y + m.m31 * z + m.m41) / w, y: (m.m12 * x + m.m22 * y + m.m32 * z + m.m42) / w };
}

function invert3([a, b, c, d, e, f, g, h, i]: number[]): number[] {
  const k = 1 / (a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g));
  return [(e * i - f * h) * k, (c * h - b * i) * k, (b * f - c * e) * k, (f * g - d * i) * k, (a * i - c * g) * k, (c * d - a * f) * k,
    (d * h - e * g) * k, (b * g - a * h) * k, (a * e - b * d) * k];
}
