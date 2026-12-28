// The Tech Read in the News section: signed out, fetched, read, kept, offline and failing.
//   node scripts/test-tech-read.mjs [paper.json]       (after npm run build in web/)
// TECH_PIECES=1 or 2 tries a quiet day with that many pieces.
// READ_BROWSER picks the browser channel (msedge by default); TECH_SCREEN=<prefix> saves screenshots.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const words = 'Birds return to the garden every spring. They build nests in the trees and search for food among the flowers. ';
const all = process.argv[2] ? JSON.parse(await readFile(process.argv[2], 'utf8')).pieces
  : ['AI', 'Research', 'Software engineering', 'Systems'].map((section, i) => ({ title: `A long piece about ${section}`, link: `https://site${i}.example/a`, source: `Source ${i}`,
    author: 'A. Writer', section, published: Date.now(), votes: i * 120, minutes: 7, summary: words.trim(), html: `<p>${words.repeat(5)}</p>`.repeat(12) + '<img src="https://site.example/d.png" alt="Diagram"/>' }));
const made = all.slice(0, Number(process.env.TECH_PIECES) || 4), quiet = made.length < 4, last = made.length > 1 ? 1 : 0;
const server = await preview({ root: 'web', preview: { host: '127.0.0.1', port: 0 } });
const url = 'http://127.0.0.1:' + server.httpServer.address().port;
const browser = await chromium.launch(process.env.READ_BROWSER_PATH ? { executablePath: process.env.READ_BROWSER_PATH } : { channel: process.env.READ_BROWSER || 'msedge' });
// Posts from 40 votes up. Left out: 50 votes or fewer, a video, a repeated address and one of the paper's own pieces.
const posts = [...Array.from({ length: 30 }, (_, i) => ({ objectID: String(100 + i), title: `Post with ${40 + i * 10} votes`, url: `https://post${i}.example/a`, points: 40 + i * 10, num_comments: i, created_at_i: Math.floor(Date.now() / 1000) - 7200 })),
  { objectID: '900', title: 'A video', url: 'https://www.youtube.com/watch?v=1', points: 900, num_comments: 5, created_at_i: 1 },
  { objectID: '901', title: 'Same address', url: 'https://www.post29.example/a/', points: 60, num_comments: 5, created_at_i: 1 },
  { objectID: '902', title: 'In the paper', url: made[0].link, points: 800, num_comments: 5, created_at_i: 1 }];
const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
try {
  for (const mobile of [false, true]) {
    const ctx = await browser.newContext({ isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1100 } });
    ctx.setDefaultTimeout(15_000);
    const page = await ctx.newPage(), errors = [], asked = [];
    page.on('pageerror', e => errors.push(String(e)));
    const shot = async name => { if (process.env.TECH_SCREEN) await page.screenshot({ path: `${process.env.TECH_SCREEN}${mobile ? 'phone' : 'desktop'}-${name}.png` }); };
    let answer = 'fail', madeAt = Date.now(), pieces = made, message, wait = null;
    const checks = [], refreshes = [], counts = []; let votesFail = true;
    await page.route('**/*', async route => {
      const req = route.request(), target = new URL(req.url());
      if (target.hostname === 'hn.algolia.com') { counts.push(target.searchParams.get('numericFilters')); return votesFail ? route.abort() : route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { hits: posts } }); }
      if (target.pathname === '/api/article' && /^https:\/\/post(?!28)/.test(target.searchParams.get('url')))
        return route.fulfill({ contentType: 'text/html', body: `<title>A</title><article><h1>A</h1>${`<p>${words.repeat(3)}</p>`.repeat(8)}</article>` });
      if (target.pathname.startsWith('/api/')) return route.fulfill({ status: 502, body: 'none' });
      if (target.origin === url) return route.continue();
      const headers = { 'Access-Control-Allow-Origin': url, 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
      if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      if (target.pathname === '/v1/kindle') {
        const body = req.postDataJSON();
        if (body.action !== 'tech') return route.fulfill({ headers, json: {} });
        if (body.refresh) {
          refreshes.push(body); await wait;
          if (answer === 'fail') return route.fulfill({ headers, status: 400, json: { error: 'Too few tech sources answered. Try again in a few minutes.' } });
          return route.fulfill({ headers, json: { day: body.day, days: [body.day, '2026-12-20'], madeAt, pieces, ...(message && { message }) } });
        }
        if (body.have !== undefined) {
          checks.push(body.have);
          return route.fulfill({ headers, json: body.have === madeAt ? { day: body.day, madeAt, same: true } : { day: body.day, days: [body.day, '2026-12-20'], madeAt, pieces } });
        }
        asked.push(body.day);
        if (answer === 'fail') return route.fulfill({ headers, status: 400, json: { error: 'Too few tech sources answered. Try again in a few minutes.' } });
        return route.fulfill({ headers, json: { day: body.day, days: [asked[0], '2026-12-20'], madeAt, pieces, ...(quiet && { quiet }) } });
      }
      if (target.pathname === '/v1/sync') return route.fulfill({ headers, json: req.method() === 'GET' ? { items: [], cursor: 0, more: false } : { results: [] } });
      if (req.resourceType() === 'image') return process.argv[2] ? route.continue() : route.fulfill({ contentType: 'image/png', body: dot });
      return route.abort();
    });
    const open = async () => { await page.click('[data-library-nav=news]'); await page.click('#news-tech-btn'); };
    const sheet = page.locator('#tech-paper');
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await open();
    await sheet.getByText('Sign in to get The Tech Read').waitFor();
    assert.equal(asked.length, 0);
    await page.evaluate(() => localStorage['read.sync.auth'] = JSON.stringify({ uid: 'fixture', email: 'fixture@example.test', idToken: 'fake', refreshToken: 'fake', expiresAt: Date.now() + 3600000 }));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await open();
    await sheet.getByText('Too few tech sources answered').waitFor();
    assert.deepEqual(await page.locator('.library-main h1:visible').allInnerTexts(), ['The Tech Read']);
    answer = 'paper';
    await sheet.locator('.paper-note').getByRole('button', { name: 'Try again' }).click();
    await sheet.locator('.tech-top .paper-open').first().waitFor();
    assert.deepEqual(await sheet.locator('.tech-top .paper-open').allInnerTexts(), made.map(p => p.title));
    // The most voted articles: a failure can be tried again, then the best 20 in order.
    const voted = sheet.locator('.voted'), rows = voted.locator('.paper-story');
    await voted.getByText('could not be fetched').waitFor();
    votesFail = false; await voted.getByRole('button', { name: 'Try again' }).click();
    await rows.first().waitFor();
    assert.deepEqual(await voted.locator('.paper-open').allInnerTexts(), Array.from({ length: 20 }, (_, i) => `Post with ${330 - i * 10} votes`));
    assert.match(counts.at(-1), /points>50$/);
    await voted.locator('.paper-text').first().waitFor();
    assert.equal(await voted.locator('.paper-text').count(), 19, 'each article has its first words');
    assert.match(await voted.locator('.paper-text').first().innerText(), /^Birds return/);
    assert.match(await rows.first().locator('.paper-meta').innerText(), /^330 votes, post29\.example, 2 h ago, \d+ min$/);
    assert.equal(await rows.nth(1).locator('a.paper-open').getAttribute('href'), 'https://post28.example/a', 'a page without an article opens on its own site');
    assert.equal(await voted.getByRole('link').first().getAttribute('href'), 'https://news.ycombinator.com/item?id=129');
    const counted = counts.length;
    assert.match(await page.innerText('#tech-subtitle'), new RegExp(`${made.length} long ${made.length === 1 ? 'piece' : 'pieces'}, about \\d+ minutes`));
    const line = `A quiet day: only ${made.length} good long ${made.length === 1 ? 'piece' : 'pieces'} came out in the last 24 hours.`;
    assert.equal(await sheet.getByText(line, { exact: true }).count(), quiet ? 1 : 0);
    const when = await page.evaluate(t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long', ...(t % 86400000 ? {} : { timeZone: 'UTC' }) }), made[0].published);
    assert.ok((await sheet.locator('.paper-story .paper-meta').first().innerText()).includes(when), 'the publish date is shown');
    await sheet.getByText('That is all of today’s tech paper').waitFor();
    const wide = () => page.evaluate(() => { const m = document.querySelector('.library-main'); return m.scrollWidth - m.clientWidth; });
    assert.ok(await wide() <= 1, 'it fits the width');
    await shot('front');
    await page.evaluate(() => { document.documentElement.dataset.appearance = 'dark'; }); await page.waitForTimeout(700);
    await shot('front-dark');
    await page.evaluate(() => { document.documentElement.dataset.appearance = 'light'; });
    await sheet.locator('.tech-end').scrollIntoViewIfNeeded(); await shot('end');

    // A piece opens in the reader with its whole text and pictures, then shows as read.
    await sheet.locator('.tech-top .paper-open').nth(last).click();
    await page.waitForSelector('#text-container h1');
    assert.equal(await page.locator('#text-container h1').first().innerText(), made[last].title);
    const count = html => html.replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length;
    const shownWords = count(await page.locator('#text-container').innerText());
    assert.ok(shownWords > count(made[last].html) * 0.9, `${shownWords} of ${count(made[last].html)} words`);
    assert.doesNotMatch(await page.locator('#text-container').innerText(), /\]\s*\(\s*http/, 'no link is shown as an address');
    const pictures = (made[last].html.match(/<img /g) || []).length;
    assert.equal(await page.locator('#text-container img').count(), pictures);
    await page.waitForTimeout(1500); await shot('article');
    await page.locator('#back-to-library-btn').evaluate(b => b.click());
    await sheet.locator('.tech-top').getByText('Read.').first().waitFor();
    assert.ok(await page.locator('#tech-view').isVisible(), 'back on the same page');

    // Refresh: nothing newer, a limit, a failure, offline, and then a new piece beside the one that was read.
    const row = page.locator('#tech-fresh'), button = row.getByRole('button', { name: 'Refresh' }), says = row.getByRole('status');
    const time = () => page.evaluate(t => 'Updated ' + new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }), madeAt);
    const names = () => sheet.locator('.tech-top .paper-open').allInnerTexts();
    assert.equal(await says.innerText(), await time());
    for (const text of ['Nothing newer yet.', 'Refreshed a few minutes ago. You can refresh again in 9 minutes.']) {
      message = text; await button.click();
      await says.getByText(`${await time()}. ${text}`).waitFor(); assert.deepEqual(await names(), made.map(p => p.title));
    }
    assert.deepEqual(refreshes[0].read, [made[last].link]);
    message = undefined; answer = 'fail'; await button.click();
    await says.getByText('so it is still the same. Too few tech sources answered').waitFor(); assert.deepEqual(await names(), made.map(p => p.title));
    await page.context().setOffline(true); await button.click();
    await says.getByText('You are offline.').waitFor(); assert.deepEqual(await names(), made.map(p => p.title));
    await shot('refresh-fail');
    await page.context().setOffline(false);
    answer = 'paper'; madeAt += 3600000;
    pieces = made.map((p, i) => i === last ? p : { ...p, title: 'New: ' + p.title, link: p.link + '/new' });
    let go; wait = new Promise(done => { go = done; });
    await button.focus(); await page.keyboard.press('Enter');
    await says.getByText('Getting the newest stories…').waitFor(); assert.ok(await button.isDisabled());
    assert.deepEqual(await names(), made.map(p => p.title), 'the old paper stays until the new one is here');
    await shot('refreshing'); go(); wait = null;
    await says.getByText(`${await time()}. ${pieces.length - (pieces.length > 1 ? 1 : 0)} new `).waitFor();
    assert.ok(await button.evaluate(b => b === document.activeElement), 'the button has the focus again');
    assert.deepEqual(await names(), pieces.map(p => p.title));
    assert.equal(await sheet.locator('.tech-top .is-read').count(), 1); assert.ok(await wide() <= 1, 'it fits the width');
    await shot('refreshed');

    // A refresh in another browser is noticed when the page is opened again.
    madeAt += 3600000; const elsewhere = pieces[0]; pieces = [{ ...elsewhere, title: 'From another browser' }, ...pieces.slice(1)];
    await page.reload({ waitUntil: 'domcontentloaded' });
    await open();
    await sheet.getByText('From another browser').first().waitFor();
    assert.equal(await says.innerText(), await time());
    const sent = refreshes.length;
    assert.ok(counts.length > counted, 'Refresh counts the votes again');
    const asks = counts.length;

    // Kept on this device; an earlier one is fetched; the daily paper is one press away.
    const calls = asked.length;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await open();
    await sheet.locator('.tech-top .paper-open').first().waitFor();
    assert.equal(asked.length, calls, 'today’s paper is kept');
    await page.waitForTimeout(300);
    assert.equal(checks.at(-1), madeAt); assert.equal(refreshes.length, sent, 'it never refreshes by itself');
    assert.ok(await row.isVisible());
    assert.equal(counts.length, asks, 'the list is kept for an hour'); assert.equal(await rows.count(), 20);
    await page.selectOption('#tech-earlier', '2026-12-20');
    await page.locator('#tech-subtitle').getByText('December 20').waitFor();
    await sheet.getByText('That was the whole paper').waitFor();
    assert.ok(await row.isHidden(), 'only today’s paper can be refreshed');
    await voted.getByText('Most voted that day').waitFor(); await rows.first().waitFor();
    await page.click('#news-daily-btn');
    assert.deepEqual(await page.locator('.library-main h1:visible').allInnerTexts(), ['The Daily Read']);
    assert.ok(await page.locator('#news-sources-btn').isVisible() && !await page.locator('#tech-earlier').isVisible());
    await shot('daily');
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log(mobile ? 'Phone' : 'Desktop', 'Tech Read passed');
  }
} finally { await browser.close(); await server.close(); }
