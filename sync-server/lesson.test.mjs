// Lessons (docs/lessons.md): the e-reader version, and equations in words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { lessonToEpub } from './lesson-epub.mjs';
import { splitMath, spokenTex } from './lesson-math.mjs';

const make = async html => {
  const parts = unzipSync(await lessonToEpub({ id: 'x', html, fetchImage: async () => null }));
  return { parts, text: strFromU8(parts['OEBPS/text.xhtml']) };
};

test('the sample lesson: equations, answers at the end, steps shown, the still picture kept', async () => {
  const { parts, text } = await make(fs.readFileSync(new URL('../docs/sample-lesson.html', import.meta.url), 'utf8'));
  assert.equal((text.match(/<math/g) || []).length, 18);
  assert.doesNotMatch(text, /annotation|\\norm|<script|<input|double-struck/);
  assert.match(text, /ℝ/);
  assert.match(text, /\$5 or \$6/);
  const at = text.indexOf('>Answers<');
  assert.ok(text.indexOf('B is right.') > at && text.indexOf('so it stays between') > at);
  for (const n of [1, 2]) for (const id of ['ask', 'answer']) {
    assert.ok(text.includes(`id="${id}-${n}"`) && text.includes(`href="#${id}-${n}"`));
  }
  assert.match(text, /The product is/);
  assert.match(text, /<img src="images\/drawing-1\.svg"/);
  const svg = strFromU8(parts['OEBPS/images/drawing-1.svg']);
  assert.match(svg, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /viewBox/);
});

test('nothing active or outside gets into the file', async () => {
  const { parts, text } = await make(`<p onclick="x()">a<script>bad()</script></p><svg onload="x()" viewBox="0 0 9 9"><script>bad()</script>
    <use href="https://evil.test/#a"/><rect fill="url(https://evil.test/)" width="5" height="5"/><foreignObject><p>no</p></foreignObject></svg>
    <math><mi onclick="x()">x</mi><script>bad()</script></math><p>\\(\\href{javascript:bad()}{x}\\)</p>`);
  const all = text.replace(/<code>.*?<\/code>/g, '') + strFromU8(parts['OEBPS/images/drawing-1.svg']);
  assert.doesNotMatch(all, /bad\(|onclick|onload|evil|foreignObject|javascript/);
});

test('an equation that can not be read is shown as written; a figure without a picture says so', async () => {
  const { text } = await make('<p>\\(\\nosuchthing{a}\\)</p><figure class="live"><script>1</script></figure>');
  assert.match(text, /<code>\\nosuchthing\{a\}<\/code>/);
  assert.match(text, /Open the lesson in Read on the web/);
});

test('equations in words', () => {
  assert.equal(spokenTex('a^2+b^2=c^2'), 'a squared plus b squared equals c squared');
  assert.equal(spokenTex('\\sum_{i=1}^{n} x_i \\le 3.14'), 'the sum over i equals 1 up to n x sub i is at most 3.14');
  assert.equal(spokenTex('\\frac{1}{\\sqrt{2}}'), '1 over the square root of 2');
  for (const odd of ['{', '\\', '^', '\\frac', '}}', '\\sqrt[', '_{']) assert.equal(typeof spokenTex(odd), 'string');
  assert.deepEqual(splitMath('$5 \\(x\\)').map(p => p.tex ?? p.text), ['$5 ', 'x']);
});
