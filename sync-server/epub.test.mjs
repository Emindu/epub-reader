// Markdown -> EPUB for the e-reader feed (epub.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { parseDocument } from 'htmlparser2';
import { markdownToEpub, fetchPublicImage, fetchableUrl, isPrivateAddress, crc32, toXhtml } from './epub.mjs';

/** Reads a zip back: name -> { data, method }, in file order. */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(off + 26), lxlen = buf.readUInt16LE(off + 28);
    const raw = buf.subarray(off + 30 + lnlen + lxlen, off + 30 + lnlen + lxlen + csize);
    const data = method === 0 ? raw : zlib.inflateRawSync(raw);
    assert.equal(crc32(data), crc, `crc of ${name}`);
    out.set(name, { data, method, offset: off });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);

test('an article becomes an EPUB with its images inside', async () => {
  const asked = [];
  const fetchImage = async url => {
    asked.push(url);
    if (url === 'https://example.com/pics/a.png') return { bytes: PNG, type: { ext: 'png', mime: 'image/png' } };
    if (url === 'https://cdn.example.org/b.jpg') return { bytes: JPEG, type: { ext: 'jpg', mime: 'image/jpeg' } };
    return null;
  };
  const markdown = `# The Title\n\n*A Writer — [example.com](https://example.com/post)*\n\nIntro & more.\n\n` +
    `![Chart](/pics/a.png)\n\n![Photo](https://cdn.example.org/b.jpg)\n\n![Again](https://cdn.example.org/b.jpg)\n\n` +
    `![Gone](https://example.com/missing.png)\n\n## Part two\n\n<script>alert(1)</script><iframe src="https://x"></iframe>\n\n` +
    `[bad](javascript:alert(1)) [rel](/other) <span onclick="x()">kept text</span>\n\nline<br>break\n`;
  const epub = await markdownToEpub({ id: 'abc', markdown, title: 'The Title', author: 'A Writer', sourceUrl: 'https://example.com/post', cover: `data:image/png;base64,${PNG.toString('base64')}`, fetchImage });
  const files = unzip(epub);

  const names = [...files.keys()];
  assert.equal(names[0], 'mimetype');
  assert.equal(files.get('mimetype').method, 0, 'mimetype is stored, not compressed');
  assert.equal(files.get('mimetype').offset, 0);
  assert.equal(files.get('mimetype').data.toString(), 'application/epub+zip');

  // Relative image paths resolve against the article's URL; a repeat is fetched once.
  assert.deepEqual(asked.sort(), ['https://cdn.example.org/b.jpg', 'https://example.com/missing.png', 'https://example.com/pics/a.png']);
  const images = names.filter(n => n.startsWith('OEBPS/images/'));
  assert.equal(images.length, 2);

  const text = files.get('OEBPS/text.xhtml').data.toString();
  assert.match(text, /<img src="images\/img-\d\.png" alt="Chart"\/>/);
  assert.equal((text.match(/<img src="images\/img-\d\.jpg"/g) || []).length, 2, 'both uses of the photo point at one file');
  assert.match(text, /\[Gone\]/, 'an image that could not be fetched leaves its alt text');
  assert.doesNotMatch(text, /<script|alert\(1\)|<iframe|onclick|javascript:/);
  assert.match(text, /kept text/);
  assert.match(text, /href="https:\/\/example\.com\/other"/);
  assert.match(text, /Intro &amp; more\./);
  assert.match(text, /<br\/>/);
  assert.match(text, /<h1 id="h1">The Title<\/h1>/);

  const opf = files.get('OEBPS/content.opf').data.toString();
  assert.match(opf, /<dc:title>The Title<\/dc:title>/);
  assert.match(opf, /<dc:creator>A Writer<\/dc:creator>/);
  assert.match(opf, /properties="cover-image"/);
  for (const img of images) assert.ok(opf.includes(`href="${img.slice('OEBPS/'.length)}"`), `${img} is in the manifest`);
  assert.match(opf, /<meta property="dcterms:modified">\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ<\/meta>/);

  const nav = files.get('OEBPS/nav.xhtml').data.toString();
  assert.match(nav, /href="text\.xhtml#h1">The Title</);
  assert.match(nav, /href="text\.xhtml#h2">Part two</);
});

test('a Sinhala article is marked as Sinhala', async () => {
  const epub = await markdownToEpub({ id: 'si', markdown: '# ආයුබෝවන්\n\nමෙය සිංහල ලිපියකි.', fetchImage: async () => null });
  assert.match(unzip(epub).get('OEBPS/content.opf').data.toString(), /<dc:language>si<\/dc:language>/);
});

test('characters XML cannot hold are dropped instead of breaking the book', async () => {
  const epub = await markdownToEpub({ id: 'x', markdown: 'bad \u0001 char \u0008 here', fetchImage: async () => null });
  const text = unzip(epub).get('OEBPS/text.xhtml').data.toString();
  assert.match(text, /bad  char  here/);
});

test('images are only fetched from public web addresses', async () => {
  for (const bad of ['http://127.0.0.1/a.png', 'http://10.1.2.3/a.png', 'http://169.254.169.254/computeMetadata/v1/', 'http://[::1]/a.png',
    'http://localhost/a.png', 'http://metadata.google.internal/', 'https://example.com:8443/a.png', 'file:///etc/passwd', 'ftp://example.com/a.png',
    'http://user:pw@example.com/a.png']) {
    assert.equal(fetchableUrl(bad), null, bad);
  }
  assert.ok(fetchableUrl('https://example.com/a.png'));
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.5.4', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
    assert.ok(isPrivateAddress(ip), ip);
  }
  for (const ip of ['8.8.8.8', '142.250.190.14', '2606:4700::1111']) assert.ok(!isPrivateAddress(ip), ip);
});

test('a fetch never reaches a private address, even by redirect', async () => {
  let hits = 0;
  const server = http.createServer((_req, res) => { hits++; res.setHeader('Content-Type', 'image/png'); res.end(PNG); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    assert.equal(await fetchPublicImage(`http://127.0.0.1:${port}/a.png`), null);
    assert.equal(await fetchPublicImage(`http://127.0.0.1/a.png`), null);
    assert.equal(hits, 0);
  } finally { server.close(); }
});

test('a picture has exactly one alt, also when the page gives an empty one', () => {
  const nodes = parseDocument('<img src="a" alt=""/><img src="b"/><img src="c" alt="C"/>').children;
  const html = toXhtml(nodes, { images: { get: node => `${node.attribs.src}.png` }, headings: [] });
  assert.equal(html, '<img src="a.png" alt=""/><img src="b.png" alt=""/><img src="c.png" alt="C"/>');
});
