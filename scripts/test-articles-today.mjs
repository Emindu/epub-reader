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
  await page.locator('[data-library-nav=articles]').click();
  for (const group of ['added', 'read', 'resume']) {
    await page.locator(`[data-article-group=${group}]`).getByText('Test article', { exact: true }).waitFor();
  }
  const time = await page.evaluate(() => Object.values(Object.values(JSON.parse(localStorage['read.web.articleActivity']))[0])[0]);
  assert.ok(time.reading >= 55_000, JSON.stringify(time));
  assert.ok(time.idle >= 1000, JSON.stringify(time));
  assert.ok(time.listening >= 2500 && time.listening <= 5000, JSON.stringify(time));
  await page.reload();
  await page.locator('[data-library-nav=articles]').click();
  await page.locator('.today-feature').waitFor();
  assert.match(await page.locator('#today-active').innerText(), /1m/);
  for (const width of [1440, 375, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.locator('#articles-today').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    if (process.env.TODAY_SCREEN) await page.screenshot({ path: process.env.TODAY_SCREEN + width + '.png' });
  }
  await page.locator('.today-feature').click();
  await page.locator('#text-container').getByText('Birds return', { exact: false }).first().waitFor();
  console.log('Articles Today groups, persisted reading/listening/idle time, and resume passed', time);
} finally {
  await browser.close();
  await server?.close();
}
