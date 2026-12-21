// Run after npm run build. Uses a temporary browser profile and synthetic books.
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { preview } from 'vite';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const zip = new JSZip();
zip.file('mimetype', 'application/epub+zip');
zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
zip.file('book.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Sample</dc:title><dc:identifier id="uid">test</dc:identifier><dc:language>en</dc:language></metadata>
  <manifest><item id="text" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="text"/></spine></package>`);
zip.file('chapter.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Sample</title></head><body><h1>First chapter</h1>' +
  '<p>Pages turn slowly in the afternoon sunshine. We read until the light fades.</p>'.repeat(80) + '</body></html>');
const epub = await zip.generateAsync({type:'uint8array'});

const server = await preview({ preview: { host:'127.0.0.1', port:0, strictPort:false } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;
try {
  browser = await chromium.launch({channel:process.env.READ_BROWSER || 'msedge'});
  const page = await browser.newPage({ viewport:{ width:1050,height:750 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => { console.error(e); errors.push(e.message); });
  await page.route('**/*', r => r.request().url().startsWith(origin) ? r.continue() : r.abort());
  await page.route('https://api.dictionaryapi.dev/**', r => r.fulfill({json:[{
    word:'morning', phonetics:[], meanings:[{partOfSpeech:'noun',synonyms:['dawn','daybreak'],
      definitions:[{definition:'The early part of the day.',example:'It was a sunny morning.'}]}],
  }]}));
  await page.addInitScript(bytes => {
    localStorage.setItem('read.tts', JSON.stringify({engine:'system',vocaDefaulted:true}));
    let playing=false;
    Object.defineProperty(speechSynthesis,'speaking',{get:()=>playing});
    speechSynthesis.cancel=()=>{playing=false;};
    speechSynthesis.speak = utterance => { playing=true; window.spoken = utterance.text; window.utterance=utterance; };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (cmd, args) => {
        if (cmd === 'plugin:fs|read_file' && args.path.endsWith('.epub')) return bytes;
        if (cmd === 'plugin:fs|read_file') return new TextEncoder().encode(
          '# The rhythm of a city\n\n' + 'In the morning, the market opens slowly. The first tram arrives beneath the plane trees, and the street begins to fill with people.\n\n'.repeat(40)
        );
        if (cmd === 'take_opened_files') return [];
        if (cmd === 'plugin:event|listen') return 1;
        throw new Error('Unavailable in this test');
      },
    };
    const books = ['The Art of Noticing','A Field Guide to Birds','Understanding Type','The Long Walk','Designing Cities','Patterns of Nature'];
    localStorage.setItem('read.library', JSON.stringify(books.map((title,i) => ({
      id:'sample-'+i, title, author:['A. Silva','R. Green','J. Woods'][i%3],
      addedAt:999-i, updatedAt:999-i, lastOpenedAt:999-i, storedRelPath:'books/'+i+(i===5?'.epub':'.md'),
      filePath:i+'.md', format:i===5?'epub':'md', progress:i ? 0 : .42, contentKey:'sample-'+i,
    }))));
  }, Array.from(epub));
  const snap = async name => {
    if (process.env.READ_SCREENSHOTS) await page.screenshot({path:join(tmpdir(),'read-test-'+name+'.png')});
  };
  await page.goto(origin);
  await page.waitForSelector('.desk-library-tools');
  const cards = page.locator('#library-grid .book-card');
  assert.equal(await cards.count(),6);
  for (const width of [1050,1440,800]) {
    await page.setViewportSize({width,height:750});
    await snap('grid-'+width);
    assert(await page.locator('.library-main').evaluate(n=>n.scrollWidth<=n.clientWidth+1));
  }
  await page.setViewportSize({width:1050,height:750});
  await page.click('[title="List view"]');
  await cards.first().hover();
  await cards.first().locator('.desk-star').click();
  await page.selectOption('.desk-library-tools select','favorites');
  assert.equal(await cards.count(),1);
  await snap('list');
  await page.selectOption('.desk-library-tools select','all');
  await page.click('.sidebar-brand button');
  await page.click('#continue-resume-btn');
  await page.waitForSelector('#text-container');
  await page.mouse.move(30,10);
  await snap('reader');
  await page.click('#typography-btn');
  await page.click('#typography-drawer [data-paper="Midnight"]');
  await page.click('[data-value="source"]');
  assert.equal(await page.locator('#text-container').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(23, 25, 29)');
  await snap('type');
  await page.keyboard.press('Escape');
  await page.mouse.move(35,12);
  await page.click('[title="More reading tools"]');
  await page.waitForSelector('.desk-menu #focus-mode-btn');
  await page.click('.desk-menu #focus-mode-btn');
  await page.waitForSelector('html[data-focus-mode="on"]');
  await page.keyboard.press('Escape');
  await page.waitForSelector('html[data-focus-mode="off"]');
  await page.evaluate(() => {
    const paragraph = [...document.querySelectorAll('#text-container p')].find(p => {
      const y = p.getBoundingClientRect().top;
      return y > 200 && y < 400;
    });
    const range = document.createRange();
    range.setStart(paragraph.firstChild,7);
    range.setEnd(paragraph.firstChild,14);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    paragraph.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  });
  await page.click('#popover-lookup');
  await page.click('[title="Dock dictionary"]');
  await page.waitForSelector('html.desk-dict');
  await page.click('#dict-meanings summary');
  await page.click('#dict-vocab-btn');
  await page.waitForSelector('#dict-vocab-btn.is-saved');
  const grip = page.locator('#dict-popover .desk-grip');
  await grip.press('ArrowLeft');
  assert.equal(await grip.getAttribute('aria-valuenow'),'416');
  assert.equal(await page.locator('#dict-popover').evaluate(n => getComputedStyle(n).opacity),'1');
  await snap('dict');
  await page.click('#dict-close');
  // Exercise the real player, replacing only the system speech output.
  await page.mouse.move(42,10);
  await page.click('#tts-btn');
  await page.waitForFunction(() => window.spoken?.length > 0);
  const spoken=await page.evaluate(()=>{
    const text=window.spoken;
    window.utterance.onend();
    return text;
  });
  await page.click('[title="Forward about 10 seconds"]');
  await page.click('[title="Back about 10 seconds"]');
  await page.click('#tts-tune-btn');
  await page.getByText('1.25×',{exact:true}).click();
  assert.equal(await page.inputValue('#tts-rate-slider'),'1.25');
  await page.waitForSelector('.desk-presets [aria-pressed="true"]');
  assert.equal(await page.locator('.desk-presets [aria-pressed="true"]').textContent(),'1.25×');
  await page.selectOption('#tts-sleep','10');
  await snap('player');
  await page.click('[title="Compact player"]');
  await page.waitForSelector('#tts-panel.desk-mini');
  await page.click('#tts-close');
  await page.waitForSelector('#tts-panel',{state:'hidden'});
  await page.mouse.move(20,20);
  await page.click('#back-to-library-btn');
  await page.waitForSelector('#library-grid');
  await page.click('#library-journal-btn');
  await page.waitForSelector('.jr-results .journal-read');
  assert.ok((await page.locator('.jr-results').textContent()).includes(spoken.replace(/\s+/g,' ').trim()));
  await page.waitForSelector('.jw-session.jw-tone-1');
  await page.waitForSelector('.jw-session.jw-tone-2');
  await page.click('.jw .modal-header-right .jw-link');
  assert.ok(await page.locator('.jw-compact').isVisible());
  await page.click('.jw .modal-header-right .jw-link');
  await page.setViewportSize({width:760,height:720});
  assert.ok(await page.locator('.journal-body').evaluate(n=>n.scrollWidth<=n.clientWidth+1));
  await snap('journal-narrow');
  await page.setViewportSize({width:1200,height:800});
  await page.locator('.jw-session.jw-tone-1').getByText('Resume',{exact:true}).first().click();
  await page.waitForSelector('#text-container');
  await page.mouse.move(20,20);
  await page.click('#back-to-library-btn');
  await page.waitForSelector('#library-grid');
  await cards.filter({hasText:'Patterns of Nature'}).click();
  const chapter = page.frameLocator('#viewer iframe').first().locator('h1');
  await chapter.waitFor({state:'attached',timeout:10000});
  await page.waitForFunction(() => {
    const doc = document.querySelector('#viewer iframe')?.contentDocument;
    return doc?.body && getComputedStyle(doc.body).backgroundColor === 'rgb(23, 25, 29)';
  });
  await snap('epub');
  await page.mouse.move(30,14);
  await page.click('#back-to-library-btn');
  await page.waitForSelector('#library-grid');
  await page.click('#library-settings-btn');
  await snap('settings');
  await page.selectOption('#appearance-select','dark');
  assert.equal(await page.locator('html').getAttribute('data-appearance'),'dark');
  assert.equal(await page.locator('.reader-stage').getAttribute('data-tone'),'dark');
  await page.click('[data-ui-layout="minimal"]');
  assert.equal(await page.locator('.desk-library-tools').isVisible(),false);
  await page.click('[data-ui-layout="standard"]');
  await page.click('#settings-modal',{position:{x:3,y:3}});
  await page.click('[title="Grid view"]');
  await page.selectOption('.desk-library-tools select','reading');
  assert.ok(await cards.count() >= 1);
  await snap('dark');
  await page.click('#library-journal-btn');
  await page.waitForSelector('.jw-session');
  await snap('journal-dark');
  await page.click('#close-journal-btn');
  const phone = await browser.newPage({ userAgent:'iPhone', hasTouch:true, viewport:{width:390,height:844} });
  await phone.route('**/*', r => r.request().url().startsWith(origin) ? r.continue() : r.abort());
  await phone.goto(origin);
  await phone.waitForSelector('html[data-device="phone"]',{timeout:5000});
  assert.equal(await phone.locator('.jw-tabs').count(),0);
  assert.equal(await phone.locator('.desk-library-tools').count(),0);
  assert.deepEqual(errors,[]);
  console.log('Desktop smoke checks passed');
} finally {
  await browser?.close();
  await server.close();
}
