// Markdown lesson sources -> interactive lesson files for Read (docs/lessons.md).
//
//   node scripts/make-lessons.mjs <sources folder> <output folder> [--pictures <folder>] [--live <folder>] [--author "..."]
//
// Sources: Markdown with front matter, $...$ and $$...$$ equations, ```figure blocks, and
// ::: {.hook} {.pause} {.reveal} {.example} {.key} {.check} {.answers} blocks.
// Pictures (<source name>.<figure id>.png) come from scripts/lesson-figures.py. A script
// named <figure id>.js in the live folder makes that figure interactive on the web.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Marked } from 'marked';

const { positionals: [from, to], values } = parseArgs({ allowPositionals: true,
  options: { pictures: { type: 'string' }, live: { type: 'string' }, author: { type: 'string', default: 'Lesson' } } });
if (!from || !to) { console.error('Usage: node scripts/make-lessons.mjs <sources> <output> [--pictures dir] [--live dir] [--author name]'); process.exit(2); }

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const LABELS = { hook: 'To start with', pause: 'Pause and think', example: 'Worked example', key: 'What to remember' };

let file, warn;
/** The items of a list block's tokens, when the block is one list and nothing else. */
const onlyList = tokens => {
  const real = tokens.filter(t => t.type !== 'space');
  return real.length === 1 && real[0].type === 'list' ? real[0] : null;
};

function figure(info, code) {
  const id = /\bid=([\w-]+)/.exec(info)?.[1] || '', caption = /\bcaption="([^"]*)"/.exec(info)?.[1] || '';
  const picture = values.pictures && path.join(values.pictures, `${file}.${id}.png`);
  const script = values.live && path.join(values.live, `${id}.js`);
  const live = !!script && fs.existsSync(script);
  let still = '';
  if (picture && fs.existsSync(picture)) still = `<img alt="${esc(caption)}" src="data:image/png;base64,${fs.readFileSync(picture).toString('base64')}">`;
  else warn(`figure ${id} has no picture`);
  return `<figure${live ? ' class="live"' : ''}>${still}${live ? `<script>\n${fs.readFileSync(script, 'utf8').replace(/<\/(?=script)/gi, '<\\/')}</script>` : ''}` +
    `<figcaption>${esc(caption)}</figcaption></figure>\n`;
}

const marked = new Marked({
  gfm: true,
  renderer: { code({ lang, text }) { return /^figure\b/.test(lang || '') ? figure(lang, text) : false; } },
  extensions: [
    { name: 'equation', level: 'block', start: s => s.match(/^\$\$/m)?.index,
      tokenizer(s) { const m = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(s); if (m) return { type: 'equation', raw: m[0], tex: m[1].trim() }; },
      renderer: t => `<div>\\[${esc(t.tex)}\\]</div>\n` },
    // Pandoc's rule: no space just inside the signs, and no digit after the last, so prices stay prices.
    { name: 'inlineEquation', level: 'inline', start: s => s.match(/\$/)?.index,
      tokenizer(s) {
        const m = /^\$\$([\s\S]+?)\$\$/.exec(s) || /^\$(?![\s$])((?:\\[\s\S]|[^$\\])*?(?:\\[\s\S]|[^\s$\\]))\$(?!\d)/.exec(s);
        if (m) return { type: 'inlineEquation', raw: m[0], tex: m[1].trim(), display: s.startsWith('$$') };
      },
      renderer: t => t.display ? `\\[${esc(t.tex)}\\]` : `\\(${esc(t.tex)}\\)` },
    { name: 'box', level: 'block', start: s => s.match(/^:::/m)?.index,
      tokenizer(s) {
        const m = /^::: *\{\.([\w-]+)\}[^\n]*\n([\s\S]*?)\n:::[ \t]*(?:\n+|$)/.exec(s);
        if (!m) return;
        const token = { type: 'box', raw: m[0], kind: m[1], tokens: [] };
        this.lexer.blockTokens(m[2], token.tokens);
        return token;
      },
      renderer(t) {
        const inner = this.parser.parse(t.tokens);
        if (t.kind === 'reveal') return `<details><summary>Show the answer</summary>\n${inner}</details>\n`;
        if (t.kind === 'check') {
          const asked = onlyList(t.tokens), told = t.answers && onlyList(t.answers);
          let body = inner;
          if (told && asked && told.items.length === asked.items.length) {
            body = '<ol>' + asked.items.map((q, i) => `<li>${this.parser.parse(q.tokens)}\n<details><summary>Answer</summary>\n<div>${this.parser.parse(told.items[i].tokens)}</div></details></li>`).join('\n') + '</ol>\n';
          } else if (t.answers) body += `<details><summary>Show the answers</summary>\n${this.parser.parse(t.answers)}</details>\n`;
          return `<h2>Check yourself</h2>\n${body}`;
        }
        if (!LABELS[t.kind]) warn(`unknown block .${t.kind}`);
        return `<section class="note"><p><strong>${LABELS[t.kind] || esc(t.kind)}</strong></p>\n${inner}</section>\n`;
      } },
  ],
});

fs.mkdirSync(to, { recursive: true });
let made = 0, warnings = 0;
for (const name of fs.readdirSync(from).filter(f => f.endsWith('.md')).sort()) {
  file = name.replace(/\.md$/, '');
  warn = text => { warnings++; console.warn(`${name}: ${text}`); };
  const source = fs.readFileSync(path.join(from, name), 'utf8').replace(/\r\n/g, '\n');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(source);
  const meta = Object.fromEntries([...(front?.[1] || '').matchAll(/^(\w+):\s*(.*)$/gm)].map(m => [m[1], m[2].trim()]));
  const tokens = marked.lexer(source.slice(front?.[0].length || 0));
  // The answers follow their questions as a block of their own; each is shown under its question.
  const boxes = tokens.filter(t => t.type === 'box');
  boxes.forEach((t, i) => { if (t.kind === 'answers' && boxes[i - 1]?.kind === 'check') { boxes[i - 1].answers = t.tokens; tokens.splice(tokens.indexOf(t), 1); } });
  const body = marked.parser(tokens);
  const title = meta.title || file;
  const about = [meta.lesson && `Lesson ${meta.lesson}${meta.total ? ` of ${meta.total}` : ''}`, meta.sections && `sections ${meta.sections}`, meta.minutes && `about ${meta.minutes} minutes`].filter(Boolean).join(' · ');
  const inline = s => marked.parseInline(s);
  fs.writeFileSync(path.join(to, `${file}.html`), `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>${esc(meta.lesson ? `${meta.lesson}. ${title}` : title)}</title>
<meta name="author" content="${esc(values.author)}">
</head><body>
<h1>${inline(title)}</h1>
${about ? `<p><em>${esc(about)}</em></p>\n` : ''}${body}${meta.next_title ? `<h2>Next: ${inline(meta.next_title)}</h2>\n<p>${inline(meta.next_teaser || '')}</p>\n` : ''}</body></html>
`);
  made++;
}
console.log(`${made} lessons, ${warnings} warnings`);
