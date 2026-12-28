// The parts of a lesson (docs/lessons.md) that the web reader and the e-reader
// version must agree on: where the equations are, and how one is said in words.
// Imported by web/src/lesson.ts too, so nothing here may depend on Node.

/** KaTeX settings for text that comes from outside the app. */
export const TEX_OPTIONS = { trust: false, strict: 'ignore', maxSize: 20, maxExpand: 1000 };

/**
 * Splits text at \( \), \[ \] and $$ $$. A single $ is left alone: it is usually money.
 * @returns {{ text?: string, tex?: string, display?: boolean }[]}
 */
export function splitMath(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(/\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$/g)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ tex: (m[1] ?? m[2] ?? m[3]).trim(), display: m[1] === undefined });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** Shorthands from <meta name="tex-macros" content='{"\\R":"\\mathbb{R}"}'>. */
export function texMacros(json) {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(json || '{}'))
      .filter(([name, body]) => /^\\([a-zA-Z]+|.)$/.test(name) && typeof body === 'string').slice(0, 200));
  } catch { return {}; }
}

const WORDS = {
  '+': 'plus', '-': 'minus', '=': 'equals', '<': 'is less than', '>': 'is greater than', '/': 'over', '*': 'times', '|': '', '~': '', "'": 'prime',
  cdot: 'times', times: 'times', div: 'divided by', pm: 'plus or minus', mp: 'minus or plus', le: 'is at most', leq: 'is at most',
  ge: 'is at least', geq: 'is at least', lt: 'is less than', gt: 'is greater than', ne: 'is not equal to', neq: 'is not equal to',
  approx: 'is about', equiv: 'is equivalent to', sim: 'is distributed as', propto: 'is proportional to', in: 'in', notin: 'not in',
  subset: 'is a subset of', subseteq: 'is a subset of', cup: 'union', cap: 'intersection', to: 'to', rightarrow: 'to', mapsto: 'maps to',
  Rightarrow: 'implies', implies: 'implies', iff: 'if and only if', infty: 'infinity', partial: 'partial', nabla: 'gradient of',
  sum: 'the sum', prod: 'the product', int: 'the integral', lim: 'the limit', forall: 'for all', exists: 'there exists',
  ldots: 'and so on', cdots: 'and so on', dots: 'and so on', langle: 'the inner product of', rangle: '', circ: 'degrees', top: 'transpose',
  perp: 'is perpendicular to', parallel: 'is parallel to', angle: 'angle', triangle: 'triangle', prime: 'prime', mid: 'given', colon: '',
  oplus: 'direct sum', otimes: 'tensor', odot: 'times entry by entry', setminus: 'without', emptyset: 'the empty set', varnothing: 'the empty set',
  bigcup: 'the union', bigcap: 'the intersection', lfloor: 'the floor of', rfloor: '', lceil: 'the ceiling of', rceil: '',
  Longrightarrow: 'implies', longrightarrow: 'to', leftarrow: 'gets', cong: 'is isomorphic to', ll: 'is much less than', gg: 'is much greater than',
  vdots: 'and so on', ddots: 'and so on', bmod: 'mod', pmod: 'mod', ell: 'l', hbar: 'h bar', dagger: 'dagger',
  Vert: 'the norm', lVert: 'the norm of', rVert: '', '\\|': 'the norm', lvert: 'the size of', rvert: '', vert: '',
};
const BIG = new Set(['sum', 'prod', 'int', 'lim', 'max', 'min', 'sup', 'inf', 'bigcup', 'bigcap']);
const SILENT = new Set(['left', 'right', 'big', 'Big', 'bigl', 'bigr', 'Bigl', 'Bigr', 'bigg', 'Bigg', 'quad', 'qquad', 'displaystyle', 'textstyle',
  'limits', 'nolimits', 'nonumber', 'notag', 'hline']);
const WRAPS = new Set(['mathbf', 'mathbb', 'mathcal', 'mathfrak', 'mathit', 'mathsf', 'boldsymbol', 'bm', 'underline', 'overbrace', 'underbrace', 'boxed', 'phantom']);
const PLAIN = new Set(['text', 'textbf', 'textit', 'mathrm', 'operatorname', 'mbox']);
const ACCENTS = { hat: 'hat', widehat: 'hat', bar: 'bar', overline: 'bar', tilde: 'tilde', widetilde: 'tilde', vec: 'vector', dot: 'dot', ddot: 'double dot' };

/** An equation in words, for read-aloud, search and screen readers: "a squared plus b squared equals c squared". */
export function spokenTex(tex) {
  let i = 0;
  const blank = () => { while (/\s/.test(tex[i] || '')) i++; };
  const raw = () => {                       // the text of {...}, or the next character
    blank();
    if (tex[i] !== '{') return tex[i++] || '';
    const from = ++i;
    for (let depth = 1; i < tex.length; i++) {
      if (tex[i] === '\\') { i++; continue; }
      if (tex[i] === '{') depth++;
      else if (tex[i] === '}' && !--depth) break;
    }
    return tex.slice(from, i++);
  };
  const one = () => {                       // one argument, in words
    blank();
    if (tex[i] === '{') { i++; return run('}'); }
    return next().words;
  };
  function next() {
    blank();
    const c = tex[i++];
    if (c === undefined) return { words: '' };
    if (c === '{') return { words: run('}') };
    if (/\d/.test(c)) { const n = /^\d+(?:\.\d+)?/.exec(tex.slice(i - 1))[0]; i += n.length - 1; return { words: n }; }
    if (c !== '\\') return { words: WORDS[c] ?? (c === '&' ? '' : c) };
    const name = /^(?:[a-zA-Z]+|[\s\S])/.exec(tex.slice(i))?.[0] || '';
    i += name.length;
    if (name === '\\') return { words: ';' };
    if (name === '|') return { words: WORDS['\\|'] };
    if (name === '{' || name === '}') return { words: '' };
    if (/^[^a-zA-Z]$/.test(name)) return { words: /[%$#&]/.test(name) ? name : '' };
    if (/^[dt]?frac$|^cfrac$/.test(name)) { const top = one(); return { words: `${top} over ${one()}` }; }
    if (name === 'binom') { const top = one(); return { words: `${top} choose ${one()}` }; }
    if (name === 'sqrt') {
      blank();
      let root = 'the square root of';
      if (tex[i] === '[') { const end = tex.indexOf(']', i); if (end > 0) { root = `the root ${tex.slice(i + 1, end)} of`; i = end + 1; } }
      return { words: `${root} ${one()}` };
    }
    if (name === 'left' || name === 'right') { blank(); if (tex[i] === '.') i++; return { words: '' }; }
    if (name === 'begin' || name === 'end') {
      const kind = raw();
      if (kind === 'array' && name === 'begin') raw();
      return { words: name === 'begin' && /matrix/.test(kind) ? 'the matrix' : '' };
    }
    if (name === 'tag' || name === 'label') { raw(); return { words: '' }; }
    if (PLAIN.has(name)) return { words: raw() };
    if (WRAPS.has(name)) return { words: one() };
    if (ACCENTS[name]) return { words: `${one()} ${ACCENTS[name]}` };
    if (SILENT.has(name)) return { words: '' };
    return { words: WORDS[name] ?? name.replace(/^var(?=[a-z])/, ''), big: BIG.has(name) };
  }
  function run(until) {
    const parts = [];
    let big = false;
    while (i < tex.length) {
      blank();
      if (tex[i] === until) { i++; break; }
      if (tex[i] === '}') { i++; continue; }
      if (tex[i] === '_') { i++; const low = one(); parts.push(big ? `over ${low}` : `sub ${low}`); continue; }
      if (tex[i] === '^') {
        i++;
        const high = one();
        parts.push(big ? `up to ${high}` : high === '2' ? 'squared' : high === '3' ? 'cubed'
          : /^(T|transpose|prime|degrees)$/.test(high) ? high.replace('T', 'transpose') : high === '*' || high === 'times' ? 'star'
          : high === 'minus 1' ? 'inverse' : `to the power ${high}`);
        continue;
      }
      const got = next();
      big = !!got.big;
      if (got.words) parts.push(got.words);
    }
    return parts.join(' ').replace(/\s+/g, ' ').replace(/ ([,.;:)!])/g, '$1').replace(/\( /g, '(').trim();
  }
  return run('');
}
