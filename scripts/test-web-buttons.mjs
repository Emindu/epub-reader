// Looks for broken buttons in the finished build: words that spill out of their button, and controls on top of each other.
//   node scripts/test-web-buttons.mjs           (after npm run build in web/)
// READ_BROWSER picks the browser channel (msedge by default); BUTTON_SCREEN=<prefix> saves a screenshot of every place.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const server = await preview({ root: 'web', preview: { host: '127.0.0.1', port: 0 } });
const url = 'http://127.0.0.1:' + server.httpServer.address().port;
const browser = await chromium.launch(process.env.READ_BROWSER_PATH ? { executablePath: process.env.READ_BROWSER_PATH } : { channel: process.env.READ_BROWSER || 'msedge' });
const words = 'Birds return to the garden every spring and build their nests in the trees among the flowers. ';
const story = title => `<html><head><title>${title}</title></head><body><article><h1>${title}</h1>${`<p>${words.repeat(3)}</p>`.repeat(20)}</article></body></html>`;

const HEADLINES = ['Harbour crane lifts its first container', 'Village library reopens after repairs', 'Rail timetable changes in January', 'Orchard growers expect a late harvest',
  'Museum shows forgotten sketches', 'Bridge tolls end next month', 'Chess teenager wins national final', 'Rain fills reservoirs across hills', 'New telescope spots distant comet',
  'Bakery chain cuts bread prices', 'Ferry crews agree pay deal', 'Schools trial shorter homework', 'Wind farm powers forty towns', 'Old cinema becomes theatre',
  'Coffee exports climb sharply', 'Doctors test malaria vaccine', 'Tea auction sets record', 'Cyclists cross continent'];

/** Runs in the page. */
function faults() {
  const label = b => b.id ? '#' + b.id : `"${(b.getAttribute('aria-label') || b.textContent).trim().replace(/\s+/g, ' ').slice(0, 50)}"`;
  const layer = [...document.querySelectorAll('dialog[open], .modal-backdrop:not([hidden])')].pop() || document.body;
  const buttons = [...layer.querySelectorAll('button, .pill-btn, .ghost-btn, input:not([type=file]), select')]
    .filter(b => b.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && b.getBoundingClientRect().width > 1)
    // Text cut off on purpose, with an ellipsis, is not a fault; nor is one scrolled out of its panel.
    .filter(b => { for (let r = b.getBoundingClientRect(), n = b.parentElement; n; n = n.parentElement) {
      const box = n.getBoundingClientRect(), y = r.y + r.height / 2, x = r.x + r.width / 2;
      if (/auto|scroll|hidden/.test(getComputedStyle(n).overflowY) && n !== document.body && n !== document.documentElement && (y < box.top || y > box.bottom || x < box.left || x > box.right)) return false;
    } return true; })
    .filter(b => { const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return hit && (b.contains(hit) || hit.closest('button,input,label')); });
  const pinned = b => { for (let n = b; n && n !== layer; n = n.parentElement) if (/sticky|fixed/.test(getComputedStyle(n).position)) return n; return null; };
  const found = [];
  for (const b of buttons) {
    const box = b.getBoundingClientRect(), range = document.createRange();
    range.selectNodeContents(b);
    if (b.textContent.trim() && getComputedStyle(b).overflow === 'visible') {
      for (const r of range.getClientRects()) {
        if (r.width > 1 && (r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 3 || r.bottom > box.bottom + 3)) {
          found.push(`${label(b)} spills out of its ${Math.round(box.width)}x${Math.round(box.height)} box`); break;
        }
      }
    }
    for (const other of buttons) {
      if (other === b || other.contains(b) || b.contains(other) || !(b.compareDocumentPosition(other) & 4)) continue;
      if (pinned(b) !== pinned(other)) continue;      // a page scrolls under its fixed bar
      const o = other.getBoundingClientRect();
      if (Math.min(box.right, o.right) - Math.max(box.left, o.left) > 2 && Math.min(box.bottom, o.bottom) - Math.max(box.top, o.top) > 2) found.push(`${label(b)} overlaps ${label(other)}`);
    }
  }
  return found;
}

const all = [];
try {
  await Promise.all([['desktop', 1920, 1000], ['laptop', 1280, 720], ['phone', 390, 844]].map(async ([size, width, height]) => {
    const mobile = size === 'phone';
    const ctx = await browser.newContext({ isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', viewport: { width, height } });
    ctx.setDefaultTimeout(15_000);
    await ctx.route('**/api/article?*', r => /broken/.test(r.request().url()) ? r.fulfill({ status: 502, body: 'The site did not answer.' }) : r.fulfill({ contentType: 'text/html', body: story('A saved story') }));
    let feed = 0;
    await ctx.route('**/api/feed?*', r => { const n = feed++; return r.fulfill({ contentType: 'text/xml', body: `<rss><channel>${[0, 1, 2].map(i =>
      `<item><title>${HEADLINES[(n * 3 + i) % HEADLINES.length]}</title><link>https://s${n}.example/${i}</link><pubDate>${new Date(Date.now() - 3600_000 * (i + 1)).toUTCString()}</pubDate><description>${words}</description></item>`).join('')}</channel></rss>` }); });
    const page = await ctx.newPage();
    const look = async place => {
      await page.waitForTimeout(350);
      for (const fault of new Set(await page.evaluate(faults))) all.push(`${size}, ${place}: ${fault}`);
      if (process.env.BUTTON_SCREEN) await page.screenshot({ path: `${process.env.BUTTON_SCREEN}${size}-${place.replace(/\W+/g, '-')}.png` });
    };
    const press = selector => page.evaluate(s => document.querySelector(s).click(), selector);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await look('empty library');
    await press('#import-url-btn'); await look('save article');
    await page.evaluate(() => document.querySelectorAll('#url-import-modal details').forEach(d => { d.open = true; }));
    await look('save article, help open');
    await page.evaluate(() => document.querySelector('#copy-shortcut').scrollIntoView({ block: 'center' })); await look('save article, end');
    await press('#paste-instead'); await look('paste window, empty');
    await page.evaluate(text => {
      const data = new DataTransfer(); data.setData('text/plain', text);
      document.querySelector('#paste-text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, `A pasted story\n\n${words.repeat(12)}\n\nA part\n\n* One\n* Two\n\n${words.repeat(12)}`);
    await look('paste window, full');
    await press('#paste-save'); await page.locator('.web-article').waitFor(); await look('reader');
    await press('#back-to-library-btn'); await look('library');
    await press('[data-library-nav=articles]'); await look('articles');
    await page.locator('.article-row-actions button', { hasText: 'Drop' }).first().click(); await look('articles, dropped');
    await press('[data-library-nav=news]'); await page.locator('#news-paper .paper-title').first().waitFor(); await look('news');
    await press('#news-fresh button'); await page.locator('#news-fresh button:enabled').waitFor(); await look('news, refreshed');
    for (let i = 1; i < 4; i++) { await page.evaluate(n => { const m = document.querySelector('.library-main'); m.scrollTo(0, m.scrollHeight * n / 3); }, i); await look(`news, part ${i + 1}`); }
    await press('#news-tech-btn'); await look('tech, signed out');
    await press('[data-library-nav=kindle]'); await look('kindle');
    await press('#library-settings-btn'); await look('settings');
    await page.goto(url + '/https://example.org/story', { waitUntil: 'domcontentloaded' });
    await page.locator('#article-actions').waitFor(); await look('article preview');
    await press('#article-study'); await look('article ai');
    await page.goto(url + '/https://example.org/broken', { waitUntil: 'domcontentloaded' });
    await page.locator('#article-retry').waitFor(); await look('link that fails');
    await page.evaluate(() => { document.querySelector('#article-restore').hidden = false; }); await look('link that fails, restore');
    // The tech paper needs an account; nothing here reaches the real sync server.
    await ctx.route(target => target.pathname.startsWith('/v1/'), r => {
      const req = r.request(), headers = { 'Access-Control-Allow-Origin': url, 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers });
      const body = req.method() === 'POST' ? req.postDataJSON() : null;
      if (body?.action === 'tech') return r.fulfill({ headers, json: { day: body.day, days: [body.day, '2026-12-20'], madeAt: Date.now(), ...(body.refresh && { message: 'Refreshed a few minutes ago. You can refresh again in 12 minutes.' }), pieces: ['AI', 'Research', 'Software engineering', 'Systems'].map((section, n) => ({
        title: HEADLINES[n], link: `https://t${n}.example/a`, source: 'A source with a long name', author: '', section, published: Date.now(), votes: 120, minutes: 9, summary: words, html: `<p>${words}</p>` })) } });
      return r.fulfill({ headers, json: req.url().endsWith('/kindle') ? {} : { items: [], results: [], cursor: 0, more: false } });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => { localStorage['read.sync.auth'] = JSON.stringify({ uid: 'fixture', email: 'fixture@example.test', idToken: 'fake', refreshToken: 'fake', expiresAt: Date.now() + 3600000 }); });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await press('[data-library-nav=news]'); await press('#news-tech-btn');
    await page.locator('#tech-paper .paper-open').first().waitFor(); await look('tech');
    await press('#tech-fresh button'); await look('tech, refreshed');
    await page.evaluate(() => { const m = document.querySelector('.library-main'); m.scrollTo(0, m.scrollHeight); }); await look('tech, end');
    await ctx.close();
  }));
} finally { await browser.close(); await new Promise(done => server.httpServer.close(done)); }
assert.deepEqual(all.sort(), []);
console.log('No broken buttons at three sizes');
