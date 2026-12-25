// Pasting an article: plain text, web page, Google Docs and Word copies, through the real dialog.
//   node scripts/test-paste-article.mjs         (after npm run build in web/)
// READ_BROWSER picks the browser channel (msedge by default); PASTE_SCREEN=<prefix> saves screenshots.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const long = 'Birds return to the garden every spring, and they build their nests in the trees while the flowers open below them. ';
const PLAIN = `Individual Action Plan: Cultivating Fit, Practice, and Reach

${long.repeat(3)}

1. Identifying Personal Fit and Harnessing Called Engagement

Spotting Domain-Specific Fit and Intuitive Attraction

A moment of mutual selection between the person and the domain (Walters & Gardner, 1986). Cases across domains:

* Yehudi Menuhin at age three, asking for a violin (Walters & Gardner, 1986).
* Yo-Yo Ma at age three, asking his father for a "big instrument" (Salzman, 2001).

2. Re-evaluating Practice: Tuning the Receiver through Uptake

One must distinguish between two distinct uptake routes to expertise acquisition:

1. The Explicit Route: Deliberate, effortful, goal-directed study.
2. The Implicit Route: Automatic sequence learning.

Uptake Route\tPrimary Cognitive Drivers\tPrimary Performance Outcome
Explicit Route\tWorking memory, executive control\tExplicit rule mastery
Implicit Route\tAutomatic pattern detection\tIntuitive fluency

The Reception Architecture:

* Incoming Signals: Structures enter through perceptual channels.
* Dual Processing Pathways:
  * Openness Aspect: Focuses on sensory exploration.
  * Intellect Aspect: Focuses on abstract reasoning.

Text such as <b>this</b> & *this* stays as it was typed. ${long}`;

const WEB = `<html><body><!--StartFragment--><h1 class="x" style="font-weight:700">A walk <span style="font-weight:700">in the woods</span></h1>
<p style="color:red" onclick="alert(1)">First <b>bold</b>, <i>italic</i>, <s>gone</s>, H<sub>2</sub>O and <a href="https://example.com/a?b=1">a link</a>. <a href="javascript:alert(1)">bad</a></p>
<h2>Second part</h2><ul><li>One<ul><li>Inside</li></ul></li><li>Two</li></ul><blockquote><p>Quoted</p></blockquote>
<pre><code class="language-js">const a = 1 < 2;\nrun(a);</code></pre><button>Share this</button><img src="file:///C:/x.png"><img src="https://example.com/p.png" alt="Pic">
<table><tr><th>Name</th><th>Value</th></tr><tr><td>a | b</td><td>1<br>2</td></tr></table><script>window.hacked=1</script><img src=x onerror="window.hacked=1"><p>${long}</p><!--EndFragment--></body></html>`;

const DOCS = `<meta charset='utf-8'><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:400;">Plain </span><span style="font-weight:700;">str</span><span style="font-weight:700;">ong</span><span style="font-style:italic;font-weight:400"> slanted</span></p><h2 dir="ltr"><span style="font-weight:700">Section</span></h2><ol><li dir="ltr"><p dir="ltr"><span style="font-weight:400">First</span></p></li><li><p><span>Second</span></p></li></ol></b>`;

const WORD = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p{margin:0}</style></head><body><h1>Word title<o:p></o:p></h1><p class=MsoNormal>Intro.<o:p></o:p></p>
<p class=MsoListParagraphCxSpFirst style='text-indent:-.25in;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>·<span>&nbsp;&nbsp; </span></span><![endif]>Apple<o:p></o:p></p>
<p class=MsoListParagraphCxSpMiddle style='text-indent:-.25in;mso-list:l0 level2 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>o<span>&nbsp; </span></span><![endif]>Green<o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='text-indent:-.25in;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>·<span>&nbsp; </span></span><![endif]>Pear<o:p></o:p></p><p>End.</p></body></html>`;

const server = await preview({ root: 'web', preview: { host: '127.0.0.1', port: 0 } });
const url = 'http://127.0.0.1:' + server.httpServer.address().port;
const browser = await chromium.launch(process.env.READ_BROWSER_PATH ? { executablePath: process.env.READ_BROWSER_PATH } : { channel: process.env.READ_BROWSER || 'msedge' });
const flat = s => s.replace(/\s+/g, ' ').trim();
try {
  for (const mobile of [false, true]) {
    const ctx = await browser.newContext({ isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 } });
    ctx.setDefaultTimeout(10_000);
    if (!mobile) await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url });
    await ctx.route('https://example.com/**', r => r.abort());
    const page = await ctx.newPage(), errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    const shot = async name => { if (process.env.PASTE_SCREEN) await page.screenshot({ path: `${process.env.PASTE_SCREEN}${mobile ? 'phone-' : ''}${name}.png` }); };
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const paste = (selector, { html = '', text = '' }) => page.evaluate(([selector, html, text]) => {
      const data = new DataTransfer();
      if (html) data.setData('text/html', html);
      if (text) data.setData('text/plain', text);
      document.querySelector(selector).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [selector, html, text]);
    const articles = () => page.evaluate(() => JSON.parse(localStorage['read.library'] || '[]'));
    const open = async () => {
      await page.locator('[data-library-nav=articles]').click();
      await page.locator('#articles-paste').click();
      await page.locator('#paste-dialog').waitFor();
    };
    const save = async () => {
      await page.locator('#paste-save').click();
      await page.locator('.web-article').waitFor();
      await page.locator('#paste-dialog').waitFor({ state: 'hidden' });
    };
    const back = async () => { await page.evaluate(() => document.getElementById('back-to-library-btn').click()); await page.locator('.library-main').waitFor(); };
    const shape = () => page.evaluate(() => [...document.querySelectorAll('.web-article :is(h1,h2,h3,li,th,td,strong,em)')].map(n =>
      n.tagName + ':' + (n.tagName === 'LI' ? n.firstChild.textContent : n.textContent).replace(/\s+/g, ' ').trim()));

    // Plain text: headings, lists and the table come from the shape of the text.
    await open();
    assert.ok(await page.locator('#paste-save').isDisabled());
    await paste('#paste-text', { text: PLAIN });
    assert.equal(await page.inputValue('#paste-title'), 'Individual Action Plan: Cultivating Fit, Practice, and Reach');
    await shot('paste-window');
    await save();
    let got = await shape();
    assert.deepEqual(got.filter(s => /^H/.test(s)), ['H1:Individual Action Plan: Cultivating Fit, Practice, and Reach',
      'H2:1. Identifying Personal Fit and Harnessing Called Engagement', 'H3:Spotting Domain-Specific Fit and Intuitive Attraction',
      'H2:2. Re-evaluating Practice: Tuning the Receiver through Uptake']);
    assert.equal(got.filter(s => /^T[HD]/.test(s)).length, 9);
    assert.equal(await page.locator('.web-article ol > li').count(), 2);
    assert.equal(await page.locator('.web-article ul ul > li').count(), 2);
    assert.match(flat(await page.innerText('.web-article')), /Text such as <b>this<\/b> & \*this\* stays/);
    assert.ok(await page.locator('#open-original-btn').isHidden() && await page.locator('#share-article').isHidden());
    await shot('paste-reader');
    await page.locator('.web-article table').scrollIntoViewIfNeeded();
    await shot('paste-table');
    await back();

    // The same text again is another article, and both are on the Articles page.
    await open(); await paste('#paste-text', { text: PLAIN }); await page.fill('#paste-title', 'My own title'); await save();
    assert.equal(await page.locator('.web-article h1').count(), 1);
    assert.equal(await page.innerText('.web-article h1'), 'My own title');
    await back();
    let rows = await articles();
    assert.equal(rows.length, 2);
    assert.equal(new Set(rows.map(r => r.contentKey)).size, 2);
    assert.ok(rows.every(r => r.sourceUrl.startsWith('pasted:') && r.contentKey === `url:${r.sourceUrl}`));
    await page.locator('[data-library-nav=articles]').click();
    assert.equal(await page.locator('.article-row, .article-card').count(), 2);
    await shot('articles');

    // A web page.
    await open(); await paste('#paste-text', { html: WEB, text: 'A walk in the woods' }); await save();
    const html = await page.locator('.web-article').innerHTML();
    for (const part of [/<strong>bold<\/strong>/, /<em>italic<\/em>/, /<del>gone<\/del>/, /H<sub>2<\/sub>O/, /href="https:\/\/example\.com\/a\?b=1"/, /<blockquote/, /p\.png/]) assert.match(html, part);
    assert.doesNotMatch(html, /javascript:|Share this|file:|onerror|onclick/);
    assert.equal(await page.evaluate(() => window.hacked), undefined);
    assert.match(await page.innerText('.web-article pre'), /const a = 1 < 2;\s*run\(a\);/);
    assert.deepEqual((await shape()).filter(s => /^T/.test(s)), ['TH:Name', 'TH:Value', 'TD:a | b', 'TD:12']);
    assert.equal(await page.locator('.web-article ul ul li').innerText(), 'Inside');
    await back();

    // Google Docs and Word.
    await open(); await paste('#paste-text', { html: DOCS, text: 'x' }); await page.fill('#paste-title', 'From Docs'); await save();
    got = await shape();
    assert.ok(got.includes('STRONG:strong') && got.includes('EM:slanted') && got.includes('H2:Section'), String(got));
    assert.equal(got.filter(s => s.startsWith('STRONG')).length, 1);
    assert.equal(await page.locator('.web-article ol > li').count(), 2);
    await back();
    await open(); await paste('#paste-text', { html: WORD, text: 'x' }); await save();
    got = await shape();
    assert.deepEqual(got.filter(s => s.startsWith('LI')), ['LI:Apple', 'LI:Green', 'LI:Pear']);
    assert.equal(await page.locator('.web-article ul ul li').innerText(), 'Green');
    await back();

    // Markdown, two pastes in one article, and pasting on the page itself.
    await paste('body', { text: `# From notes\n\n${long.repeat(3)}\n\n- **one**\n- two` });
    await page.locator('#paste-dialog').waitFor();
    assert.equal(await page.inputValue('#paste-title'), 'From notes');
    await page.locator('#paste-text').press('Control+End');
    await paste('#paste-text', { text: 'And a second part that was copied later.' });
    await save();
    assert.match(flat(await page.innerText('.web-article')), /And a second part that was copied later\./);
    assert.equal(await page.locator('.web-article li strong').innerText(), 'one');
    await back();
    await paste('body', { text: 'https://example.com/just-a-link' });
    assert.ok(await page.locator('#paste-dialog').isHidden());

    // The button, with the real clipboard.
    if (!mobile) {
      await page.evaluate(async html => navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob(['A walk'], { type: 'text/plain' }) })]), WEB);
      await open(); await page.locator('#paste-read').click();
      await page.locator('#paste-text h2').waitFor();
      assert.equal(await page.inputValue('#paste-title'), 'A walk in the woods');
      await page.locator('#paste-cancel').click();
    }
    // Everything is still there after a reload, and opens.
    const count = (await articles()).length;
    assert.equal(count, 6);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-library-nav=articles]').click();
    await page.getByRole('button', { name: /My own title/ }).first().click();
    await page.locator('.web-article h1').waitFor();
    assert.ok(await page.evaluate(() => { const d = document.documentElement; return d.scrollWidth <= d.clientWidth + 1; }));
    assert.deepEqual(errors, []);
    console.log(mobile ? 'Phone passed' : 'Desktop passed');
    await ctx.close();
  }
} finally { await browser.close(); await new Promise(done => server.httpServer.close(done)); }
