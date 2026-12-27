// Makes today's papers, top threads and tech paper from the real sites and saves them as EPUB files.
//   node scripts/try-daily-editions.mjs <folder> [paper|threads|tech]
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dailyEdition, techForWeb, fetchText } from '../sync-server/daily.mjs';
import { DEFAULT_FEEDS, parseFeed } from '../sync-server/news-feeds.mjs';
import { TECH_FEEDS } from '../sync-server/tech-feeds.mjs';
import { MemoryFiles } from '../sync-server/files.mjs';
import { MemoryStore } from '../sync-server/store.mjs';

const [, , folder, only] = process.argv;
if (!folder) { console.error('Give a folder to save the editions in.'); process.exit(1); }
await mkdir(folder, { recursive: true });
const day = new Date().toLocaleDateString('en-CA');
function describe(url, got) {
  const feed = TECH_FEEDS.find(f => f.url === url);
  if (!feed) return;
  try {
    const items = parseFeed(got.text.replace(/^\uFEFF/, '').trimStart(), feed), [newest] = items;
    const age = newest.published ? `${Math.round((Date.now() - newest.published) / 86400_000)} days old` : 'no date';
    console.log(`  ${feed.name}: ${items.length} items, newest ${age}, ${newest.html ? 'text in feed' : 'summary only'}: ${newest.title}`);
  } catch (err) { console.log(`  ${feed.name}: ${err.message}`); }
}
const store = new MemoryStore(), files = new MemoryFiles();
for (const [edition, part] of [['paper', 'morning'], ['paper', 'afternoon'], ['paper', 'evening'], ['threads'], ['tech']]) {
  if (only && only !== edition) continue;
  const failed = [], started = Date.now();
  const get = async (url, limits) => { const got = await fetchText(url, limits); if (!got) failed.push(url); else if (edition === 'tech') describe(url, got); return got; };
  const made = await dailyEdition(store, files, 'try', { edition, day, part }, { get });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const feeds = failed.filter(u => [...DEFAULT_FEEDS, ...TECH_FEEDS].some(f => f.url === u));
  console.log(`${edition}${part ? ` ${part}` : ''}: ${made.status} ${made.error || `${made.body.length} bytes`} in ${seconds} s, memory ${Math.round(process.memoryUsage().rss / 1e6)} MB`);
  console.log(`  sources without an answer: ${feeds.join(', ') || 'none'}`);
  console.log(`  other pages without an answer: ${failed.filter(u => !feeds.includes(u)).join(', ') || 'none'}`);
  if (made.body && edition === 'tech') await writeFile(join(folder, `tech-${day}.json`), JSON.stringify(await techForWeb(store, files, 'try', { day })));
  if (made.body) await writeFile(join(folder, `${[edition, day, part].filter(Boolean).join('-')}.epub`), made.body);
}
