/* Paints what is currently on screen inside a page into a 2D canvas, so the
   page can be bent and turned (see book-view.ts). It reads the live layout
   (word rectangles, computed styles) rather than laying anything out itself,
   which keeps the picture on top of the real text to within a pixel. Things it
   does not know how to draw (MathML, forms, ::before text) are simply absent
   while a page is moving and appear when it lands. */

export interface PaintRoot {
  doc: Document;
  root: HTMLElement;
  /** Offset from the root document's viewport to the top window's viewport. */
  dx: number;
  dy: number;
  /** Extra coloured boxes in top-window coordinates (highlights). */
  marks: { x: number; y: number; w: number; h: number; color: string }[];
}

export interface Box { x: number; y: number; w: number; h: number }

const hits = (r: DOMRect, c: Box) =>
  r.width > 0 && r.height > 0 && r.right > c.x && r.left < c.x + c.w && r.bottom > c.y && r.top < c.y + c.h;

const CLEAR = /^(transparent|rgba\(.*,\s*0\))$/;
const svgCache = new WeakMap<Element, HTMLImageElement>();

function svgImage(svg: SVGSVGElement, r: DOMRect): HTMLImageElement {
  let img = svgCache.get(svg);
  if (!img) {
    img = new Image();
    const copy = svg.cloneNode(true) as SVGSVGElement;
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    copy.style.color = svg.ownerDocument.defaultView!.getComputedStyle(svg).color;   // for currentColor
    copy.setAttribute('width', String(r.width));
    copy.setAttribute('height', String(r.height));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(copy));
    svgCache.set(svg, img);
  }
  return img;
}

const imageCache = new WeakMap<Element, HTMLImageElement>();
function linkedImage(node: Element): HTMLImageElement {
  let img = imageCache.get(node);
  if (!img) {
    img = new Image();
    img.src = (node as SVGImageElement).href?.baseVal || '';
    imageCache.set(node, img);
  }
  return img;
}

/** Starts decoding SVG pictures so they are ready by the time a page turns. */
export function warmPictures(roots: PaintRoot[]): void {
  for (const { root } of roots) {
    for (const svg of root.querySelectorAll<SVGSVGElement>('svg')) {
      const inner = svg.querySelectorAll('image');
      if (inner.length) inner.forEach(linkedImage);
      else {
        const r = svg.getBoundingClientRect();
        if (r.width && r.height) svgImage(svg, r);
      }
    }
  }
}

function drawPicture(ctx: CanvasRenderingContext2D, img: CanvasImageSource, r: DOMRect, fit = 'fill'): void {
  const nw = (img as HTMLImageElement).naturalWidth || (img as HTMLCanvasElement).width;
  const nh = (img as HTMLImageElement).naturalHeight || (img as HTMLCanvasElement).height;
  if (!nw || !nh || ((img as HTMLImageElement).complete === false)) return;
  let { left: x, top: y, width: w, height: h } = r;
  if (fit === 'contain' || fit === 'scale-down') {
    const k = Math.min(w / nw, h / nh);
    x += (w - nw * k) / 2; y += (h - nh * k) / 2; w = nw * k; h = nh * k;
  }
  try { ctx.drawImage(img, x, y, w, h); } catch { /* not decodable */ }
}

function drawBox(ctx: CanvasRenderingContext2D, node: Element, cs: CSSStyleDeclaration, clip: Box): void {
  const fill = CLEAR.test(cs.backgroundColor) ? '' : cs.backgroundColor;
  const sides = (['Top', 'Right', 'Bottom', 'Left'] as const).map(side => {
    const w = parseFloat(cs[`border${side}Width`]);
    return cs[`border${side}Style`] === 'none' || CLEAR.test(cs[`border${side}Color`]) ? 0 : w;
  });
  if (!fill && !sides.some(Boolean)) return;
  const rects = node.getClientRects();
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (!hits(r, clip)) continue;
    if (fill) {
      ctx.fillStyle = fill;
      const radius = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, r.height / 2, r.width / 2);
      ctx.beginPath();
      if (radius && ctx.roundRect) ctx.roundRect(r.left, r.top, r.width, r.height, radius);
      else ctx.rect(r.left, r.top, r.width, r.height);
      ctx.fill();
    }
    const [t, rt, b, l] = sides;
    if (t && i === 0) { ctx.fillStyle = cs.borderTopColor; ctx.fillRect(r.left, r.top, r.width, t); }
    if (b && i === rects.length - 1) { ctx.fillStyle = cs.borderBottomColor; ctx.fillRect(r.left, r.bottom - b, r.width, b); }
    if (l) { ctx.fillStyle = cs.borderLeftColor; ctx.fillRect(r.left, r.top, l, r.height); }
    if (rt) { ctx.fillStyle = cs.borderRightColor; ctx.fillRect(r.right - rt, r.top, rt, r.height); }
  }
}

function drawMarker(ctx: CanvasRenderingContext2D, li: Element, cs: CSSStyleDeclaration, clip: Box): void {
  const type = cs.listStyleType;
  if (type === 'none' || cs.display !== 'list-item') return;
  const r = li.getClientRects()[0];
  if (!r || !hits(new DOMRect(r.left, r.top, r.width, 1), clip)) return;
  const size = parseFloat(cs.fontSize);
  const line = parseFloat(cs.lineHeight) || size * 1.5;
  const y = r.top + parseFloat(cs.paddingTop) + line / 2;
  ctx.fillStyle = cs.color;
  if (/disc|circle|square/.test(type)) {
    ctx.beginPath();
    ctx.arc(r.left - size * 0.62, y, size * 0.17, 0, Math.PI * 2);
    if (type === 'circle') { ctx.strokeStyle = cs.color; ctx.lineWidth = 1; ctx.stroke(); } else ctx.fill();
  } else if (type === 'decimal') {
    const list = li.parentElement as HTMLOListElement | null;
    const n = (li as HTMLLIElement).value ||
      (list?.start || 1) + Array.from(list?.children || []).filter(c => c.tagName === 'LI').indexOf(li);
    ctx.font = fontOf(cs);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${n}.`, r.left - size * 0.38, y);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }
}

const fontOf = (cs: CSSStyleDeclaration) =>
  `${cs.fontStyle} ${cs.fontVariantCaps === 'small-caps' ? 'small-caps ' : ''}${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;

function shown(text: string, transform: string): string {
  if (transform === 'uppercase') return text.toUpperCase();
  if (transform === 'lowercase') return text.toLowerCase();
  if (transform === 'capitalize') return text.replace(/^\P{L}*\p{L}/u, s => s.toUpperCase());
  return text;
}

function underlined(node: Element, root: Element): string {
  for (let n: Element | null = node, i = 0; n && n !== root && i < 4; n = n.parentElement, i++) {
    const cs = n.ownerDocument.defaultView!.getComputedStyle(n);
    if (cs.textDecorationLine.includes('underline')) return cs.textDecorationColor;
    if (!cs.display.startsWith('inline')) break;
  }
  return '';
}

function drawText(ctx: CanvasRenderingContext2D, node: Text, cs: CSSStyleDeclaration, clip: Box, root: Element): void {
  const doc = node.ownerDocument;
  const range = doc.createRange();
  range.selectNodeContents(node);
  if (!Array.from(range.getClientRects()).some(r => hits(r, clip))) return;
  ctx.font = fontOf(cs);
  if ('letterSpacing' in ctx) (ctx as any).letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
  ctx.fillStyle = cs.color;
  const rtl = cs.direction === 'rtl';
  ctx.direction = rtl ? 'rtl' : 'ltr';
  ctx.textAlign = rtl ? 'right' : 'left';
  const ascent = ctx.measureText('x').fontBoundingBoxAscent;
  const line = underlined(node.parentElement!, root);
  const put = (from: number, to: number, r: DOMRect) => {
    const y = r.top + ascent;
    ctx.fillText(shown(node.data.slice(from, to), cs.textTransform), rtl ? r.right : r.left, y);
    if (line) {
      ctx.save();
      ctx.fillStyle = line;
      ctx.fillRect(r.left, y + 2, r.width, 1);
      ctx.restore();
    }
  };
  const words = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = words.exec(node.data))) {
    range.setStart(node, m.index);
    range.setEnd(node, m.index + m[0].length);
    const rects = range.getClientRects();
    if (rects.length === 1) {
      if (hits(rects[0], clip)) put(m.index, m.index + m[0].length, rects[0]);
      continue;
    }
    // A word broken over two lines or pages: place it piece by piece.
    let at = m.index;
    for (const ch of m[0]) {
      range.setStart(node, at);
      range.setEnd(node, at + ch.length);
      const r = range.getBoundingClientRect();
      if (hits(r, clip)) put(at, at + ch.length, r);
      at += ch.length;
    }
  }
}

/** Draws every visible part of `roots` that falls inside `box` (top-window
    coordinates). `ctx` must already map top-window coordinates to pixels. */
export function paintContent(ctx: CanvasRenderingContext2D, roots: PaintRoot[], box: Box): void {
  const base = ctx.getTransform();
  for (const src of roots) {
    const win = src.doc.defaultView;
    if (!win) continue;
    // A canvas resolves fonts through its own document, and each EPUB section
    // loads its fonts in its own iframe.
    let target = ctx;
    if (src.doc !== ctx.canvas.ownerDocument) {
      const own = src.doc.createElement('canvas');
      own.width = ctx.canvas.width;
      own.height = ctx.canvas.height;
      target = own.getContext('2d')!;
      target.setTransform(base);
    }
    target.save();
    target.beginPath();
    target.rect(box.x, box.y, box.w, box.h);
    target.clip();
    for (const m of src.marks) { target.fillStyle = m.color; target.fillRect(m.x, m.y, m.w, m.h); }
    target.translate(src.dx, src.dy);
    const clip = { x: box.x - src.dx, y: box.y - src.dy, w: box.w, h: box.h };

    const visit = (node: Element): void => {
      const cs = win.getComputedStyle(node);
      if (cs.display === 'none' || cs.opacity === '0') return;
      // The root itself is one opening wide; its later columns overflow it.
      if (node !== src.root && cs.display !== 'contents') {
        const r = node.getBoundingClientRect();
        // A zero-size box can still have overflowing children (floats).
        if (r.width && r.height && !hits(r, clip)) return;
      }
      const visible = cs.visibility !== 'hidden';
      const alpha = target.globalAlpha;
      target.globalAlpha = alpha * Number(cs.opacity);
      if (visible && node !== src.root) drawBox(target, node, cs, clip);
      const tag = node.tagName.toLowerCase();
      if (tag === 'img' || tag === 'canvas') {
        if (visible) drawPicture(target, node as HTMLImageElement, node.getBoundingClientRect(), cs.objectFit);
      } else if (tag === 'svg') {
        const inner = node.querySelectorAll('image');
        if (inner.length) inner.forEach(i => drawPicture(target, linkedImage(i), i.getBoundingClientRect(), 'contain'));
        else {
          const r = node.getBoundingClientRect();
          drawPicture(target, svgImage(node as SVGSVGElement, r), r);
        }
      } else if (!/^(script|style|noscript|iframe|video|audio)$/.test(tag)) {
        if (tag === 'li' && visible) drawMarker(target, node, cs, clip);
        for (const child of node.childNodes) {
          if (child.nodeType === 1) visit(child as Element);
          else if (child.nodeType === 3 && visible && (child as Text).data.trim()) {
            drawText(target, child as Text, cs, clip, src.root);
          }
        }
      }
      target.globalAlpha = alpha;
    };
    visit(src.root);
    target.restore();
    if (target !== ctx) {
      ctx.save();
      ctx.resetTransform();
      ctx.drawImage(target.canvas, 0, 0);
      ctx.restore();
    }
  }
}
