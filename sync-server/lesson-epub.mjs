// A lesson (one HTML file with TeX equations, tap-to-open answers and live figures;
// see docs/lessons.md) -> EPUB 3 for e-readers, which run no scripts.
//
// The same file is shown interactively by web/src/lesson.ts. Here every part gets
// its paper form: equations become MathML, answers move to the end of the book behind a
// link each, steps are all shown, and a live figure keeps only its still picture.
import katex from 'katex';
import { parseDocument } from 'htmlparser2';
import { markdownToEpub, nodesToEpub, escText, escAttr, xmlSafe, textOf } from './epub.mjs';
import { splitMath, texMacros, TEX_OPTIONS } from './lesson-math.mjs';

/** Formats that are turned into an EPUB for e-readers. */
export const MADE_INTO_EPUB = new Set(['md', 'html']);

/** @param {{ id: string, title?: string, author?: string }} book */
export const documentToEpub = (format, text, book) =>
  format === 'html' ? lessonToEpub({ ...book, html: text }) : markdownToEpub({ ...book, markdown: text });

/* ------------------------------------------------------------ equations */

// Many fonts on e-readers have the letters themselves (ℝ, 𝓛) but not the MathML way of asking for them.
const LETTERS = {
  'double-struck': { upper: 0x1d538, lower: 0x1d552, digit: 0x1d7d8, C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' },
  script: { upper: 0x1d49c, lower: 0x1d4b6, B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ', e: 'ℯ', g: 'ℊ', o: 'ℴ' },
  fraktur: { upper: 0x1d504, lower: 0x1d51e, C: 'ℭ', H: 'ℌ', I: 'ℑ', R: 'ℜ', Z: 'ℨ' },
};
const letter = (set, c) => set[c] ??
  (/[A-Z]/.test(c) ? String.fromCodePoint(set.upper + c.charCodeAt(0) - 65)
    : /[a-z]/.test(c) ? String.fromCodePoint(set.lower + c.charCodeAt(0) - 97)
    : /\d/.test(c) && set.digit ? String.fromCodePoint(set.digit + Number(c)) : c);

function mathml(tex, display, macros) {
  let made;
  try { made = katex.renderToString(tex, { ...TEX_OPTIONS, output: 'mathml', displayMode: display, throwOnError: true, macros }); }
  catch { return `<code>${escText(xmlSafe(tex))}</code>`; }      // shown as written rather than lost
  const math = /<math[\s\S]*<\/math>/.exec(made)[0]
    .replace(/<annotation[\s\S]*?<\/annotation>/g, '').replace(/<\/?semantics>/g, '')
    .replace(/<(mi|mn|mtext) mathvariant="(double-struck|script|fraktur)">([^<&]*)</g,
      (_, tag, kind, text) => `<${tag} mathvariant="normal">${[...text].map(c => letter(LETTERS[kind], c)).join('')}<`);
  return display ? `<div class="equation">${math}</div>` : math;
}

/** Equations the author wrote as MathML pass through, tag by tag. */
const MATHML = new Set(['math', 'mrow', 'mi', 'mn', 'mo', 'mtext', 'mspace', 'ms', 'mfrac', 'msqrt', 'mroot', 'mstyle', 'mpadded', 'mphantom', 'menclose',
  'msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover', 'mmultiscripts', 'mprescripts', 'none', 'mtable', 'mtr', 'mtd', 'semantics']);
const MATHML_ATTRS = new Set(['display', 'mathvariant', 'stretchy', 'fence', 'separator', 'form', 'accent', 'accentunder', 'width', 'height', 'depth',
  'linethickness', 'displaystyle', 'scriptlevel', 'columnalign', 'rowalign', 'columnspacing', 'rowspacing', 'lspace', 'rspace', 'movablelimits',
  'largeop', 'minsize', 'maxsize', 'notation', 'columnspan', 'rowspan']);

/* ------------------------------------------------------------ drawings */

const SVG = new Set(['svg', 'g', 'defs', 'symbol', 'use', 'path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse', 'text', 'tspan',
  'marker', 'clipPath', 'mask', 'pattern', 'linearGradient', 'radialGradient', 'stop', 'title', 'desc']);

/** Writes out the tags and attributes `allow` accepts, and everything else inside them as if it were not there. */
function serialize(node, tags, allow, root = '') {
  if (node.type === 'text') return escText(xmlSafe(node.data));
  if (node.type !== 'tag' || !tags.has(node.name)) return '';
  const attrs = Object.entries(node.attribs).filter(([k, v]) => /^[a-zA-Z][\w-]*$/.test(k) && allow(k, v))
    .map(([k, v]) => ` ${k}="${escAttr(xmlSafe(v))}"`).join('');
  return `<${node.name}${root}${attrs}>${node.children.map(c => serialize(c, tags, allow)).join('')}</${node.name}>`;
}
// References may only point inside the drawing.
const svgAttr = (k, v) => !/^on|^xmlns|^style$/i.test(k) && (k !== 'href' || v.startsWith('#')) && !/url\(\s*['"]?(?!['"]?#)/i.test(v);

function svgFile(node) {
  const a = node.attribs, box = (a.viewBox || '').trim().split(/[\s,]+/).map(Number);
  if (box.length === 4 && box.every(Number.isFinite) && (!/^[\d.]+(px)?$/.test(a.width || '') || !/^[\d.]+(px)?$/.test(a.height || ''))) {
    a.width = String(box[2]); a.height = String(box[3]);
  }
  return Buffer.from('<?xml version="1.0" encoding="utf-8"?>\n' + serialize(node, SVG, svgAttr, ' xmlns="http://www.w3.org/2000/svg"'), 'utf8');
}

/* ------------------------------------------------------------ the paper form */

const CSS = `
.equation{margin:.8em 0;text-align:center}.para{margin:1em 0}.ask{margin:.6em 0}.ask a{font-weight:bold}
.note{border:1px solid #666;padding:.4em .8em;margin:1em 0}.missing{font-style:italic}
figure{text-align:center}.answers{page-break-before:always}.answer{margin:1.2em 0}.answer .label{font-weight:bold}
.choices{list-style-type:upper-alpha}`;

const tag = (name, children, own) => ({ type: 'tag', name, attribs: {}, children, own });
const text = data => ({ type: 'text', data });
const has = (node, name) => (node.attribs?.class || '').split(/\s+/).includes(name);
const isTag = (node, name) => node.type === 'tag' && node.name.toLowerCase() === name;
const find = (nodes, test) => { for (const n of nodes) { if (test(n)) return n; const got = find(n.children || [], test); if (got) return got; } };

export async function lessonToEpub({ html, title, author, ...book }) {
  // Case is kept because SVG needs it (viewBox).
  const doc = parseDocument(html, { decodeEntities: true, lowerCaseTags: false, lowerCaseAttributeNames: false });
  const meta = name => find(doc.children, n => isTag(n, 'meta') && n.attribs.name === name)?.attribs.content;
  const macros = texMacros(meta('tex-macros'));
  const drawn = [], answers = [];

  /** Leaves a link in the text and files the answer under it. */
  const answer = (label, children) => {
    const n = answers.length + 1;
    answers.push(tag('div', [
      tag('p', [tag('a', [text(`${n}. ${label}`)], { href: `#ask-${n}` })], { class: 'label' }), ...children,
    ], { id: `answer-${n}`, class: 'answer' }));
    return tag('p', [tag('a', [text(`${label} (${n})`)], { href: `#answer-${n}`, id: `ask-${n}`, 'epub:type': 'noteref' })], { class: 'ask' });
  };

  const paper = (nodes, inAnswer) => nodes.flatMap(node => {
    if (node.type === 'text') return splitMath(node.data).map(p => p.tex === undefined ? text(p.text) : { xhtml: mathml(p.tex, p.display, macros) });
    if (node.type !== 'tag') return [];
    const name = node.name.toLowerCase();
    const inside = () => paper(node.children, inAnswer);
    if (name === 'pre' || name === 'code' || name === 'kbd' || name === 'samp') return [node];
    if (name === 'math') return [{ xhtml: serialize(node, MATHML, k => MATHML_ATTRS.has(k), ' xmlns="http://www.w3.org/1998/Math/MathML"') }];
    if (name === 'svg') {
      const label = node.attribs['aria-label'] || textOf(find(node.children, n => isTag(n, 'title')) || { children: [] });
      const img = { type: 'tag', name: 'img', attribs: { alt: label.trim() }, children: [] };
      drawn.push({ node: img, path: `images/drawing-${drawn.length + 1}.svg`, bytes: svgFile(node), type: { ext: 'svg', mime: 'image/svg+xml' } });
      return [img];
    }
    if (name === 'details') {
      const summary = node.children.find(n => isTag(n, 'summary'));
      const label = (summary && textOf({ children: [summary] }).replace(/\s+/g, ' ').trim()) || 'Answer';
      const rest = node.children.filter(n => n !== summary);
      // An answer inside an answer is simply shown.
      if (inAnswer) return [tag('p', [tag('strong', summary ? paper(summary.children, true) : [text(label)])]), ...paper(rest, true)];
      return [answer(splitMath(label).some(p => p.tex) ? 'Answer' : label, paper(rest, true))];
    }
    if ((name === 'ul' || name === 'ol') && has(node, 'choices')) {
      const items = node.children.filter(n => isTag(n, 'li'));
      const list = tag('ol', items.map(li => tag('li', paper(li.children, true))), { class: 'choices' });
      const said = items.map((li, i) => ({ letter: String.fromCharCode(65 + i), right: 'data-correct' in li.attribs, note: li.attribs['data-note'] || '' }))
        .filter(c => c.right || c.note).sort((a, b) => b.right - a.right);
      if (!said.length) return [list];
      const lines = said.map(c => tag('p', [tag('strong', [text(`${c.letter} is ${c.right ? 'right' : 'not right'}. `)]), ...paper([text(c.note)], true)]));
      return inAnswer ? [list, ...lines] : [list, answer('Answer', lines)];
    }
    if (name === 'figure' && has(node, 'live')) {
      const still = inside();
      const shown = find(still, n => isTag(n, 'img') || isTag(n, 'table'));
      return [tag('figure', shown ? still : [tag('p', [text('This figure moves. Open the lesson in Read on the web to try it.')], { class: 'missing' }), ...still])];
    }
    const children = inside();
    // A displayed equation is a block, which a paragraph can't hold.
    if (name === 'p' && children.some(c => c.xhtml?.startsWith('<div'))) return [tag('div', children, { class: 'para' })];
    return [{ ...node, children, ...(has(node, 'note') && { own: { class: 'note' } }) }];
  });

  const body = find(doc.children, n => isTag(n, 'body'));
  const nodes = paper(body ? body.children : doc.children.filter(n => !isTag(n, 'head')), false);
  if (answers.length) nodes.push(tag('div', [tag('h2', [text('Answers')]), ...answers], { class: 'answers' }));
  const named = find(doc.children, n => isTag(n, 'title'));
  return nodesToEpub({ ...book, nodes, drawn, css: CSS, title: title || (named && textOf(named).trim()), author: author || meta('author') });
}
