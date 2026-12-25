/* The small number puzzle on the back page: a 6 by 6 grid whose rows, columns and
   2 by 3 boxes each hold 1 to 6. It is made from the paper's date, so every device
   gets the same one and nothing is fetched. */
export const SIZE = 6;
const CELLS = SIZE * SIZE;
const CLUES = 15;
const row = (i: number) => Math.floor(i / SIZE);
const col = (i: number) => i % SIZE;
export const box = (i: number) => Math.floor(row(i) / 2) * 2 + Math.floor(col(i) / 3);

/** For each square, the squares that may not hold the same number. */
const PEERS = Array.from({ length: CELLS }, (_, i) =>
  Array.from({ length: CELLS }, (_, j) => j).filter(j => j !== i && (row(i) === row(j) || col(i) === col(j) || box(i) === box(j))));

export interface Puzzle { clues: number[]; answer: number[] }   // 0 is an empty square

function randomFrom(seed: string): () => number {
  let state = 2166136261;
  for (const c of seed) state = Math.imul(state ^ c.charCodeAt(0), 16777619);
  return () => {   // mulberry32
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every way to finish the grid, stopping at `limit`. */
export function solve(cells: number[], limit = 2, order = [1, 2, 3, 4, 5, 6]): number[][] {
  const grid = [...cells], found: number[][] = [];
  const step = () => {
    let best = -1, options: number[] = [];
    for (let i = 0; i < CELLS; i++) {
      if (grid[i]) continue;
      const fits = order.filter(n => !PEERS[i].some(j => grid[j] === n));
      if (best < 0 || fits.length < options.length) { best = i; options = fits; }
    }
    if (best < 0) { found.push([...grid]); return; }
    for (const n of options) {
      grid[best] = n; step(); grid[best] = 0;
      if (found.length >= limit) return;
    }
  };
  step();
  return found;
}

export function makePuzzle(day: string): Puzzle {
  const random = randomFrom(day);
  const shuffle = <T>(list: T[]) => {
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
    return list;
  };
  const start = new Array<number>(CELLS).fill(0);
  shuffle([1, 2, 3, 4, 5, 6]).forEach((n, i) => { start[i] = n; });
  const answer = solve(start, 1, shuffle([1, 2, 3, 4, 5, 6]))[0];
  const clues = [...answer];
  let left = CELLS;
  for (const i of shuffle(Array.from({ length: CELLS }, (_, n) => n))) {
    if (left === CLUES) break;
    const n = clues[i];
    clues[i] = 0;
    if (solve(clues).length === 1) left--; else clues[i] = n;
  }
  return { clues, answer };
}

/** Squares that break the rule right now. */
export const clashes = (cells: number[]) =>
  new Set(cells.flatMap((n, i) => n && PEERS[i].some(j => cells[j] === n) ? [i] : []));
