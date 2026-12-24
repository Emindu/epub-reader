import { dayKey } from './journal';
export const ARTICLE_IDLE_MS = 60_000;
// Reuse the original Articles Today records without copying or resetting them.
const STORAGE_KEY = 'read.web.articleActivity';
export type Time = { reading: number; listening: number; idle: number; lastAt: number };
export type Segment = { remote?:boolean; day?:string; id: string; mode: 'reading' | 'listening' | 'idle'; start: number; end: number };
const SEGMENTS = 'read.web.journalSegments';
export type History = Record<string, Record<string, Time>>;
export function createActivityClock(credit: (ms: number, date: string, at: number, listening:boolean) => void) {
  let history: History = {};
  try { history = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {}; } catch {}
  let segments: Segment[] = [];
  try {
    const saved = JSON.parse(localStorage.getItem(SEGMENTS) || '[]');
    if (Array.isArray(saved)) segments = saved.slice(-2000);
  } catch {}
  let previous: Segment | undefined;
  let session: { id: string; lastTick: number; lastInput: number } | undefined;
  let dirty = false;
  let lastWrite = 0;

  function flush(now = Date.now()) {
    if (!dirty) return;
    const days = Object.keys(history).sort();
    for (const day of days.slice(0, -90)) delete history[day];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
      dirty = false;
    } catch { /* Keep the current session available in memory. */ }
    // Keep optional detail separate so storage pressure cannot discard the daily totals.
    try { localStorage.setItem(SEGMENTS, JSON.stringify(segments)); } catch {}
    lastWrite = now;
  }

  function start(id: string, now = Date.now()) {
    previous = undefined;
    session = { id, lastTick: now, lastInput: now };
  }

  function tick(listening: boolean, foreground: boolean, now = Date.now()) {
    if (!session) return;
    // Ignore unobserved time after suspension or a throttled background tab.
    const from = Math.max(session.lastTick, now - 2_000);
    session.lastTick = now;
    if (now <= from || (!foreground && !listening)) return;
    const add = (key: keyof Omit<Time, 'lastAt'>, begin: number, end: number) => {
      if (begin >= end) return;
      const date = new Date(begin);
      date.setHours(24, 0, 0, 0);
      const boundary = Math.min(end, date.getTime());
      const day = (history[dayKey(new Date(begin))] ??= {});
      const time = (day[session!.id] ??= { reading: 0, listening: 0, idle: 0, lastAt: 0 });
      time[key] += boundary - begin;
      if (previous && previous.mode === key && previous.end === begin &&
          dayKey(new Date(previous.start)) === dayKey(new Date(begin))) {
        previous.end = boundary;
      } else {
        previous = { id: session!.id, start: begin, end: boundary, mode: key };
        segments.push(previous);
        if (segments.length > 2000) segments.shift();
      }
      if (key !== 'idle') {
        time.lastAt = boundary;
        credit(boundary - begin, dayKey(new Date(begin)), begin, key === 'listening');
      }
      dirty = true;
      if (boundary < end) add(key, boundary, end);
    };
    if (listening) add('listening', from, now);
    else {
      const cutoff = session.lastInput + ARTICLE_IDLE_MS;
      add('reading', from, Math.min(now, cutoff));
      add('idle', Math.max(from, cutoff), now);
    }
    if (now - lastWrite >= 5000) flush(now);
  }

  return {
    start, tick, flush, history, get segments() { return segments; },
    input(now = Date.now()) { if (session) session.lastInput = now; },
    stop() { session = undefined; flush(); },
  };
}
