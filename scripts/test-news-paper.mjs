// The daily paper and the Articles page: picking rules, then both pages in a browser.
//   node scripts/test-news-paper.mjs            (after npm run build in web/)
// READ_BROWSER picks the browser channel (msedge by default); NEWS_SCREEN=<prefix> saves screenshots.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { clashes, makePuzzle, solve } from '../web/src/puzzle.ts';
import { QUOTES } from '../web/src/quotes.ts';
import { headlineWords, makePaper, paperDay, paperStories, sameEvent } from '../web/src/paper.ts';

const NOW = new Date(2026, 11, 25, 18).getTime(), HOUR = 3600_000;
const feeds = [
  ['lnw', 'Sri Lanka News'], ['onlanka', 'Sri Lanka News'], ['economynext', 'Economy & Finance'], ['latentspace', 'Tech & AI'],
  ['prageng', 'Tech & AI'], ['gtrendslk', 'Trending'], ['myreading', 'My Reading'],
].map(([id, category]) => ({ id, name: id, url: `https://${id}.example/feed`, category, lang: 'en', topic: '' }));
const headlines = {
  lnw: ['Sri Lanka–Nepal Trade Pact Opens Doors beyond Traditional Markets', 'Dollar Borrowing Could Reopen Sri Lanka’s Debt Trap',
    'India’s Fading FTA Interest Exposes Sri Lanka’s Trade Imbalance', 'Rising Prices Turn Christmas into another Household Financial Burden',
    'Sri Lanka’s 2026 Tourist Arrivals Pass 2.3 Million', 'President and Prime Minister Issue Christmas Messages Calling for Peace, Unity and Compassion'],
  onlanka: ['Sri Lanka and Rwanda strengthen ties with visa and tourism agreements', 'Police remove disputed fence in Arisimalai following court order',
    'Sri Lanka PM calls for global peace and stronger national unity in Christmas message', 'Sri Lanka President urges unity to revive economy and rebuild lives in Christmas message'],
  economynext: ['Sri Lanka rupee weaker at 335.60/90 to US dollar spot, bond yields steady', 'Sri Lanka stocks close down, turnover at Rs1.33bn',
    'Sri Lanka services growth slows in November, financial services support activity', 'Sri Lanka manufacturing growth slows in November amid apparel contraction',
    'Sri Lanka rupee at 335.45/55 to US dollar spot, bond yields steady'],
  latentspace: ['[AINews] Agent Oversight at OpenAI (EIM-1), Anthropic and Thinking Machines'],
  prageng: ['The Pragmatic Engineer in 2026'],
  gtrendslk: ['cricket score'],
  myreading: ['Cognitive Mercantilism'],
};
const words = 'Birds return to the garden every spring. They build nests in the trees and search for food among the flowers. ';
const items = Object.entries(headlines).flatMap(([feedId, titles]) => titles.map((title, i) => ({
  id: `https://${feedId}.example/${i}`, link: `https://${feedId}.example/${i}`, feedId, title, summary: words.trim(),
  published: NOW - (i + 1) * HOUR, fetchedAt: NOW,
  html: feedId === 'myreading' ? `<p>${words.repeat(60)}</p>` : undefined,
})));

/* ---- rules */
const same = (a, b) => sameEvent(headlineWords(a), headlineWords(b));
assert.ok(same(headlines.lnw[5], headlines.onlanka[2]), 'one event in two sources');
assert.ok(!same(headlines.economynext[2], headlines.economynext[3]), 'two events that share words');
assert.ok(!same('ශ්‍රී ලංකා ජනාධිපති පණිවිඩය', 'කොළඹ මාර්ග වසා තබයි'), 'Sinhala words stay whole');
const paper = makePaper({ items, feeds, now: NOW });
const all = paperStories(paper);
assert.equal(all.length, 8);
assert.equal(paper.day, '2026-12-25');
const by = key => Object.values(Object.groupBy(all, s => s[key])).map(g => g.length);
assert.ok(Math.max(...by('feedId')) <= 3 && Math.max(...by('section')) <= 3);
assert.match(paper.lead.title, /Christmas message/i);
assert.equal(paper.lead.also.length, 1);
assert.equal(all.filter(s => /Christmas message/i.test(s.title)).length, 1);
assert.ok(!all.some(s => ['gtrendslk', 'myreading'].includes(s.feedId)));
assert.equal(paper.long.title, 'Cognitive Mercantilism');
assert.equal(paper.long.minutes, 6);
const next = makePaper({ items, feeds, now: NOW, used: new Set([...all.map(s => s.id), paper.long.item.id]), saved: { title: 'Saved one', by: 'me', text: '', libraryId: 'x' } });
assert.ok(!paperStories(next).some(s => all.some(o => o.id === s.id)), 'no repeats');
assert.equal(next.long.libraryId, 'x');
// A quiet day in one section reaches back to yesterday before another section takes more than its share.
const quiet = items.map(i => ['economynext', 'latentspace', 'prageng'].includes(i.feedId) ? { ...i, published: i.published - 26 * HOUR } : i);
assert.ok(Math.max(...Object.values(Object.groupBy(paperStories(makePaper({ items: quiet, feeds, now: NOW })), s => s.section)).map(g => g.length)) <= 3);
assert.equal(makePaper({ items: [], feeds, now: NOW }), null);
assert.equal(paperDay(new Date(2026, 11, 26, 1).getTime()), '2026-12-25');
assert.equal(paperDay(new Date(2026, 11, 26, 5).getTime()), '2026-12-26');
// A refresh keeps what was read, never grows, and does not bring a read event back from another source.
{
  const later = NOW + 2 * HOUR, news = ['lnw', 'economynext'].map(feedId => ({ id: 'https://new.example/' + feedId, link: 'https://new.example/' + feedId, feedId, title: 'Colombo harbour opens giant western container terminal', summary: words.trim(), published: later - HOUR, fetchedAt: later }));
  const again = keep => makePaper({ items: [...items, ...news], feeds, now: later, keep, keepLead: keep[0]?.id === paper.lead.id });
  const mid = again([all[3], all[5]]);
  assert.equal(paperStories(mid).length, 8);
  assert.equal(mid.lead.title, news[0].title, 'the best new story leads when the old one was not read');
  assert.ok([all[3], all[5]].every(s => mid.stories.includes(s)));
  const top = again([paper.lead]);
  assert.equal(top.lead, paper.lead, 'a read top story stays on top');
  assert.equal(paperStories(top).filter(s => /Christmas message/i.test(s.title)).length, 1);
  assert.ok(top.stories.some(s => s.title === news[0].title));
  assert.deepEqual(paperStories(again(all)), all, 'a paper that was read whole stays');
  assert.ok(Math.max(...Object.values(Object.groupBy(paperStories(mid), s => s.feedId)).map(g => g.length)) <= 3);
}
console.log('Picking rules passed');
for (const s of all) console.log(`  ${s.section}: ${s.title}${s.also.length ? ` (also ${s.also})` : ''}`);

for (let i = 0; i < 400; i++) {
  const day = new Date(Date.UTC(2026, 11, 25 + i)).toISOString().slice(0, 10), { clues, answer } = makePuzzle(day);
  const ways = solve(clues);
  assert.equal(ways.length, 1, 'one answer'); assert.deepEqual(ways[0], answer);
  assert.ok(!answer.includes(0) && !clashes(answer).size && clues.every((n, j) => !n || n === answer[j]));
  assert.ok(clues.filter(Boolean).length <= 17, `${day} has ${clues.filter(Boolean).length} clues`);
}
assert.deepEqual(makePuzzle('2026-12-25'), makePuzzle('2026-12-25'));
assert.equal(new Set(QUOTES.map(q => q[0])).size, QUOTES.length);
console.log('Puzzles for 400 days passed');

/* ---- pages */
const xml = id => `<rss><channel><title>${id}</title>${items.filter(i => i.feedId === id).map(i =>
  `<item><title><![CDATA[${i.title}]]></title><link>${i.link}</link><pubDate>${new Date(i.published).toUTCString()}</pubDate><description><![CDATA[${i.summary}]]></description>${
    i.html ? `<content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[${i.html}]]></content:encoded>` : ''}</item>`).join('')}</channel></rss>`;
const hostOf = { 'lankanewsweb.net': 'lnw', 'www.onlanka.com': 'onlanka', 'economynext.com': 'economynext', 'latent.space': 'latentspace',
  'newsletter.pragmaticengineer.com': 'prageng', 'trends.google.com': 'gtrendslk', 'emindu.github.io': 'myreading' };
const page_ = title => `<html><head><title>${title}</title></head><body><article><h1>${title}</h1>${`<p>${words.repeat(3)}</p>`.repeat(20)}</article></body></html>`;
const server = await preview({ root: 'web', preview: { host: '127.0.0.1', port: 0 } });
const url = 'http://127.0.0.1:' + server.httpServer.address().port;
const browser = await chromium.launch(process.env.READ_BROWSER_PATH ? { executablePath: process.env.READ_BROWSER_PATH } : { channel: process.env.READ_BROWSER || 'msedge' });
const shot = async (page, name) => { if (process.env.NEWS_SCREEN) await page.screenshot({ path: `${process.env.NEWS_SCREEN}${name}.png`, fullPage: false }); };
try {
  for (const mobile of [false, true]) {
    const ctx = await browser.newContext({ isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1200 } });
    ctx.setDefaultTimeout(10_000);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.clock.install({ time: NOW });
    let up = false, feedCalls = 0;
    await ctx.route('**/api/feed?*', r => {
      feedCalls++;
      const id = hostOf[new URL(new URL(r.request().url()).searchParams.get('url')).hostname];
      return !up ? r.fulfill({ status: 502, body: 'The source did not answer.' })
        : r.fulfill({ contentType: 'text/xml', body: id ? xml(id) : '<rss><channel><item><title>Old</title><link>https://old.example/1</link><pubDate>Tue, 01 Sep 2026 00:00:00 GMT</pubDate></item></channel></rss>' });
    });
    await ctx.route('**/api/article?*', r => r.fulfill({ contentType: 'text/html', body: page_('Saved ' + new URL(r.request().url()).searchParams.get('url').split('/').pop()) }));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    if (mobile) {
      const menu = page.locator('.sidebar-nav');
      assert.ok(await menu.evaluate(el => el.scrollWidth > el.clientWidth), 'the section menu can scroll horizontally');
      assert.ok(await menu.locator('.sidebar-nav-item:visible').count() >= 8, 'primary section buttons are available');
      assert.ok(await menu.evaluate(el => {
        const items = [...el.querySelectorAll('.sidebar-nav-item')].filter(item => item.getBoundingClientRect().width > 0);
        return items.length > 1 && items.every(item => Math.abs(item.getBoundingClientRect().top - items[0].getBoundingClientRect().top) < 2);
      }), 'all section buttons remain in one row');
      await menu.evaluate(el => { el.scrollLeft = el.scrollWidth; });
      assert.ok(await menu.locator('.sidebar-nav-item:visible').last().evaluate(item => {
        const r = item.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth;
      }), 'the final section button can be scrolled fully into view');
    }
    const nav = name => page.locator(`[data-library-nav=${name}]`).click();

    // No sources: no paper, a reason and a way on.
    await nav('news');
    await page.getByText('The source did not answer.').waitFor();
    up = true;
    await page.getByRole('button', { name: 'Try again' }).click();
    const title = page.locator('#news-paper .paper-title').first();
    await title.waitFor();
    assert.equal(await page.innerText('#news-title'), 'The Daily Read');
    assert.match(await page.innerText('#news-subtitle'), /Friday, December 25, 2026\s*8 stories and one long read/);
    assert.ok(await page.locator('#news-all').isHidden());
    if (mobile) assert.ok(await page.getByRole('button', { name: 'See what was left out' }).isVisible(), 'the full headlines link is visible from the first phone card');
    await shot(page, mobile ? 'phone-news' : 'news');
    const wide = () => page.evaluate(() => { const m = document.querySelector('.library-main'); return m.scrollWidth - m.clientWidth; });
    assert.ok(await wide() <= 1, 'news fits the width');
    const stored = await page.evaluate(() => localStorage['read.news.papers']);
    assert.ok(!stored.includes('Birds return to the garden every spring. They build nests in the trees and search for food among the flowers. Birds'));

    // Keep a story, open one, come back to the same paper.
    if (mobile) {
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      assert.equal(await page.innerText('.paper-count'), '2 of 9');
      await page.getByRole('button', { name: /^Keep in Articles/ }).click();
      await page.getByRole('button', { name: /^Kept in Articles/ }).waitFor();
      await page.getByRole('button', { name: 'Read in full' }).click();
    } else {
      await page.locator('.is-lead').getByRole('button', { name: /^Keep in Articles/ }).click();
      await page.locator('.is-lead').getByRole('button', { name: /^Kept in Articles/ }).waitFor();
      await page.locator('.is-lead .paper-open').click();
    }
    await page.waitForSelector('#text-container');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage['read.library']).length), 1);
    // Reading to the end marks it as read.
    await page.clock.runFor(25_000);
    await page.evaluate(() => { const c = document.querySelector('#text-container'); c.scrollTop = c.scrollHeight; });
    await page.waitForFunction(() => document.querySelector('#progress-percent, #text-container'));
    await page.waitForTimeout(200);
    await page.clock.runFor(3000);
    assert.ok(await page.evaluate(() => JSON.parse(localStorage['read.library'])[0].finishedAt), 'finished at the end');
    await page.locator('#back-to-library-btn').evaluate(b => b.click());
    assert.match(await page.innerText('#news-subtitle'), /Friday/);

    // The paper stays the same: after a reload, and with no new fetching.
    const calls = feedCalls;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await nav('news');
    await title.waitFor();
    await page.clock.runFor(1000);
    assert.equal(feedCalls, calls);
    assert.equal(await page.evaluate(() => localStorage['read.news.papers']), stored);
    if (mobile) {
      for (let i = 0; i < 8; i++) await page.getByRole('button', { name: 'Next', exact: true }).click();
      await page.getByText('One long read', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Finish' }).click();
      await page.getByText('That is the paper for today').waitFor();
      await shot(page, 'phone-end');
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await page.getByRole('button', { name: 'Read in full' }).click();
    } else await page.locator('.paper-long .paper-open').click();
    // The long read's text came with the feed and is still here after the reload.
    await page.locator('#text-container').getByText('Birds return').first().waitFor();
    assert.equal(await page.locator('#text-container h1').innerText(), 'Cognitive Mercantilism');
    await page.locator('#back-to-library-btn').evaluate(b => b.click());

    // The back page: a line, and a puzzle that is still there after a reload.
    const finish = async () => { if (mobile) await page.getByRole('button', { name: 'Finish' }).click(); };
    await finish();
    assert.equal(await page.locator('.back-quote blockquote').innerText(), QUOTES[Date.UTC(2026, 11, 25) / 86400_000 % QUOTES.length][0]);
    const { clues, answer } = makePuzzle('2026-12-25'), empty = clues.flatMap((n, i) => n ? [] : [i]);
    const square = i => page.locator('.puzzle-square').nth(i);
    const write = async i => { await square(i).click(); await page.getByRole('button', { name: `Write ${answer[i]}` }).click(); };
    const wrong = clues.find((n, i) => n && Math.floor(i / 6) === Math.floor(empty[0] / 6));
    await square(empty[0]).click();
    if (mobile) await page.getByRole('button', { name: `Write ${wrong}` }).click(); else await page.keyboard.press(String(wrong));
    await page.getByText('A number is there twice.').waitFor();
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await write(empty[0]); await write(empty[1]);
    await page.getByRole('button', { name: 'Show the answer' }).click();
    assert.equal((await page.locator('.puzzle-key').innerText()).replace(/\D/g, ''), answer.join(''));
    await page.locator('.back-puzzle').scrollIntoViewIfNeeded();
    await shot(page, mobile ? 'phone-back' : 'back');
    await page.getByRole('button', { name: 'Hide the answer' }).click();
    assert.ok(await wide() <= 1, 'the back page fits the width');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await nav('news');
    if (mobile) { for (let i = 0; i < 8; i++) await page.getByRole('button', { name: 'Next', exact: true }).click(); }
    await finish();
    assert.equal(await square(empty[1]).innerText(), String(answer[empty[1]]));
    for (const i of empty.slice(2)) await write(i);
    await page.getByText('Solved. Well done.').waitFor();

    // Everything else is one click away.
    await page.getByRole('button', { name: 'See what was left out' }).click();
    assert.ok(await page.locator('.news-item').count() >= 18);
    await page.locator('#news-chips').getByText('Trending').click();
    assert.equal(await page.locator('.news-item').count(), 1);

    // The next morning there is a new paper, without yesterday's stories.
    await page.clock.setSystemTime(NOW + 14 * HOUR);
    await nav('library'); await nav('news');
    await page.locator('#news-subtitle').getByText('Saturday').waitFor();
    await page.locator('#news-paper .paper-title').first().waitFor();
    await page.waitForFunction(() => JSON.parse(localStorage['read.news.papers']).length === 2);
    const [sat, fri] = JSON.parse(await page.evaluate(() => localStorage['read.news.papers']));
    assert.ok(![sat.lead, ...sat.stories].some(s => [fri.lead, ...fri.stories].some(o => o.id === s.id)));
    assert.ok(sat.quote.text !== fri.quote.text);
    await page.selectOption('#news-earlier', fri.day);
    await page.locator('#news-subtitle').getByText('Friday').waitFor();

    // A highlight of the reader's own takes its turn, tidied, with the book's name.
    await page.evaluate(() => {
      const [book] = JSON.parse(localStorage['read.library']);
      localStorage['read.marks.' + book.id] = JSON.stringify({ bookmarks: [], highlights: [{ text: 'too short' }, { text: 'They build nests in the trees\n and search for food among the flowers.' }] });
      localStorage['read.news.papers'] = JSON.stringify(JSON.parse(localStorage['read.news.papers']).map(p => ({ ...p, quote: undefined })));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await nav('news');
    const quotes = [];
    for (const day of [sat.day, fri.day]) {
      await page.selectOption('#news-earlier', day);
      if (mobile) { while (await page.getByRole('button', { name: 'Next', exact: true }).count()) await page.getByRole('button', { name: 'Next', exact: true }).click(); await finish(); }
      quotes.push(await page.locator('.back-quote').innerText());
    }
    assert.equal(quotes.filter(q => /A line you highlighted\s+They build nests in the trees and search for food among the flowers\.\s+\S/.test(q)).length, 1, quotes.join('|'));

    // Articles page.
    await page.evaluate(now => {
      const lib = JSON.parse(localStorage['read.library']);
      const add = (id, title, progress, days, words) => {
        lib.push({ ...lib[0], id, title, progress, contentKey: 'url:https://a.example/' + id, sourceUrl: 'https://a.example/' + id, finishedAt: undefined, lastCfi: null,
          addedAt: now - days * 86400_000, lastOpenedAt: undefined, updatedAt: now, cloudOnly: !words || undefined });
        const w = JSON.parse(localStorage['read.articles.words'] || '{}');
        if (words) w['url:https://a.example/' + id] = words;
        localStorage['read.articles.words'] = JSON.stringify(w);
      };
      add('half', 'Half read article', 0.52, 3, 4000); add('nearly', 'Nearly finished article', 0.74, 2, 2000);
      add('short', 'A short one', 0, 1, 900); add('long', 'A long one', 0, 1.5, 6000); add('cloud', 'Not on this device', 0, 4, 0);
      add('old', 'Forgotten since autumn', 0.1, 45, 3000); add('end', 'Read to the end', 1, 5, 1000);
      localStorage['read.library'] = JSON.stringify(lib);
    }, NOW);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await nav('articles');
    assert.deepEqual(await page.locator('.article-card .paper-title').allInnerTexts(), ['Nearly finished article', 'Half read article']);
    const rows = page.locator('.articles-rows .paper-title');
    assert.deepEqual(await rows.allInnerTexts(), ['A short one', 'A long one', 'Not on this device']);
    assert.ok(await wide() <= 1, 'articles fit the width');
    await shot(page, mobile ? 'phone-articles' : 'articles');
    await page.getByRole('button', { name: '5 minutes', exact: true }).click();
    assert.deepEqual(await rows.allInnerTexts(), ['A short one']);
    await page.getByText('1 article is not on this device').waitFor();
    await page.getByRole('button', { name: 'Any time' }).click();
    await page.getByRole('button', { name: 'Drop: A long one' }).click();
    await page.getByRole('button', { name: 'Undo: A long one' }).click();
    await page.getByRole('button', { name: 'Drop: A long one' }).click();
    await nav('library'); await nav('articles');
    assert.deepEqual(await rows.allInnerTexts(), ['A short one', 'Not on this device']);
    await page.getByRole('button', { name: 'Look through them' }).click();
    await page.getByRole('button', { name: 'Bring back: Forgotten since autumn' }).click();
    assert.ok((await page.locator('.article-card .paper-title').allInnerTexts()).includes('Forgotten since autumn'));
    await page.getByText('2 finished articles are in the Library').waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log(mobile ? 'Phone' : 'Desktop', 'news paper and Articles page passed');
  }

  // The Refresh button, on a computer and on a phone.
  await Promise.all([false, true].map(async mobile => {
    const ctx = await browser.newContext({ isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1200 } });
    ctx.setDefaultTimeout(10_000);
    const page = await ctx.newPage(), errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.clock.install({ time: NOW });
    let up = true, extra = '', calls = 0, wait = null;
    await ctx.route('**/api/feed?*', async r => {
      calls++; await wait;
      const id = hostOf[new URL(new URL(r.request().url()).searchParams.get('url')).hostname];
      const body = id ? xml(id) : '<rss><channel><item><title>Old</title><link>https://old.example/1</link><pubDate>Tue, 01 Sep 2026 00:00:00 GMT</pubDate></item></channel></rss>';
      return up ? r.fulfill({ contentType: 'text/xml', body: ['lnw', 'economynext'].includes(id) && extra ? body.replace('<item>', extra.replace('ID', id) + '<item>') : body }) : r.fulfill({ status: 502, body: 'The source did not answer.' });
    });
    await ctx.route('**/api/article?*', r => r.fulfill({ contentType: 'text/html', body: page_('Saved ' + new URL(r.request().url()).searchParams.get('url').split('/').pop()) }));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-library-nav=news]').click();
    await page.locator('#news-paper .paper-title').first().waitFor();
    const row = page.locator('#news-fresh'), button = row.getByRole('button', { name: 'Refresh' }), says = row.getByRole('status');
    const kept = () => page.evaluate(() => localStorage['read.news.papers']);
    const ids = p => [p.lead, ...p.stories].map(s => s.id);
    assert.match(await says.innerText(), /^Updated 6:00\sPM$/);
    const box = await button.boundingBox();
    assert.ok(box.height >= (mobile ? 44 : 28) && box.x + box.width <= (mobile ? 390 : 1440), 'the button fits');

    // One story is read and saved, and the puzzle is begun.
    if (mobile) await page.getByRole('button', { name: 'Read in full' }).click(); else await page.locator('.is-lead .paper-open').click();
    await page.waitForSelector('#text-container');
    await page.locator('#back-to-library-btn').evaluate(b => b.click());
    await page.evaluate(() => { localStorage['read.news.puzzle'] = JSON.stringify({ '2026-12-25': Array(36).fill(0).map((_, i) => i % 6 + 1) }); });
    const state = () => page.evaluate(() => [localStorage['read.news.puzzle'], JSON.parse(localStorage['read.library']).map(b => b.title).join()]);
    const first = await kept(), [before] = JSON.parse(first), had = await state();
    const same = async why => { assert.equal(await kept(), first, why); assert.deepEqual(await state(), had, why); };

    // Nothing newer; sources that fail; no connection. The paper stays as it is each time.
    await page.clock.setSystemTime(NOW + HOUR / 2);
    let count = calls;
    await button.click();
    await says.getByText('Updated 6:00 PM. Nothing newer yet.').waitFor();
    assert.ok(calls > count, 'the sources are asked again'); await same('nothing newer');
    await shot(page, mobile ? 'phone-refresh-none' : 'refresh-none');
    up = false; await button.click();
    await says.getByText('it is still the same. Too few news sources answered').waitFor(); await same('sources down');
    assert.ok(await page.locator('#news-paper .paper-title').first().isVisible());
    await ctx.setOffline(true); await button.click();
    await says.getByText('You are offline.').waitFor(); await same('offline');
    await shot(page, mobile ? 'phone-refresh-fail' : 'refresh-fail');
    await ctx.setOffline(false); up = true;

    // Something new, asked for with the keyboard.
    extra = `<item><title>Colombo harbour opens giant western container terminal</title><link>https://new.example/ID</link><pubDate>${new Date(NOW + HOUR).toUTCString()}</pubDate><description>${words}</description></item>`;
    await page.clock.setSystemTime(NOW + 2 * HOUR);
    let go; wait = new Promise(done => { go = done; });
    await button.focus(); await page.keyboard.press('Enter');
    await says.getByText('Getting the newest stories…').waitFor();
    assert.ok(await button.isDisabled()); assert.equal(await kept(), first, 'the old paper stays until the new one is complete');
    assert.ok(await page.locator('#news-paper .paper-title').first().isVisible());
    await shot(page, mobile ? 'phone-refreshing' : 'refreshing');
    go(); wait = null;
    await says.getByText(/Updated 8:00\sPM\. \d+ new stor(y|ies)\./).waitFor();
    assert.ok(await button.evaluate(b => b === document.activeElement), 'the button has the focus again');
    const papers = JSON.parse(await kept()), [after] = papers;
    assert.equal(papers.length, 1); assert.equal(after.day, before.day); assert.deepEqual(after.quote, before.quote);
    assert.equal(ids(after).length, 8); assert.equal(new Set(ids(after)).size, 8);
    assert.ok(ids(after).some(id => id.startsWith('https://new.example/')));
    assert.equal(after.lead.id, before.lead.id, 'the read story stays on top');
    assert.deepEqual(await state(), had, 'the puzzle and Articles are as they were');
    const lead = mobile ? page.locator('.paper-card .paper-meta') : page.locator('.is-lead.is-read .paper-meta');
    assert.match(await lead.innerText(), /^Read\. /);
    await shot(page, mobile ? 'phone-refreshed' : 'refreshed');
    const wide = await page.evaluate(() => { const m = document.querySelector('.library-main'); return m.scrollWidth - m.clientWidth; });
    assert.ok(wide <= 1, 'it fits the width');

    // It is kept, and nothing refreshes by itself. An earlier paper has no button.
    const now = await kept(); count = calls;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-library-nav=news]').click();
    await says.getByText(/^Updated 8:00\sPM$/).waitFor();
    await page.clock.runFor(3 * HOUR);
    assert.equal(calls, count); assert.equal(await kept(), now);
    // The long read's text came with the first paper and is still here.
    if (mobile) { for (let i = 0; i < 8; i++) await page.getByRole('button', { name: 'Next', exact: true }).click(); await page.getByRole('button', { name: 'Read in full' }).click(); }
    else await page.locator('.paper-long .paper-open').click();
    await page.locator('#text-container').getByText('Birds return').first().waitFor();
    await page.locator('#back-to-library-btn').evaluate(b => b.click());
    await page.clock.setSystemTime(NOW + 14 * HOUR);
    await page.locator('[data-library-nav=library]').click(); await page.locator('[data-library-nav=news]').click();
    await page.locator('#news-subtitle').getByText('Saturday').waitFor();
    await page.locator('#news-paper .paper-title').first().waitFor(); assert.ok(await row.isVisible());
    await page.selectOption('#news-earlier', before.day);
    assert.ok(await row.isHidden());
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log(mobile ? 'Phone' : 'Desktop', 'Refresh passed');
  }));
} finally { await browser.close(); await server.close(); }
