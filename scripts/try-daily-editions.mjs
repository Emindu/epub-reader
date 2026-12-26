// Makes today's paper and top threads from the real sites and saves them as EPUB files.
//   node scripts/try-daily-editions.mjs <folder>
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dailyEdition, fetchText } from '../sync-server/daily.mjs';
import { DEFAULT_FEEDS } from '../sync-server/news-feeds.mjs';
import { MemoryFiles } from '../sync-server/files.mjs';
import { MemoryStore } from '../sync-server/store.mjs';

const folder = process.argv[2];
if (!folder) { console.error('Give a folder to save the editions in.'); process.exit(1); }
await mkdir(folder, { recursive: true });
const day = new Date().toLocaleDateString('en-CA');
const store = new MemoryStore(), files = new MemoryFiles();
for (const edition of ['paper', 'threads']) {
  const failed = [], started = Date.now();
  const get = async (url, limits) => { const got = await fetchText(url, limits); if (!got) failed.push(url); return got; };
  const made = await dailyEdition(store, files, 'try', { edition, day }, { get });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const feeds = failed.filter(u => DEFAULT_FEEDS.some(f => f.url === u));
  console.log(`${edition}: ${made.status} ${made.error || `${made.body.length} bytes`} in ${seconds} s, memory ${Math.round(process.memoryUsage().rss / 1e6)} MB`);
  console.log(`  sources without an answer: ${feeds.join(', ') || 'none'}`);
  console.log(`  other pages without an answer: ${failed.filter(u => !feeds.includes(u)).join(', ') || 'none'}`);
  if (made.body) await writeFile(join(folder, `${edition}-${day}.epub`), made.body);
}
