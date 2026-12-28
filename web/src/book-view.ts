/* The "Book" layout: the text sits on the two pages of an open book, and pages
   bend, catch the light and turn. The text on the pages is always the reader's
   real text (epub.js or the article container), so selection, highlights and
   read-aloud work as usual. Only while a page is moving is a picture of it
   (book-paint.ts) drawn on a WebGL canvas above. */

import { paintContent, warmPictures, type Box, type PaintRoot } from './book-paint';
import { BookScene } from './book-scene';

export type TurnDir = 'prev' | 'next';

export interface BookFurniture {
  title: string;
  chapter: string;
  left: string;
  right: string;
  /** 0–1, how far through the book; drives the thickness of each side. */
  progress: number;
}

/** Pages that come already printed, as a PDF's do. They fill the whole sheet. */
export interface PrintedPages {
  /** Height over width of a page. */
  readonly ratio: number;
  /** Prints an open page on its paper. */
  paint(ctx: CanvasRenderingContext2D, side: 'left' | 'right', w: number, h: number, dark: boolean): void;
  /** Prints the back of that leaf, the wrong way round. */
  behind(ctx: CanvasRenderingContext2D, side: 'left' | 'right', w: number, h: number, dark: boolean): void;
  /** Whatever else lies on the page and is not part of the print. */
  marks(ctx: CanvasRenderingContext2D, side: 'left' | 'right', w: number, h: number): void;
}

export interface BookHost {
  stage: HTMLElement;
  /** Holds everything that lies on the desk, tipped away from the reader. */
  scene: HTMLElement;
  viewer: HTMLElement;
  /** How far the book is tipped, in degrees. */
  angle(): number;
  edges: Record<TurnDir, HTMLElement>;
  paper(): PaperKind;
  /** Paints anything drawn on the pages; `ctx` maps top-window coordinates. */
  ink(ctx: CanvasRenderingContext2D, layer: 'under' | 'over'): void;
  /** Called when the pages have been laid out or have changed. */
  settled(): void;
  /** `beyond` also asks for sections laid out just outside the open pages. */
  roots(beyond?: boolean): PaintRoot[];
  furniture(): BookFurniture;
  /** Changes when, and only when, a different page is showing. */
  position(): string;
  /** Moves the real text by one opening. */
  go(dir: TurnDir): Promise<void>;
  /** Returns to a place `position()` reported earlier. */
  restore(position: string): Promise<void>;
  print?: PrintedPages;
}

/** Below this width of text one page is shown instead of two. Matches epub.js. */
export const MIN_SPREAD_WIDTH = 800;
const HEAD = 54;      // paper above the text (clears the top bar)
const FOOT = 58;      // paper below the text
const SWELL = 8;      // how far an open page rises beside the spine
const BOARD = 9;      // how far the cover reaches past the pages
const COLS = 36;      // leaf mesh
const ROWS = 10;

/* ---- Paper stocks ------------------------------------------------------ */
export type PaperKind = 'theme' | 'white' | 'cream' | 'rough' | 'thin';
interface Stock {
  tone: [number, number, number] | null;   // null keeps the reading theme's own colour
  grain: number;                           // strength of the fine grain
  tooth: number;                           // strength of the coarse, felt-like surface
  fold: number;                            // how dark the centre fold is
  bend: number;                            // how far the free edge runs ahead of the spine
  ghost: number;                           // print showing through a leaf held to the light
  through: number;                         // print showing through a page at rest
  bulk: number;                            // thickness of the stack
  haste: number;                           // speed of a turn
}
const STOCKS: Record<PaperKind, Stock> = {
  theme: { tone: null,            grain: 1,    tooth: 0,   fold: 1,    bend: 0.45, ghost: 0.07, through: 0,     bulk: 1,    haste: 1 },
  white: { tone: [252, 251, 248], grain: 0.6,  tooth: 0,   fold: 0.8,  bend: 0.45, ghost: 0.05, through: 0,     bulk: 1,    haste: 1 },
  cream: { tone: [246, 234, 207], grain: 1.1,  tooth: 0,   fold: 1,    bend: 0.42, ghost: 0.06, through: 0,     bulk: 1.05, haste: 1 },
  rough: { tone: [238, 228, 207], grain: 2.2,  tooth: 1,   fold: 1.15, bend: 0.22, ghost: 0,    through: 0,     bulk: 1.5,  haste: 1.2 },
  thin:  { tone: [250, 246, 236], grain: 0.5,  tooth: 0,   fold: 0.75, bend: 0.8,  ghost: 0.2,  through: 0.075, bulk: 0.5,  haste: 0.88 },
};

type Pages = { left: HTMLCanvasElement | null; right: HTMLCanvasElement };

/* ---- Leaf shape -------------------------------------------------------- */
/** x and z (in page widths) of a leaf at turn `p`, sampled from the spine out;
    `lift` leads or delays a row so that a corner leaves first. */
export function leafProfile(p: number, bend: number, lift = 0, cols = COLS): { x: number[]; z: number[]; a: number[] } {
  const x = [0], z = [0], a: number[] = [];
  const angle = (s: number) => {
    const t = Math.max(0, Math.min(1, p * (1 + bend) - bend * (1 - s) + lift * Math.sin(Math.PI * p) * s));
    return Math.PI * t * t * (3 - 2 * t);
  };
  for (let i = 0; i <= cols; i++) a.push(angle(i / cols));
  for (let i = 1; i <= cols; i++) {
    const mid = angle((i - 0.5) / cols);
    x.push(x[i - 1] + Math.cos(mid) / cols);
    z.push(z[i - 1] + Math.sin(mid) / cols);
  }
  return { x, z, a };
}

/** The turn at which the free edge is `x` page widths from the spine. */
export function turnForEdge(x: number, bend: number): number {
  let lo = 0, hi = 1;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (leafProfile(mid, bend).x[COLS] > x) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ---- WebGL ------------------------------------------------------------- */
const VERT = `
attribute vec3 pos; attribute vec2 st; attribute float ang;
uniform vec2 size; uniform mat4 view; uniform float mirror;
varying vec2 vst; varying float vang; varying vec2 vpos;
void main() {
  vec4 at = view * vec4(pos, 1.);         // the same matrix as the page's CSS
  gl_Position = vec4(at.x / size.x * 2. - at.w, at.w - at.y / size.y * 2., -at.z / 6000., at.w);
  vst = st; vang = ang; vpos = pos.xy;
}`;
const FRAG = `
precision highp float;
varying vec2 vst; varying float vang; varying vec2 vpos;
uniform sampler2D up, down;
uniform float mirror, mode, ghost, edge, blur, dark;
void main() {
  if (mode > 1.5) {                       // soft shadow on the page below
    float d = (vpos.x - edge) * mirror;
    gl_FragColor = vec4(0., 0., 0., dark * (1. - smoothstep(0., blur, d)));
    return;
  }
  vec2 a = vst, b = vec2(1. - vst.x, vst.y);
  if (mode > .5) { gl_FragColor = texture2D(up, a); return; }  // flat page
  bool first = gl_FrontFacing == (mirror > 0.);
  if (mirror < 0.) { vec2 c = a; a = b; b = c; }
  vec4 A = texture2D(up, a), B = texture2D(down, b);
  vec4 col = first ? mix(A, B, ghost) : mix(B, A, ghost);
  if (col.a < .02) discard;
  vec3 n = vec3(-sin(vang) * mirror, 0., cos(vang));
  if (!first) n = -n;
  vec3 light = normalize(vec3(-.38, -.3, 1.));
  float lum = dot(n, light) / light.z;    // 1 when the paper lies flat
  float k = mix(1., clamp(lum, 0., 1.12), .34);
  gl_FragColor = vec4(col.rgb * vec3(pow(k, .86), k, pow(k, 1.2)), col.a);  // shade is warm, not grey
}`;

class LeafRenderer {
  private gl: WebGLRenderingContext;
  private buf: WebGLBuffer;
  private idx: WebGLBuffer;
  private tex: Record<'up' | 'down' | 'under', WebGLTexture>;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private verts = new Float32Array((COLS + 1) * (ROWS + 1) * 6);

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl', { antialias: true, premultipliedAlpha: true });
    if (!gl) throw new Error('WebGL is not available');
    this.gl = gl;
    const shader = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
    gl.useProgram(prog);
    for (const n of ['size', 'view', 'mirror', 'up', 'down', 'mode', 'ghost', 'edge', 'blur', 'dark']) {
      this.u[n] = gl.getUniformLocation(prog, n);
    }
    this.buf = gl.createBuffer()!;
    this.idx = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    let off = 0;
    for (const [n, k] of [['pos', 3], ['st', 2], ['ang', 1]] as const) {
      const at = gl.getAttribLocation(prog, n);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, k, gl.FLOAT, false, 24, off);
      off += k * 4;
    }
    const tri: number[] = [];
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const i = r * (COLS + 1) + c, j = i + COLS + 1;
      tri.push(i, j, i + 1, i + 1, j, j + 1);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(tri), gl.STATIC_DRAW);
    const texture = () => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return t;
    };
    this.tex = { up: texture(), down: texture(), under: texture() };
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.uniform1i(this.u.up, 0);
    gl.uniform1i(this.u.down, 1);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthFunc(gl.LEQUAL);
  }

  load(slot: 'up' | 'down' | 'under', source: HTMLCanvasElement): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.tex[slot]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  private bind(up: WebGLTexture): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, up);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tex.down);
  }

  /** A flat rectangle: a still page, or the area a shadow falls on. */
  private quad(x: number, y: number, w: number, h: number): void {
    const { gl } = this;
    const v: number[] = [];
    for (const [s, t] of [[0, 0], [0, 1], [1, 0], [1, 1]]) v.push(x + s * w, y + t * h, 0, s, t, 0);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  draw(o: { p: number; dir: TurnDir; spine: number; top: number; pw: number; ph: number; width: number;
            height: number; spread: boolean; under: boolean; bend: number; ghost: number; view: DOMMatrix; swell: number }): void {
    const { gl, u } = this;
    const sign = o.dir === 'next' ? 1 : -1;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform2f(u.size, o.width, o.height);
    gl.uniformMatrix4fv(u.view, false, o.view.toFloat32Array());
    gl.uniform1f(u.mirror, sign);
    gl.disable(gl.DEPTH_TEST);

    const flat = leafProfile(o.p, o.bend);
    const near = Math.max(...flat.x), far = Math.min(...flat.x);
    const height = Math.max(...flat.z);
    const leftX = o.spine - o.pw;

    // The page that the leaf is moving towards keeps its old face until covered.
    if (o.under) {
      this.bind(this.tex.under);
      gl.uniform1f(u.mode, 1);
      this.quad(sign > 0 ? leftX : o.spine, o.top, o.pw, o.ph);
    }
    const shadow = (side: 1 | -1, reach: number) => {
      if (reach <= 0.002 && height < 0.01) return;
      gl.uniform1f(u.mode, 2);
      gl.uniform1f(u.mirror, side);
      gl.uniform1f(u.edge, o.spine + side * reach * o.pw);
      gl.uniform1f(u.blur, o.pw * (0.02 + 0.34 * height));
      gl.uniform1f(u.dark, 0.26 * Math.min(1, height * 3) * (1 - 0.45 * height));
      this.quad(side > 0 ? o.spine : leftX, o.top + o.swell, o.pw, o.ph - o.swell);
      gl.uniform1f(u.mirror, sign);
    };
    if (o.spread || sign > 0) shadow(sign as 1 | -1, Math.max(0, near));
    if (o.spread || sign < 0) shadow(-sign as 1 | -1, Math.max(0, -far));

    let k = 0;
    for (let r = 0; r <= ROWS; r++) {
      const t = r / ROWS;
      const row = leafProfile(o.p, o.bend, 0.1 * (t - 0.35));
      for (let c = 0; c <= COLS; c++) {
        const s = c / COLS;
        this.verts[k++] = o.spine + sign * row.x[c] * o.pw;
        this.verts[k++] = o.top + t * o.ph;
        this.verts[k++] = row.z[c] * o.pw;
        this.verts[k++] = s;
        this.verts[k++] = t;
        this.verts[k++] = row.a[c];
      }
    }
    gl.enable(gl.DEPTH_TEST);
    gl.bufferData(gl.ARRAY_BUFFER, this.verts, gl.STREAM_DRAW);
    this.bind(this.tex.up);
    gl.uniform1f(u.mode, 0);
    gl.uniform1f(u.ghost, o.ghost * Math.sin(Math.PI * o.p));
    gl.drawElements(gl.TRIANGLES, COLS * ROWS * 6, gl.UNSIGNED_SHORT, 0);
  }

  destroy(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

/* ---- Paper ------------------------------------------------------------- */
type RGB = [number, number, number];
function rgb(color: string): RGB {
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  const x = c.getContext('2d')!;
  x.fillStyle = color;
  x.fillRect(0, 0, 1, 1);
  const d = x.getImageData(0, 0, 1, 1).data;
  return [d[0], d[1], d[2]];
}
const mix = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map(i => a[i] + (b[i] - a[i]) * t) as RGB;
const css = (c: RGB, a = 1) => `rgba(${c.map(Math.round).join(',')},${a})`;
const bright = (c: RGB) => (c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11) / 255;

/** Hand-made paper: soft hills and hollows lit from the top left. */
function feltSurface(x: CanvasRenderingContext2D, size: number, dark: boolean, amount: number): void {
  let seed = 23;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const height = new Float32Array(size * size);
  // Wrapped value noise at two scales, so that the tile repeats without a seam.
  for (const [cells, weight] of [[32, 0.55], [85, 0.45]] as const) {
    const grid = Float32Array.from({ length: cells * cells }, rnd);
    for (let v = 0; v < size; v++) for (let u = 0; u < size; u++) {
      const gx = u / size * cells, gy = v / size * cells;
      const ix = Math.floor(gx), iy = Math.floor(gy);
      const s = (t: number) => t * t * (3 - 2 * t), fx = s(gx - ix), fy = s(gy - iy);
      const at = (a: number, b: number) => grid[(b % cells) * cells + (a % cells)];
      height[v * size + u] += weight * ((at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) + (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy);
    }
  }
  const lit = document.createElement('canvas');
  lit.width = lit.height = size;
  const c = lit.getContext('2d')!, img = c.createImageData(size, size);
  for (let v = 0; v < size; v++) for (let u = 0; u < size; u++) {
    const h = height[v * size + u];
    const slope = (h - height[v * size + (u + 1) % size]) + (h - height[((v + 1) % size) * size + u]);
    const i = (v * size + u) * 4;
    const light = slope < 0;
    img.data[i] = light ? 255 : 84; img.data[i + 1] = light ? 252 : 62; img.data[i + 2] = light ? 244 : 34;
    img.data[i + 3] = Math.min(255, Math.abs(slope) * (dark ? 70 : light ? 260 : 150) * amount);
  }
  c.putImageData(img, 0, 0);
  x.drawImage(lit, 0, 0);
}

/** Fine fibres and tooth, the same every time so a page never shimmers. */
function grainTile(dark: boolean, stock: Stock): HTMLCanvasElement {
  const size = 256, c = document.createElement('canvas');
  c.width = c.height = size;
  const x = c.getContext('2d')!;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const img = x.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = rnd() < 0.5 ? 0 : 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = rnd() * (dark ? 5 : 7) * stock.grain;
  }
  x.putImageData(img, 0, 0);
  if (stock.tooth) feltSurface(x, size, dark, stock.tooth);
  const fibres = stock.tooth ? 210 : Math.round(70 * stock.grain);
  for (let i = 0; i < fibres; i++) {
    const a = rnd() * Math.PI, px = rnd() * size, py = rnd() * size, len = 5 + rnd() * 14;
    x.strokeStyle = rnd() < 0.5 ? 'rgba(120,95,60,.05)' : 'rgba(255,255,255,.07)';
    x.lineWidth = 0.7;
    x.beginPath();
    x.moveTo(px, py);
    x.quadraticCurveTo(px + Math.cos(a) * len * 0.5 + 2, py + Math.sin(a) * len * 0.5 - 2, px + Math.cos(a) * len, py + Math.sin(a) * len);
    x.stroke();
  }
  return c;
}

/* ---- The book ---------------------------------------------------------- */
interface Turn {
  dir: TurnDir;
  p: number;
  under: boolean;
  frame: number;
  from: string;
  ready: boolean;       // the next page is loaded, so the leaf may move
  held: boolean;        // following a pointer
  goal: number;
  released: null | boolean;
  finish(): void;
}

export class BookStage {
  spread = true;
  /** Space between the text columns of the two pages. */
  gap = 0;
  private get stock(): Stock { return STOCKS[this.host.paper()] ?? STOCKS.theme; }
  /** The paper in top-window coordinates. */
  get sheet(): Box {
    const r = this.host.stage.getBoundingClientRect();
    return { ...this.box, x: r.left + this.box.x, y: r.top + this.box.y };
  }
  /** Blank margin beside the text. epub.js leaves half a gap each side of an
      opening but a whole one each side of a single page. */
  get inset(): number { return this.spread ? this.gap / 2 : this.gap; }

  readonly scene: BookScene;
  private desk = document.createElement('div');
  private zoomLabel = document.createElement('button');
  private sharpen = 0;
  private pages: Record<'left' | 'right', HTMLCanvasElement>;
  private overlay = document.createElement('canvas');
  private leaf: LeafRenderer | null = null;
  private grain = new Map<PaperKind, HTMLCanvasElement>();
  box: Box = { x: 0, y: 0, w: 0, h: 0 };   // the paper, in stage coordinates
  private active: Turn | null = null;
  private lastTurn = 0;
  private watch: ResizeObserver;
  private themeWatch: MutationObserver;
  private drag: { id: number; x: number; dir: TurnDir; at: number; moved: boolean; swallow: boolean } | null = null;
  private stop = new AbortController();
  private dead = false;

  constructor(private host: BookHost, private margin: () => number) {
    this.desk.className = 'book-desk';
    this.desk.setAttribute('aria-hidden', 'true');
    this.desk.innerHTML = ['shade', 'boards left', 'boards right', 'hinge', 'block left', 'block right', 'front left', 'front right', 'under left', 'under right']
      .map(n => `<div class="book-${n}"></div>`).join('');
    const page = (side: string) => {
      const c = document.createElement('canvas');
      c.className = `book-page ${side}`;
      host.viewer.before(c);
      return c;
    };
    this.pages = { left: page('left'), right: page('right') };
    this.overlay.className = 'book-turn';
    this.overlay.setAttribute('aria-hidden', 'true');
    host.scene.prepend(this.desk);
    host.scene.after(this.overlay);
    this.zoomLabel.type = 'button';
    this.zoomLabel.className = 'book-zoom';
    this.zoomLabel.title = 'Back to normal size (Ctrl+0)';
    this.zoomLabel.hidden = true;
    this.zoomLabel.addEventListener('click', () => this.zoomTo(1));
    host.stage.append(this.zoomLabel);
    document.documentElement.dataset.book = 'on';
    this.scene = new BookScene(host.scene, host.stage);
    try { this.leaf = new LeafRenderer(this.overlay); }
    catch (err) { console.warn('Page turning is off:', err); }
    this.layout();
    this.watch = new ResizeObserver(() => this.layout());
    this.watch.observe(host.stage);
    this.themeWatch = new MutationObserver(() => { this.grain.clear(); this.layout(); });
    this.themeWatch.observe(document.documentElement, {
      attributes: true, attributeFilter: ['data-theme', 'data-appearance', 'data-tts-mode', 'data-focus-mode'],
    });
    this.bindEdges();
  }

  destroy(): void {
    this.active?.finish();
    this.dead = true;
    this.stop.abort();
    this.watch.disconnect();
    this.themeWatch.disconnect();
    this.leaf?.destroy();
    clearTimeout(this.sharpen);
    this.scene.destroy();
    for (const n of [this.desk, this.overlay, this.zoomLabel, this.pages.left, this.pages.right]) n.remove();
    delete document.documentElement.dataset.bookZoom;
    delete document.documentElement.dataset.book;
    for (const n of ['t', 'r', 'b', 'l', 'edge', 'h']) this.host.stage.style.removeProperty(`--bk-${n}`);
  }

  /** Fits the book to the stage. The viewer's padding follows from it, and the
      reader re-paginates when the viewer changes size. */
  layout(): void {
    if (this.dead) return;
    const { stage } = this.host;
    const W = stage.clientWidth, H = stage.clientHeight;
    if (W < 50 || H < 50) return;
    this.active?.finish();
    const narrow = W < 640;
    const top = narrow ? 10 : 26;
    const controls = document.documentElement.matches('[data-tts-mode="on"],[data-focus-mode="on"]');
    const bottom = controls ? Math.max(96, Math.min(160, H * 0.2)) : narrow ? 14 : 34;
    const h = Math.max(200, H - top - bottom);
    const room = W - (narrow ? 20 : 84), print = this.host.print;
    if (print) this.fitPrint(print.ratio, (W - room) / 2, top, room, h);
    else {
      this.spread = room >= MIN_SPREAD_WIDTH;
      const pageW = this.spread ? Math.min(room / 2, h * 0.86, 720) : Math.min(room, h * 0.86, 640);
      const w = this.spread ? Math.max(MIN_SPREAD_WIDTH, 2 * Math.floor(pageW)) : 2 * Math.floor(pageW / 2);
      this.box = { x: Math.round((W - w) / 2), y: top, w, h };
    }
    const { w } = this.box, head = print ? 0 : HEAD, foot = print ? 0 : FOOT, below = H - this.box.y - this.box.h;
    this.gap = print ? 0 : 2 * Math.round(Math.min(this.margin(), this.pageWidth * (this.spread ? 0.17 : this.pageWidth < 480 && document.documentElement.dataset.format === 'html' ? 0.05 : 0.08)));
    const set = (n: string, v: number) => stage.style.setProperty(`--bk-${n}`, `${Math.round(v)}px`);
    set('l', this.box.x);
    set('r', W - this.box.x - w);
    set('t', this.box.y + head);
    set('b', below + foot);
    set('h', this.box.h - head - foot);
    this.scene.place({
      w: W, h: H, middle: { x: this.box.x + w / 2, y: this.box.y + this.box.h / 2 }, corners: this.corners(),
      angle: narrow ? this.host.angle() * 0.55 : this.host.angle(),
      room: { l: narrow ? 3 : 14, r: W - (narrow ? 3 : 14), t: narrow ? 5 : 12, b: H - bottom + (narrow ? 9 : 20) },
    });
    this.placeEdges();
    this.overlay.style.width = `${W}px`;
    this.overlay.style.height = `${H}px`;
    const dpr = this.dpr();
    this.overlay.width = Math.round(W * dpr);
    this.overlay.height = Math.round(H * dpr);
    this.refresh();
  }

  /** Printed pages keep their shape. Two are shown when that costs little size. */
  private fitPrint(ratio: number, x: number, y: number, room: number, h: number): void {
    const one = Math.min(room, h / ratio), two = Math.min(room / 2, h / ratio);
    this.spread = ratio >= 1 && two >= one * 0.8;
    const pw = Math.floor(this.spread ? two : one), w = this.spread ? 2 * pw : pw, tall = Math.round(pw * ratio);
    this.box = { x: Math.round(x + (room - w) / 2), y: Math.round(y + (h - tall) / 2), w, h: tall };
  }

  /** The outermost points of the book: x, y and height above the page. */
  private corners(): [number, number, number][] {
    const { x, y, w, h } = this.box, T = this.thickness, out = T * 0.7 + BOARD;
    const l = this.spread ? x - out : x - 4;
    return [[l, y - 5, -T], [x + w + out, y - 5, -T], [l, y + h + 7, -T], [x + w + out, y + h + 7, -T]];
  }
  /** Of the whole book, shared between the two sides as it is read. */
  private get thickness(): number { return (this.host.stage.clientWidth < 640 ? 12 : 30) * (0.7 + 0.3 * this.stock.bulk); }

  /** The margins you take hold of end where the tipped text begins. */
  private placeEdges(): void {
    const { x, y, w, h } = this.box, o = this.host.stage.getBoundingClientRect();
    const inset = this.host.print ? this.pageWidth * 0.05 : this.inset;
    const at = this.scene.toScreen(o.left + x + inset, o.top + y + h).x - o.left;
    const far = o.right - this.scene.toScreen(o.left + x + w - inset, o.top + y + h).x;
    this.host.stage.style.setProperty('--bk-edge', `${Math.max(0, Math.round(Math.min(at, far) - 6))}px`);
  }

  /** Brings the paper closer, around a point on the screen. */
  zoomTo(zoom: number, at?: { x: number; y: number }): void {
    this.active?.finish();
    this.scene.zoomTo(zoom, at);
    this.zoomLabel.textContent = `${Math.round(this.scene.zoom * 100)}%`;
    this.zoomLabel.hidden = this.scene.zoom === 1;
    if (this.scene.zoom > 1) document.documentElement.dataset.bookZoom = 'in';
    else delete document.documentElement.dataset.bookZoom;
    this.placeEdges();
    // Redraw at the new size once the fingers have stopped.
    clearTimeout(this.sharpen);
    this.sharpen = window.setTimeout(() => { if (!this.dead && !this.active) this.refresh(); }, 160);
  }
  get zoomed(): boolean { return this.scene.zoom > 1; }

  /* ---- Reading close up, a part of the opening at a time ---- */
  /** The part of the paper that is in view. */
  private view(): { l: number; t: number; r: number; b: number } {
    const o = this.host.stage.getBoundingClientRect();
    const a = this.scene.toPaper(o.left, o.top), b = this.scene.toPaper(o.right, o.bottom);
    return { l: a.x, t: a.y, r: b.x, b: b.y };
  }

  /** Moves on (or back) within the open pages: down a page, then to the one
      beside it. False when there is nothing more to see before the leaf turns. */
  advance(dir: TurnDir): boolean {
    if (!this.zoomed || this.active) return false;
    const v = this.view(), s = this.sheet, on = dir === 'next';
    const left = this.oneAtATime(v) && (v.l + v.r) / 2 < s.x + s.w / 2;
    const rest = on ? s.y + s.h - v.b : v.t - s.y;
    if (rest > 14) { this.glide(v.l, v.t + (on ? 1 : -1) * Math.min(rest + 12, (v.b - v.t) * 0.85)); return true; }
    if (this.oneAtATime(v) && left === on) { this.showPage(on ? 'right' : 'left', !on); return true; }
    return false;
  }
  private oneAtATime(v: { l: number; r: number }): boolean { return this.spread && v.r - v.l < this.box.w * 0.98; }

  /** Close up, brings the top (or the foot) of a page into view. */
  showPage(side: 'left' | 'right', foot = false): void {
    if (!this.zoomed) return;
    const v = this.view(), s = this.sheet, wide = v.r - v.l, high = v.b - v.t;
    const x = this.oneAtATime(v) || !this.spread ? (side === 'left' ? s.x : s.x + s.w - this.pageWidth) : s.x;
    const across = this.oneAtATime(v) || !this.spread ? this.pageWidth : s.w;
    this.glide(across < wide ? x + (across - wide) / 2 : x, foot ? s.y + s.h - high + 12 : s.y - 12);
  }

  /** Moves the paper just enough to bring a place on it into view. */
  reveal(r: DOMRect): void {
    if (!this.zoomed) return;
    const v = this.view(), h = v.b - v.t, w = v.r - v.l;
    const t = r.top < v.t + h * 0.08 || r.bottom > v.b - h * 0.12 ? r.top - h * 0.28 : v.t;
    const l = r.left < v.l || r.right > v.r ? r.left - w * 0.1 : v.l;
    if (t !== v.t || l !== v.l) this.glide(l, t);
  }

  private gliding = 0;
  /** Slides the paper until this place on it is at the top left of the stage. */
  private glide(l: number, t: number): void {
    cancelAnimationFrame(this.gliding);
    const o = this.host.stage.getBoundingClientRect(), at = this.scene.toScreen(l, t);
    const dx = o.left - at.x, dy = o.top - at.y;
    if (this.still()) { this.scene.slide(dx, dy); return; }
    const start = performance.now();
    let done = 0;
    const move = (now: number) => {
      const p = Math.min(1, Math.max(0, (now - start) / 280)), e = 1 - (1 - p) ** 3;
      this.scene.slide(dx * (e - done), dy * (e - done));
      done = e;
      if (p < 1 && !this.dead) this.gliding = requestAnimationFrame(move);
    };
    this.gliding = requestAnimationFrame(move);
  }

  /** Brings one page up to the full width of the window, or takes it back. */
  fitWidth(): void {
    if (this.zoomed) { this.zoomTo(1); return; }
    const o = this.host.stage.getBoundingClientRect(), s = this.sheet;
    const seen = this.scene.toScreen(s.x + s.w, s.y + s.h / 2).x - this.scene.toScreen(s.x, s.y + s.h / 2).x;
    this.zoomTo(o.width * 0.96 / (seen * this.pageWidth / s.w));
    this.showPage(this.spread ? 'left' : 'right');
  }

  /** Pixels drawn for each unit of paper. */
  get resolution(): number { return Math.min(3, this.dpr() * Math.max(1, this.scene.zoom)); }
  /** The same for the paper itself. Small print keeps more of its shape through
      the tilt when it is drawn a little larger than it is shown. */
  get sharpness(): number {
    if (!this.host.print) return this.resolution;
    return Math.min(4, Math.max(1.6, this.dpr() * Math.max(1, this.scene.zoom)));
  }
  get pageWidth(): number { return this.spread ? this.box.w / 2 : this.box.w; }
  private dpr(): number { return Math.min(window.devicePixelRatio || 1, 2); }

  /** Redraws the paper, running heads and page numbers. */
  refresh(): void {
    if (this.dead || !this.box.w) return;
    const { x, y, w, h } = this.box;
    const info = this.host.furniture();
    const pw = this.spread ? w / 2 : w;
    const place = (n: HTMLElement, l: number, t: number, bw: number, bh: number) => {
      n.style.cssText = `left:${l}px;top:${t}px;width:${bw}px;height:${bh}px`;
    };
    this.pages.left.hidden = !this.spread;
    if (this.spread) { place(this.pages.left, x, y - SWELL, pw, h + SWELL); this.paper(this.pages.left, 'left', pw, h, info); }
    place(this.pages.right, x + w - pw, y - SWELL, pw, h + SWELL);
    this.paper(this.pages.right, 'right', pw, h, info);

    // The unread side is thick at the start of a book and thin at the end.
    const T = this.thickness, done = Math.max(0, Math.min(1, info.progress));
    const deep = { left: this.spread ? 3 + (T - 6) * done : 2, right: 3 + (T - 6) * (1 - done) };
    const put = (n: string, l: number, t: number, bw: number, bh: number, turn: string) => {
      const node = this.desk.querySelector<HTMLElement>(`.book-${n}`)!;
      place(node, l, t, bw, bh);
      node.style.transform = turn;
      return node;
    };
    const mid = x + w - pw, over = T * 0.7 + BOARD;
    for (const side of ['left', 'right'] as const) {
      const t = deep[side], sign = side === 'right' ? 1 : -1, shown = this.spread || sign > 0;
      const out = 0.7 * t;                    // the fore-edge slopes outwards
      const from = sign > 0 ? mid : x, edge = sign > 0 ? x + w : x;
      put(`under.${side}`, from, y, pw, h, 'translateZ(-0.5px)').hidden = !shown;
      const slope = Math.hypot(out, t);
      put(`block.${side}`, sign > 0 ? edge - 1 : edge - slope, y, slope + 1, h, `translateZ(-0.6px) rotateY(${sign * Math.atan2(t, out)}rad)`).hidden = !shown;
      const front = put(`front.${side}`, sign > 0 ? from : from - out, y + h, pw + out, t, 'translateZ(-0.5px) rotateX(-90deg)');
      front.hidden = !shown;
      front.style.clipPath = sign > 0 ? `polygon(0 0, ${pw}px 0, 100% 100%, 0 100%)` : `polygon(${out}px 0, 100% 0, 100% 100%, 0 100%)`;
      const board = put(`boards.${side}`, sign > 0 ? mid - (this.spread ? 0 : 4) : x - over, y - 5, pw + over + (this.spread ? 0 : 4), h + 12, `translateZ(${-t - 1}px)`);
      board.hidden = !shown;
    }
    put('hinge', mid - 14, y - 5, 28, h + 12, `translateZ(${-T}px)`).hidden = !this.spread;
    const wide = this.spread ? w + 2 * over : w + over + 4;
    put('shade', this.spread ? x - over : x - 4, y - 5, wide, h + 12, `translateZ(${-T - 3}px)`);
    this.host.settled();
    queueMicrotask(() => { if (!this.dead) warmPictures(this.host.roots()); });
  }

  private paper(c: HTMLCanvasElement, side: 'left' | 'right', w: number, h: number, info: BookFurniture): void {
    const dpr = this.sharpness;
    if (c.width !== Math.round(w * dpr)) c.width = Math.round(w * dpr);
    if (c.height !== Math.round((h + SWELL) * dpr)) c.height = Math.round((h + SWELL) * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h + SWELL);
    ctx.save();
    ctx.translate(0, SWELL);
    this.pageShape(ctx, side, w, h);
    ctx.clip();
    const style = getComputedStyle(document.documentElement);
    const theme = rgb(style.getPropertyValue('--bg').trim() || '#fff');
    const dark = bright(theme) < 0.45;
    // White and near-white greys are a lamp, not paper. Leave tinted themes alone.
    const neutral = Math.max(...theme) - Math.min(...theme) < 10;
    const kind = this.host.paper(), stock = this.stock;
    // Print is light in a dark theme, so there the stock only tints the page.
    const tone = stock.tone ? (dark ? mix(theme, stock.tone, 0.05) : stock.tone)
      : bright(theme) > 0.92 && neutral ? mix(theme, [246, 238, 221], 0.75) : theme;
    ctx.fillStyle = css(tone);
    ctx.fillRect(0, -SWELL, w, h + SWELL);
    if (!this.grain.has(kind)) this.grain.set(kind, grainTile(dark, stock));
    ctx.fillStyle = ctx.createPattern(this.grain.get(kind)!, 'repeat')!;
    ctx.fillRect(0, -SWELL, w, h + SWELL);

    // The sheet dips into the spine and rises again just before it.
    const spine = side === 'left' ? w : 0, out = side === 'left' ? -1 : 1;
    const deep = Math.min(w * 0.16, 96);
    const shade: RGB = dark ? [0, 0, 0] : [92, 66, 34];
    let g = ctx.createLinearGradient(spine, 0, spine + out * deep, 0);
    const k = (dark ? 1.7 : 1) * stock.fold;
    g.addColorStop(0, css(shade, 0.34 * k));
    g.addColorStop(0.07, css(shade, 0.2 * k));
    g.addColorStop(0.3, css(shade, 0.075 * k));
    g.addColorStop(1, css(shade, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, -SWELL, w, h + SWELL);
    const lit = dark ? 0.018 : 0.2;
    g = ctx.createLinearGradient(spine + out * deep * 0.7, 0, spine + out * w, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.35, `rgba(255,255,255,${lit})`);
    g.addColorStop(1, css(shade, 0.045));
    ctx.fillStyle = g;
    ctx.fillRect(0, -SWELL, w, h + SWELL);

    if (this.host.print) {
      // An empty title asks for a blank sheet.
      if (info.title) this.printPage(ctx, this.host.print, side, w, h, dark);
      ctx.restore();
      return;
    }
    if (stock.through && info.title) this.showThrough(ctx, side, w, h, stock.through);

    // Running heads and page numbers.
    ctx.fillStyle = style.getPropertyValue('--text-muted').trim() || '#777';
    ctx.textBaseline = 'alphabetic';
    const pad = this.inset;
    const fit = (text: string, max: number) => {
      if (ctx.measureText(text).width <= max) return text;
      let s = text;
      while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
      return `${s.trimEnd()}…`;
    };
    ctx.font = "italic 13px 'Newsreader', Georgia, serif";
    const head = side === 'left' ? info.title : info.chapter || info.title;
    ctx.textAlign = 'center';
    ctx.fillText(fit(head, w - 2 * pad), w / 2, HEAD - 20);
    ctx.font = "12.5px 'Newsreader', Georgia, serif";
    const foot = side === 'left' ? info.left : info.right;
    if (foot) ctx.fillText(foot, w / 2, h - FOOT + 34);
    ctx.restore();
  }

  private printPage(ctx: CanvasRenderingContext2D, print: PrintedPages, side: 'left' | 'right', w: number, h: number, dark: boolean): void {
    if (this.stock.through) {
      ctx.save();
      ctx.globalAlpha = this.stock.through;
      print.behind(ctx, side, w, h, dark);
      ctx.restore();
    }
    print.paint(ctx, side, w, h, dark);
  }

  /** The outline of an open page. Paper swells up as it leaves the spine, and
      from the reader's side that lifts its top and bottom edges. */
  private pageShape(ctx: CanvasRenderingContext2D, side: 'left' | 'right', w: number, h: number): void {
    const rise = (s: number) => this.host.angle() ? SWELL * Math.min(1, s / 0.2) ** 0.55 * (s < 0.2 ? 1 : 1 - 0.8 * ((s - 0.2) / 0.8) ** 1.4) : 0;
    const at = (s: number) => side === 'right' ? s * w : (1 - s) * w;
    ctx.beginPath();
    for (let i = 0; i <= 48; i++) ctx.lineTo(at((i / 48) ** 1.6), -rise((i / 48) ** 1.6));
    for (let i = 48; i >= 0; i--) ctx.lineTo(at((i / 48) ** 1.6), h - rise((i / 48) ** 1.6));
    ctx.closePath();
  }

  /** The print on the back of a thin page, seen faintly and the wrong way round.
      The next and previous pages are already laid out beside the visible ones. */
  private showThrough(ctx: CanvasRenderingContext2D, side: 'left' | 'right', w: number, h: number, alpha: number): void {
    if (!this.spread) return;
    const c = document.createElement('canvas');
    c.width = Math.round(w); c.height = Math.round(h);
    const x = c.getContext('2d')!;
    const sheet = this.sheet;
    const from = side === 'left' ? sheet.x - w : sheet.x + 2 * w;
    x.setTransform(1, 0, 0, 1, -from, -sheet.y);
    try { this.scene.flat(() => paintContent(x, this.host.roots(true), { x: from, y: sheet.y + HEAD, w, h: h - HEAD - FOOT })); }
    catch { return; }
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(c, 0, 0, w, h);
    ctx.restore();
  }

  /** Pictures of the pages as they look now. */
  private snapshot(): Pages { return this.scene.flat(() => this.shoot()); }
  private shoot(): Pages {
    const dpr = this.sharpness, { print } = this.host;
    const roots = this.host.roots();
    const view = this.host.viewer.getBoundingClientRect();
    const stage = this.host.stage.getBoundingClientRect();
    const shoot = (page: HTMLCanvasElement, side: 'left' | 'right', left: number, pw: number) => {
      const c = document.createElement('canvas');
      c.width = page.width;
      c.height = page.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(page, 0, 0);
      const x = stage.left + left, y = stage.top + this.box.y;
      ctx.setTransform(dpr, 0, 0, dpr, -x * dpr, -(y - SWELL) * dpr);
      if (print) ctx.globalCompositeOperation = document.documentElement.dataset.appearance === 'dark' ? 'screen' : 'multiply';
      this.host.ink(ctx, 'under');
      if (print) {
        ctx.save();
        ctx.translate(x, y);
        print.marks(ctx, side, pw, this.box.h);
        ctx.restore();
        ctx.globalCompositeOperation = 'source-over';
      } else paintContent(ctx, roots, {
        x: Math.max(x, view.left), y: y + HEAD, w: pw, h: this.box.h - HEAD - FOOT,
      });
      this.host.ink(ctx, 'over');
      return c;
    };
    const { x, w } = this.box;
    const pw = this.spread ? w / 2 : w;
    return {
      left: this.spread ? shoot(this.pages.left, 'left', x, pw) : null,
      right: shoot(this.pages.right, 'right', x + w - pw, pw),
    };
  }

  private still(): boolean {
    return !this.leaf || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private draw(t: Turn): void {
    const { x, y, w, h } = this.box;
    const pw = this.spread ? w / 2 : w;
    this.leaf!.draw({
      p: t.p, dir: t.dir, spine: x + w - pw, top: y - SWELL, pw, ph: h + SWELL, swell: SWELL, view: this.scene.deep,
      width: this.host.stage.clientWidth, height: this.host.stage.clientHeight,
      spread: this.spread, under: t.under, bend: this.stock.bend, ghost: this.stock.ghost,
    });
  }

  private blank(): HTMLCanvasElement {
    const { w, h } = this.box;
    const c = document.createElement('canvas');
    this.paper(c, 'left', w, h, { title: '', chapter: '', left: '', right: '', progress: 0 });
    return c;
  }

  /** Covers the book with a picture of itself, moves the real text underneath,
      and leaves the leaf ready to move. Resolves null when there is no page to
      turn to. */
  private async begin(dir: TurnDir, held: boolean, go: () => Promise<void>): Promise<Turn | null> {
    this.active?.finish();
    const old = this.snapshot();
    const leaf = this.leaf!;
    const forward = dir === 'next';
    const face = forward ? old.right : old.left || this.blank();
    leaf.load('up', face);
    leaf.load('down', face);
    const under = this.spread || !forward;
    if (under) leaf.load('under', forward ? old.left! : old.right);
    const turn: Turn = {
      dir, p: 0, under, frame: 0, from: this.host.position(), ready: false, held, goal: 0, released: null,
      finish: () => {
        cancelAnimationFrame(turn.frame);
        this.overlay.classList.remove('on');
        if (this.active === turn) this.active = null;
      },
    };
    this.active = turn;
    this.draw(turn);
    this.overlay.classList.add('on');
    try { await go(); }
    catch (err) { turn.finish(); throw err; }
    if (this.active !== turn || this.dead) return null;
    if (this.host.position() === turn.from) { turn.finish(); return null; }
    this.refresh();
    const now = this.snapshot();
    leaf.load('down', forward ? now.left || this.blank() : now.right);
    turn.ready = true;
    return turn;
  }

  /** A page is on its way over, or held by the reader's finger. */
  get turning(): boolean { return !!this.active || !!this.drag?.moved; }

  /** Turns one page. Resolves once the new text is in place, which is before
      the leaf has finished falling, so callers need not wait for the animation. */
  async turn(dir: TurnDir, go: () => Promise<void> = () => this.host.go(dir)): Promise<void> {
    if (this.still()) { await go(); this.refresh(); return; }
    const hurried = performance.now() - this.lastTurn < 800;
    this.lastTurn = performance.now();
    const turn = await this.begin(dir, false, go);
    if (turn) this.run(turn, 1, (hurried ? 340 : 680) * this.stock.haste);
  }

  private run(turn: Turn, to: 0 | 1, ms: number, after?: () => void): void {
    const from = turn.p, start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / ms));
      // The leaf's own bend already eases the start; this lets it settle softly.
      const e = 1 - (1 - t) ** 1.7;
      turn.p = from + (to - from) * e;
      this.draw(turn);
      if (t < 1) turn.frame = requestAnimationFrame(step);
      else { if (after) after(); else turn.finish(); }
    };
    turn.frame = requestAnimationFrame(step);
  }

  /* Taking hold of the outer edge of a page and pulling it over. */
  private bindEdges(): void {
    const { signal } = this.stop;
    for (const dir of ['prev', 'next'] as const) {
      const edge = this.host.edges[dir];
      edge.addEventListener('pointerdown', e => {
        if (e.button) return;
        this.drag = { id: e.pointerId, x: e.clientX, dir, at: performance.now(), moved: false, swallow: false };
        edge.setPointerCapture(e.pointerId);
      }, { signal });
      edge.addEventListener('pointermove', e => {
        const d = this.drag;
        if (!d || d.id !== e.pointerId) return;
        const pull = (d.x - e.clientX) * (dir === 'next' ? 1 : -1);
        if (!d.moved && pull > 6 && !this.still()) { d.moved = d.swallow = true; void this.pull(dir); }
        if (d.moved && this.active?.held) this.active.goal = this.goalFor(e, dir);
      }, { signal });
      const drop = (e: PointerEvent) => {
        const d = this.drag;
        if (!d || d.id !== e.pointerId) return;
        this.drag = d.moved ? d : null;
        if (!d.moved || !this.active?.held) return;
        // Past the middle it falls over; short of that it falls back. A flick always turns.
        const flick = performance.now() - d.at < 260;
        this.active.released = e.type === 'pointerup' && (flick || this.active.goal > 0.42);
      };
      edge.addEventListener('pointerup', drop, { signal });
      edge.addEventListener('pointercancel', drop, { signal });
      // A drag ends in a click on the button, which would turn a second page.
      edge.addEventListener('click', e => {
        if (this.drag?.swallow) { e.stopImmediatePropagation(); e.preventDefault(); }
        this.drag = null;
      }, { signal, capture: true });
    }
  }

  private goalFor(e: PointerEvent, dir: TurnDir): number {
    const { x, w } = this.box;
    const pw = this.spread ? w / 2 : w;
    const spine = this.host.stage.getBoundingClientRect().left + x + w - pw;
    return turnForEdge(Math.max(-1, Math.min(1, (this.scene.toPaper(e.clientX, e.clientY).x - spine) / pw * (dir === 'next' ? 1 : -1))), this.stock.bend);
  }

  private async pull(dir: TurnDir): Promise<void> {
    const pending = this.begin(dir, true, () => this.host.go(dir));
    const held = this.active;
    const turn = await pending.catch(() => null);
    if (!turn || turn !== held) return;
    const follow = () => {
      if (this.active !== turn) return;
      turn.p += (turn.goal - turn.p) * 0.32;
      this.draw(turn);
      if (turn.released === null) { turn.frame = requestAnimationFrame(follow); return; }
      if (turn.released) this.run(turn, 1, 200 + 420 * (1 - turn.p));
      else this.run(turn, 0, 160 + 300 * turn.p, () => {
        void this.host.restore(turn.from).catch(() => {}).finally(() => { this.refresh(); turn.finish(); });
      });
    };
    follow();
  }
}
