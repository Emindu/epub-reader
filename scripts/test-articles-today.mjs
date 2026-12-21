import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const hosted = process.argv[2];
const server = hosted ? null : await preview({ root: 'web', preview: { host: '127.0.0.1', port: 0 } });
const url = hosted || 'http://127.0.0.1:' + server.httpServer.address().port;
const browser = await chromium.launch({ channel: process.env.READ_BROWSER || 'msedge' });
try {
  const page = await browser.newPage();
  await page.clock.install({ time: new Date(2026, 11, 21, 14) });
  await page.route('**/api/article?*', route => route.fulfill({
    contentType: 'text/html',
    body: '<html><head><title>Test article</title></head><body><article><h1>Test article</h1>' +
      ('<p>Birds return to the garden every spring. They build nests in the trees and search for food among the flowers.</p>').repeat(18) +
      '</article></body></html>',
  }));
  await page.addInitScript(() => {
    localStorage['read.tts'] ??= JSON.stringify({ engine: 'system', vocaDefaulted: true });
    const speech = window.speechSynthesis;
    let speaking = false;
    let paused = false;
    Object.defineProperties(speech, { speaking: { get: () => speaking }, paused: { get: () => paused } });
    speech.speak = utterance => {
      speaking = true;
      paused = false;
      utterance.onstart?.(new Event('start'));
    };
    speech.pause = () => { paused = true; };
    speech.resume = () => { paused = false; };
    speech.cancel = () => { speaking = false; paused = false; };
  });
  await page.goto(url);
  await page.locator('#import-url-btn').click();
  await page.locator('#url-import-form input').fill('https://example.com/articles-today');
  await page.locator('#url-import-form button[type=submit]').click();
  await page.locator('#text-container').getByText('Birds return', { exact: false }).first().waitFor();
  await page.clock.runFor(62_000);
  await page.locator('#tts-btn').evaluate(button => button.click());
  await page.waitForFunction(() => speechSynthesis.speaking);
  await page.clock.runFor(4000);
  await page.locator('#tts-toggle').evaluate(button => button.click());
  await page.waitForFunction(() => speechSynthesis.paused || !speechSynthesis.speaking);
  await page.clock.runFor(3000);
  await page.locator('#back-to-library-btn').evaluate(button => button.click());
  await page.locator('#library-journal-btn').click();
  for (const group of ['added', 'read', 'resume']) {
    await page.locator(`[data-article-group=${group}]`).getByText('Test article', { exact: true }).waitFor();
  }
  const time = await page.evaluate(() => Object.values(Object.values(JSON.parse(localStorage['read.web.articleActivity']))[0])[0]);
  assert.ok(time.reading >= 55_000, JSON.stringify(time));
  assert.ok(time.idle >= 1000, JSON.stringify(time));
  assert.ok(time.listening >= 2500 && time.listening <= 5000, JSON.stringify(time));
  await page.addInitScript(() => {
    const activity = JSON.parse(localStorage['read.web.articleActivity']);
    activity['2026-12-20'] = structuredClone(activity['2026-12-21']);
    localStorage['read.web.articleActivity'] = JSON.stringify(activity);
    const journal = JSON.parse(localStorage['read.journal']);
    journal['2026-12-20'] = { books:{}, reflection:'Existing reflection' };
    localStorage['read.journal'] = JSON.stringify(journal);
  });
  await page.reload();
  await page.locator('#library-journal-btn').click();
  const explore = page.locator('#journal-explore');
  await page.locator('#journal-timeline').click();
  for (const mode of ['Reading ·', 'Listening ·', 'Idle ·', 'Daily total']) {
    assert.ok((await explore.innerText()).includes(mode), mode);
  }
  await page.locator('#journal-inbox').click();
  assert.equal(await explore.locator('.jx-row').count(), 1);
  await explore.getByText('Unread', {exact:true}).click();
  assert.equal(await explore.locator('.jx-row').count(), 0);
  await page.locator('#journal-insights').click();
  for (const n of [7,30,90]) {
    await explore.getByText(n+' days', {exact:true}).click();
    assert.equal(await explore.locator('.jx-bars button').count(), 2*n);
  }
  await explore.locator('.jx-local button').last().click();
  assert.equal(await page.locator('#journal-timeline').getAttribute('aria-pressed'),'true');
  await page.setViewportSize({width:320,height:850});
  await page.locator('#journal-calendar').click();
  assert.ok(await explore.evaluate(el => el.scrollWidth <= el.clientWidth+1));
  await explore.getByLabel('Previous month').click();
  assert.equal(await explore.locator('[data-date]').count(), 30);
  await explore.getByLabel('Next month').click();
  assert.ok(await explore.locator('[data-date="2026-12-22"]').isDisabled());
  await explore.locator('[data-date="2026-12-20"]').click();
  assert.ok(!(await explore.innerText()).includes('Listening ·'));
  await page.locator('#journal-overview').click();
  await page.locator('[data-article-group=read] strong').waitFor();
  await page.locator('#journal-entries').click();
  assert.equal(await page.inputValue('#journal-reflection'), 'Existing reflection');
  await page.locator('#journal-today').click();
  await page.locator('#journal-overview').click();
  await page.selectOption('#journal-scope','books');
  assert.equal(await page.locator('.today-feature').count(), 0);
  await page.selectOption('#journal-scope','articles');
  await page.locator('.today-feature').waitFor();
  assert.match(await page.locator('#today-active').innerText(), /1m/);
  for (const width of [1440, 375, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.locator('#journal-activity').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    if (process.env.TODAY_SCREEN) await page.screenshot({ path: process.env.TODAY_SCREEN + width + '.png' });
  }
  await page.locator('.today-feature').click();
  await page.locator('#text-container').getByText('Birds return', { exact: false }).first().waitFor();
  console.log('Articles Today groups, persisted reading/listening/idle time, and resume passed', time);
} finally {
  await browser.close();
  await server?.close();
}
