/* Paste an article: turns what is on the clipboard into a saved article.
   Copied web pages, Google Docs and Word bring HTML; everything else brings
   plain text, whose headings, lists and tables are worked out from its shape.
   The result is Markdown, the same as an article saved from a link. */
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import TurndownService from 'turndown';
import { addCodeFenceRule } from './codeblocks';

/** Marks a pasted article where a saved one has its web address. */
const PASTED = 'pasted:';
export const pastedUrl = (id: string) => PASTED + id;
export const isPasted = (url?: string) => !!url?.startsWith(PASTED);

const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,ul,ol,table,blockquote,pre,hr,figure,div,section,article';
const HEADINGS = 'h1,h2,h3,h4,h5,h6';
const oneLine = (text: string | null) => (text || '').replace(/\s+/g, ' ').trim();
const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* ---- plain text */

const BULLET = /^(\s*)[*•◦▪‣·–-]\s+(\S.*)$/;
const NUMBER = /^(\s*)(\d{1,3})[.)]\s+(\S.*)$/;
const isItem = (line: string) => BULLET.test(line) || NUMBER.test(line);
const looksLikeMarkdown = (text: string) =>
  /^#{1,6} \S/m.test(text) || /^```/m.test(text) || /\*\*\S[^*\n]*\*\*/.test(text)
  || /\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/.test(text) || /^\|?\s*:?-{3,}:?\s*\|/m.test(text);
/** A short line on its own that does not end like a sentence. */
const looksLikeHeading = (line: string) => line.length <= 110 && /[\p{L}\p{N}]/u.test(line)
  && !/[.,;:!…။।]["'”’)\]]*$/u.test(line) && !/^https?:\/\/\S+$/.test(line);

function listHtml(lines: string[]): string {
  const items: { indent: number; ordered: boolean; start: number; text: string }[] = [];
  for (const line of lines) {
    const number = NUMBER.exec(line), bullet = number ? null : BULLET.exec(line);
    if (number) items.push({ indent: number[1].replace(/\t/g, '    ').length, ordered: true, start: Number(number[2]), text: number[3] });
    else if (bullet) items.push({ indent: bullet[1].replace(/\t/g, '    ').length, ordered: false, start: 1, text: bullet[2] });
    else items[items.length - 1].text += ' ' + line.trim();
  }
  let at = 0;
  const level = (indent: number): string => {
    let html = '';
    while (at < items.length && items[at].indent >= indent) {
      const { ordered, start } = items[at], tag = ordered ? 'ol' : 'ul';
      html += ordered && start !== 1 ? `<ol start="${start}">` : `<${tag}>`;
      while (at < items.length && items[at].indent >= indent && items[at].ordered === ordered) {
        const item = items[at++];
        html += `<li>${escapeHtml(item.text)}`;
        if (at < items.length && items[at].indent > item.indent) html += level(items[at].indent);
        html += '</li>';
      }
      html += `</${tag}>`;
    }
    return html;
  };
  return level(Math.min(...items.map(i => i.indent)));
}

function tableHtml(lines: string[]): string {
  const row = (line: string, tag: string) => `<tr>${line.split('\t').map(cell => `<${tag}>${escapeHtml(cell.trim())}</${tag}>`).join('')}</tr>`;
  return `<table><thead>${row(lines[0], 'th')}</thead><tbody>${lines.slice(1).map(line => row(line, 'td')).join('')}</tbody></table>`;
}

export function textToHtml(raw: string): string {
  const text = raw.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim();
  if (!text) return '';
  if (looksLikeMarkdown(text)) return marked.parse(text, { async: false }) as string;

  const blocks: { kind: 'text' | 'list' | 'table'; lines: string[] }[] = [];
  let open = false;
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (!line.trim()) {
      // A blank line between two items of a kind does not end the list.
      const next = lines.slice(i + 1).find(l => l.trim()) || '', last = blocks[blocks.length - 1];
      const goesOn = last?.kind === 'list' && isItem(next)
        && (/^\s/.test(next) || NUMBER.test(next) === NUMBER.test(last.lines.filter(l => /^\S/.test(l)).pop() || next));
      if (!goesOn) open = false;
      return;
    }
    const last = open ? blocks[blocks.length - 1] : undefined;
    const tabs = line.trim().split('\t').length;
    if (last?.kind === 'table' && line.includes('\t')) last.lines.push(line);
    else if (tabs > 1 && !isItem(line) && lines[i + 1]?.includes('\t')) blocks.push({ kind: 'table', lines: [line] });
    else if (isItem(line)) {
      if (last?.kind === 'list') last.lines.push(line); else blocks.push({ kind: 'list', lines: [line] });
    } else if (last?.kind === 'list' && /^\s/.test(line)) last.lines.push(line);
    else if (last?.kind === 'text') last.lines.push(line);
    else blocks.push({ kind: 'text', lines: [line] });
    open = true;
  });

  const alone = (b: { kind: string; lines: string[] }) => b.lines.length === 1
    && (b.kind === 'text' ? looksLikeHeading(b.lines[0].trim())
      : b.kind === 'list' && !/^\s/.test(b.lines[0]) && NUMBER.test(b.lines[0]) && looksLikeHeading(b.lines[0].trim()));
  // "1. Finding a fit" above a paragraph is a section; the unnumbered headings are then its subsections.
  const isSection = (i: number) => blocks[i].kind === 'list' && alone(blocks[i]) && i + 1 < blocks.length;
  const sections = blocks.some((_, i) => isSection(i));
  let html = '';
  blocks.forEach((block, i) => {
    if (block.kind === 'table') { html += tableHtml(block.lines); return; }
    if (isSection(i)) { html += `<h2>${escapeHtml(block.lines[0].trim())}</h2>`; return; }
    if (block.kind === 'list') { html += listHtml(block.lines); return; }
    if (alone(block) && i + 1 < blocks.length) {
      const level = i === 0 ? 1 : sections ? 3 : 2;
      html += `<h${level}>${escapeHtml(block.lines[0].trim())}</h${level}>`;
      return;
    }
    const rows = block.lines.map(line => escapeHtml(line.trim()));
    const longest = Math.max(...rows.map(r => r.length)), average = rows.reduce((n, r) => n + r.length, 0) / rows.length;
    if (longest > 120) html += rows.map(r => `<p>${r}</p>`).join('');     // one paragraph on each line
    else html += `<p>${rows.join(average >= 45 ? ' ' : '<br>')}</p>`;     // wrapped lines, or short lines such as an address
  });
  return html;
}

/* ---- HTML */

const rename = (node: Element, tag: string) => {
  const next = document.createElement(tag);
  next.append(...node.childNodes);
  node.replaceWith(next);
  return next;
};
const unwrap = (node: Element) => node.replaceWith(...node.childNodes);

/** Word writes list items as paragraphs that carry their marker as text. */
function wordLists(body: HTMLElement): void {
  let lists: HTMLElement[] = [], previous: Element | null = null;
  for (const p of [...body.querySelectorAll<HTMLElement>('p[style*="mso-list"]')]) {
    const level = Number(/mso-list:[^;"]*level(\d)/.exec(p.getAttribute('style') || '')?.[1]);
    if (!level) continue;
    const marker = p.querySelector('[style*="mso-list:Ignore"], [style*="mso-list: Ignore"]');
    const ordered = /^[\s(]*[\da-z]{1,4}[.)]/i.test(marker?.textContent || '');
    marker?.remove();
    if (previous !== p.previousElementSibling || !lists.length) lists = [];
    lists.length = Math.min(lists.length, level);
    while (lists.length < level) {
      const list = document.createElement(ordered ? 'ol' : 'ul'), parent = lists[lists.length - 1];
      if (parent) (parent.lastElementChild || parent.appendChild(document.createElement('li'))).append(list);
      else p.before(list);
      lists.push(list);
    }
    const item = document.createElement('li');
    item.append(...p.childNodes);
    lists[level - 1].append(item);
    p.remove();
    previous = lists[0];
  }
}

/** Google Docs, Word and some pages say bold and italic only in styles. */
function stylesToTags(body: HTMLElement): void {
  for (const node of [...body.querySelectorAll<HTMLElement>('b[style], strong[style], span[style], font[style]')]) {
    const { fontWeight, fontStyle, textDecorationLine } = node.style;
    const bold = fontWeight === 'bold' || Number(fontWeight) >= 600;
    // Google Docs wraps the whole copy in <b style="font-weight:normal">.
    if (/^(B|STRONG)$/.test(node.nodeName)) { if (fontWeight && !bold) unwrap(node); continue; }
    if (node.closest(`${HEADINGS},pre,code`)) continue;
    let inner: Element = node;
    const wrap = (tag: string) => {
      const next = document.createElement(tag);
      next.append(...inner.childNodes);
      inner.append(next);
      inner = next;
    };
    if (bold && !node.closest('strong,b,th')) wrap('strong');
    if (/italic|oblique/.test(fontStyle) && !node.closest('em,i')) wrap('em');
    if (textDecorationLine === 'line-through') wrap('del');
  }
}

function tidy(body: HTMLElement): void {
  wordLists(body);
  body.querySelectorAll('style,script,noscript,template,svg,iframe,video,audio,canvas,select,textarea,input').forEach(n => n.remove());
  body.querySelectorAll('button,[role="button"]').forEach(n => { if (!n.closest(HEADINGS)) n.remove(); });
  body.querySelectorAll<HTMLElement>('[style]').forEach(n => { if (n.style.display === 'none') n.remove(); });
  stylesToTags(body);
  body.querySelectorAll('span,font').forEach(unwrap);
  body.querySelectorAll('b').forEach(n => rename(n, 'strong'));
  body.querySelectorAll('i').forEach(n => rename(n, 'em'));
  body.querySelectorAll('s,strike').forEach(n => rename(n, 'del'));
  body.querySelectorAll(HEADINGS).forEach(h => {
    h.querySelectorAll('strong').forEach(unwrap);
    if (!oneLine(h.textContent) && !h.querySelector('img')) h.remove();
  });
  body.querySelectorAll('a').forEach(a => {
    if (!/^(https?:|mailto:)/i.test(a.getAttribute('href') || '') || !oneLine(a.textContent) && !a.querySelector('img')) unwrap(a);
  });
  // Pictures from the person's own disk, or from a mail, cannot be opened later.
  body.querySelectorAll('img').forEach(img => {
    if (!/^(https?:|data:image\/)/i.test(img.getAttribute('src') || '') || img.getAttribute('width') === '1') img.remove();
  });
  // A table with one column is only there for the page's layout.
  for (const table of [...body.querySelectorAll('table')].reverse()) {
    if (table.querySelector('table') || [...table.rows].every(row => row.cells.length < 2)) {
      const box = document.createElement('div');
      for (const row of table.rows) for (const cell of row.cells) {
        const part = document.createElement('div');
        part.append(...cell.childNodes);
        box.append(part);
      }
      table.replaceWith(box);
    }
  }
  // Bold that a document split in pieces.
  body.normalize();
  body.querySelectorAll('strong,em,del').forEach(node => {
    while (node.nextSibling?.nodeName === node.nodeName) {
      node.append(...node.nextSibling.childNodes);
      node.nextSibling.remove();
    }
  });
}

/** What was copied, as clean HTML. */
export function clipboardHtml(html: string, text: string): string {
  if (html.trim()) {
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    tidy(body);
    // An editor such as VS Code copies coloured lines without any structure: its plain text says more.
    if (!text.trim() || body.querySelector('h1,h2,h3,h4,h5,h6,p,li,table,blockquote,pre,strong,em,a,img')) {
      return DOMPurify.sanitize(body.innerHTML, {
        FORBID_TAGS: ['style', 'iframe', 'object', 'embed', 'form', 'input', 'button'],
        FORBID_ATTR: ['style', 'class', 'id'],
        ALLOW_DATA_ATTR: false,
      }).trim();
    }
  }
  return DOMPurify.sanitize(textToHtml(text), { FORBID_ATTR: ['style'] });
}

/* ---- Markdown */

function converter(): TurndownService {
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
  addCodeFenceRule(td);
  // "<b>" written as text must not come back as a tag.
  const escape = td.escape.bind(td);
  td.escape = text => escape(text).replace(/<(?=[a-z/!?])/gi, '&lt;');
  td.keep(['sup', 'sub']);
  td.addRule('del', { filter: 'del', replacement: content => content.trim() ? `~~${content}~~` : content });
  td.addRule('table', {
    filter: 'table',
    replacement: (_content, node) => {
      const table = node as HTMLTableElement;
      const rows = [...table.rows].map(row => [...row.cells].flatMap(cell => {
        const inner = cell.cloneNode(true) as HTMLElement;
        inner.querySelectorAll('img').forEach(img => img.replaceWith(img.alt));
        const value = td.turndown(inner.innerHTML).trim().replace(/\s*\n\s*/g, '<br>').replace(/\|/g, '\\|');
        return [value, ...Array<string>(Math.min(cell.colSpan, 20) - 1).fill('')];
      })).filter(row => row.some(Boolean));
      if (!rows.length) return '';
      const width = Math.max(...rows.map(row => row.length));
      const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] || ' ').join(' | ')} |`;
      const caption = oneLine(table.caption?.textContent || '');
      return `\n\n${caption ? `${td.escape(caption)}\n\n` : ''}${[line(rows[0]), line(Array<string>(width).fill('---')), ...rows.slice(1).map(line)].join('\n')}\n\n`;
    },
  });
  return td;
}

/** The main heading, or else the first line, when it is short enough for a title. */
function titleBlock(root: HTMLElement): HTMLElement | null {
  const heading = root.querySelector<HTMLElement>('h1');
  if (heading) return heading;
  return [...root.querySelectorAll<HTMLElement>(BLOCKS)].find(node => !node.querySelector(BLOCKS) && oneLine(node.textContent)) || null;
}
export function guessTitle(root: HTMLElement): string {
  const text = oneLine(titleBlock(root)?.textContent || root.textContent);
  return text.length <= 160 ? text : text.slice(0, 80).replace(/\s+\S*$/, '') + '…';
}

export function articleMarkdown(root: HTMLElement, typedTitle: string): { title: string; markdown: string } {
  const body = root.cloneNode(true) as HTMLElement;
  tidy(body);
  const title = oneLine(typedTitle) || guessTitle(body) || 'Pasted article';
  // The title is written once, at the top.
  const first = titleBlock(body);
  if (first && (oneLine(first.textContent) === title || first.nodeName === 'H1' && oneLine(first.textContent) === guessTitle(root))) first.remove();
  if (body.querySelector('h1')) {
    for (let level = 5; level; level--) body.querySelectorAll(`h${level}`).forEach(h => rename(h, `h${level + 1}`));
  }
  const td = converter();
  return { title, markdown: `# ${td.escape(title)}\n\n${td.turndown(body.innerHTML).trim()}\n` };
}

/* ---- the dialog */

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function initPasteArticle(save: (title: string, markdown: string) => Promise<void>): { open: () => void } {
  const dialog = el<HTMLDialogElement>('paste-dialog'), text = el('paste-text'), title = el<HTMLInputElement>('paste-title');
  const submit = el<HTMLButtonElement>('paste-save'), status = el('paste-status');
  let typed = false, busy = false;

  const hasContent = () => !!oneLine(text.textContent) || !!text.querySelector('img');
  const refresh = () => {
    const words = (text.innerText.match(/\S+/gu) || []).length;
    text.classList.toggle('is-empty', !hasContent());
    submit.disabled = busy || !oneLine(text.textContent);
    if (!typed) title.value = hasContent() ? guessTitle(text) : '';
    status.textContent = words ? `${words.toLocaleString()} ${words === 1 ? 'word' : 'words'}` : '';
  };
  const insert = (html: string) => {
    if (!html) { status.textContent = 'There is no text on the clipboard. Copy the article first.'; return; }
    if (hasContent()) { text.focus(); document.execCommand('insertHTML', false, html); }
    else text.innerHTML = html;      // cleaned by clipboardHtml
    refresh();
  };
  const open = () => {
    if (busy) return;
    typed = false;
    text.replaceChildren();
    refresh();
    if (!dialog.open) dialog.showModal();
    text.focus();
  };

  text.addEventListener('paste', event => {
    event.preventDefault();
    const data = event.clipboardData;
    insert(clipboardHtml(data?.getData('text/html') || '', data?.getData('text/plain') || ''));
  });
  text.addEventListener('drop', event => event.preventDefault());
  text.addEventListener('input', refresh);
  title.addEventListener('input', () => { typed = !!title.value.trim(); });
  title.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); submit.click(); } });
  // The page has its own keys and link handling behind the dialog.
  dialog.addEventListener('keydown', event => event.stopPropagation());
  dialog.addEventListener('keyup', event => event.stopPropagation());
  text.addEventListener('click', event => { if ((event.target as Element).closest('a')) event.preventDefault(); });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  el('paste-cancel').addEventListener('click', () => { if (!busy) dialog.close(); });

  el('paste-read').addEventListener('click', async () => {
    try {
      let html = '', plain = '';
      if (navigator.clipboard.read) {
        for (const item of await navigator.clipboard.read()) {
          if (item.types.includes('text/html')) html ||= await (await item.getType('text/html')).text();
          if (item.types.includes('text/plain')) plain ||= await (await item.getType('text/plain')).text();
        }
      } else plain = await navigator.clipboard.readText();
      insert(clipboardHtml(html, plain));
    } catch {
      status.textContent = 'The browser did not allow this. Click in the box and press Ctrl+V, or hold and choose Paste.';
      text.focus();
    }
  });
  submit.addEventListener('click', async () => {
    if (busy || !oneLine(text.textContent)) return;
    busy = submit.disabled = true;
    try {
      const article = articleMarkdown(text, title.value);
      await save(article.title, article.markdown);
      dialog.close();
      text.replaceChildren();
    } catch (error) {
      console.error('Pasted article could not be saved', error);
      status.textContent = `Couldn't save it: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      busy = false;
      submit.disabled = !oneLine(text.textContent);
    }
  });

  // Ctrl+V on the Library or Articles page starts one with what was copied.
  document.addEventListener('paste', event => {
    const target = event.target as Element | null, view = document.querySelector<HTMLElement>('.library-main')?.dataset.view;
    if (document.documentElement.dataset.screen !== 'library' || view === 'news' || view === 'kindle') return;
    if (target?.closest?.('input,textarea,[contenteditable]') || document.querySelector('dialog[open],.modal-backdrop:not([hidden])')) return;
    const plain = event.clipboardData?.getData('text/plain') || '';
    if (plain.trim().length < 200) return;      // a word or a link, not an article
    event.preventDefault();
    const html = clipboardHtml(event.clipboardData?.getData('text/html') || '', plain);
    open();
    insert(html);
  });
  return { open };
}
