/* The back page of the paper: a line worth reading twice and a small puzzle. */
import { SIZE, box, clashes, makePuzzle } from './puzzle';
import { QUOTES } from './quotes';
import type { Paper, Quote } from './paper';

const PLAY_KEY = 'read.news.puzzle';
const DAY = 86400_000;

/** A highlight of the reader's own on every other day when there is one that fits, else a line from an old book. */
export function pickQuote(day: string, own: Quote[], used: Set<string>): Quote {
  const n = Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY);
  const mine = own.map(q => ({ ...q, text: q.text.replace(/\s+/g, ' ').trim() }))
    .filter(q => q.text.length >= 40 && q.text.length <= 260 && /\s/.test(q.text) && !used.has(q.text));
  if (n % 2 === 0 && mine.length) return { ...mine[Math.floor(n / 2) % mine.length], own: true };
  const [text, by] = QUOTES[n % QUOTES.length];
  return { text, by };
}

function plays(): Record<string, number[]> {
  try { return JSON.parse(localStorage.getItem(PLAY_KEY) || '{}'); } catch { return {}; }
}
/** Keep what was filled in for the papers that are still here. */
function savePlay(day: string, cells: number[], days: string[]): void {
  const kept = Object.fromEntries(Object.entries(plays()).filter(([d]) => days.includes(d)));
  try { localStorage.setItem(PLAY_KEY, JSON.stringify({ ...kept, [day]: cells })); }
  catch (error) { console.warn('The puzzle could not be saved', error); }
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

export function quoteNode(quote: Quote): HTMLElement {
  const node = make('figure', 'back-quote');
  node.append(make('p', 'paper-section', quote.own ? 'A line you highlighted' : 'A line to keep'),
    make('blockquote', '', quote.text), make('figcaption', 'paper-meta', quote.by));
  return node;
}

export function puzzleNode(paper: Paper, days: () => string[]): HTMLElement {
  const { clues, answer } = makePuzzle(paper.day);
  const saved = plays()[paper.day];
  const cells = clues.map((n, i) => n || Number(saved?.[i]) || 0);
  let at = clues.indexOf(0);
  const node = make('section', 'back-puzzle');
  node.setAttribute('aria-label', 'Number puzzle');
  const grid = make('div', 'puzzle-grid');
  grid.setAttribute('role', 'group'); grid.setAttribute('aria-label', 'Puzzle squares');
  const says = make('p', 'paper-meta'); says.setAttribute('role', 'status');
  const squares = clues.map((clue, i) => {
    const b = make('button', `puzzle-square${clue ? ' is-clue' : ''}`);
    b.type = 'button';
    if (i % SIZE === 2) b.classList.add('ends-box');
    if (i < SIZE * (SIZE - 1) && box(i) !== box(i + SIZE)) b.classList.add('ends-band');
    b.addEventListener('click', () => { at = i; draw(); });
    grid.append(b);
    return b;
  });
  const draw = () => {
    const wrong = clashes(cells), solved = !wrong.size && !cells.includes(0);
    squares.forEach((b, i) => {
      b.textContent = cells[i] ? String(cells[i]) : '';
      b.tabIndex = i === at ? 0 : -1;
      b.classList.toggle('is-at', i === at && !solved);
      b.classList.toggle('is-wrong', wrong.has(i));
      b.setAttribute('aria-label', `Row ${Math.floor(i / SIZE) + 1}, column ${i % SIZE + 1}: ${cells[i] || 'empty'}${clues[i] ? ', given' : ''}${wrong.has(i) ? ', repeated' : ''}`);
    });
    says.textContent = solved ? 'Solved. Well done.' : wrong.size ? 'A number is there twice.' : 'Each row, column and box holds 1 to 6.';
    pad.hidden = solved; reveal.hidden = solved;
    if (solved) key.hidden = true;
  };
  const put = (n: number) => {
    if (clues[at]) return;
    cells[at] = n;
    savePlay(paper.day, cells, days());
    draw();
  };
  grid.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const r = Math.floor(at / SIZE), c = at % SIZE;
    const move: Record<string, [number, number]> = { ArrowUp: [r - 1, c], ArrowDown: [r + 1, c], ArrowLeft: [r, c - 1], ArrowRight: [r, c + 1] };
    if (move[event.key]) {
      const [y, x] = move[event.key];
      if (y >= 0 && y < SIZE && x >= 0 && x < SIZE) { at = y * SIZE + x; draw(); squares[at].focus(); }
    } else if (/^[1-6]$/.test(event.key)) put(Number(event.key));
    else if (['Backspace', 'Delete', '0'].includes(event.key)) put(0);
    else return;
    event.preventDefault(); event.stopPropagation();
  });
  const pad = make('div', 'puzzle-pad');
  for (let n = 1; n <= SIZE; n++) {
    const b = make('button', '', String(n)); b.type = 'button';
    b.setAttribute('aria-label', `Write ${n}`);
    b.addEventListener('click', () => put(n)); pad.append(b);
  }
  const clear = make('button', 'is-clear', 'Clear'); clear.type = 'button';
  clear.addEventListener('click', () => put(0)); pad.append(clear);
  // As in a printed paper: the answer is there, upside down.
  const key = make('p', 'puzzle-key'); key.id = 'news-puzzle-answer'; key.hidden = true;
  for (let r = 0; r < SIZE; r++) key.append(make('span', '', answer.slice(r * SIZE, (r + 1) * SIZE).join(' ')));
  const reveal = make('button', 'paper-link'); reveal.type = 'button';
  reveal.setAttribute('aria-controls', key.id);
  const label = () => { reveal.textContent = key.hidden ? 'Show the answer' : 'Hide the answer'; reveal.setAttribute('aria-expanded', String(!key.hidden)); };
  reveal.addEventListener('click', () => { key.hidden = !key.hidden; label(); });
  label();
  node.append(make('p', 'paper-section', 'A small puzzle'), grid, pad, says, reveal, key);
  draw();
  return node;
}
