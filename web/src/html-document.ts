import DOMPurify from 'dompurify';
import { strToU8, zipSync, type Zippable } from 'fflate';

/** HTML documents run in an isolated frame. This keeps page scripts away from
 * the reader's origin, storage, and application UI while still allowing local
 * inline interactions and the document's math renderer. */
export type HtmlDocumentMode = 'interactive' | 'reading';

const snapshotBridge = `<script>
(() => {
  const send = () => {
    try { parent.postMessage({ type: 'read-html-snapshot', title: document.title || '', html: document.body?.innerHTML || '' }, '*'); }
    catch (_) {}
  };
  let timer = 0;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(send, 180); };
  addEventListener('input', schedule, true);
  addEventListener('change', schedule, true);
  addEventListener('click', schedule, true);
  addEventListener('load', () => setTimeout(send, 900), { once: true });
  setTimeout(send, 5000);
})();
</script>`;

export function sandboxedHtmlDocument(source: string): string {
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'unsafe-inline' https://cdnjs.cloudflare.com https://fonts.googleapis.com; font-src https://cdnjs.cloudflare.com https://fonts.gstatic.com data:; img-src data: blob:; media-src data: blob:; connect-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">`;
  const withPolicy = /<head\b[^>]*>/i.test(source)
    ? source.replace(/<head\b[^>]*>/i, match => `${match}${policy}`)
    : `<!doctype html><html><head>${policy}</head><body>${source}</body></html>`;
  return /<\/body\s*>/i.test(withPolicy)
    ? withPolicy.replace(/<\/body\s*>/i, `${snapshotBridge}</body>`)
    : `${withPolicy}${snapshotBridge}`;
}

/** Strip active and remotely-loaded content before placing a snapshot in Read. */
export function sanitizeHtmlSnapshot(source: string): string {
  // Some lesson engines copy a rendered fragment through an HTML text node
  // before the sandbox bridge reads body.innerHTML. In that case the bridge
  // sends an entity-escaped document (`&lt;span...`) and assigning the
  // sanitized result to the reader would show the markup as visible text.
  // Decode one layer only when the entire fragment is text and that text is
  // itself a substantial HTML document; preserve intentionally escaped code
  // samples in otherwise normal documents.
  const parsedSource = new DOMParser().parseFromString(source, 'text/html');
  if (parsedSource.body.querySelector('*') === null && /&lt;\/?(?:div|p|span|h[1-6]|math|section|article)\b/i.test(source)) {
    const decoded = parsedSource.body.textContent || '';
    const parsedDecoded = new DOMParser().parseFromString(decoded, 'text/html');
    if (parsedDecoded.body.querySelectorAll('*').length >= 3) source = decoded;
  }
  const clean = DOMPurify.sanitize(source, {
    USE_PROFILES: { html: true, svg: true, mathMl: true },
    FORBID_TAGS: ['script', 'style', 'link', 'meta', 'base', 'form', 'input', 'button', 'select', 'textarea', 'iframe', 'object', 'embed', 'audio', 'video'],
    FORBID_ATTR: ['src', 'srcset', 'onload', 'onclick', 'onerror', 'onmouseover'],
  });
  const template = document.createElement('template');
  template.innerHTML = clean;
  template.content.querySelectorAll<HTMLElement>('*').forEach(node => {
    for (const attr of [...node.attributes]) {
      if (/^on/i.test(attr.name) || /^(href|xlink:href)$/i.test(attr.name) && !attr.value.startsWith('#')) {
        node.removeAttribute(attr.name);
      }
      // KaTeX's generated layout relies on small inline dimensions. Keep
      // those inside math only; remove page-authored layout styles elsewhere.
      if (attr.name.toLowerCase() === 'style' && !node.closest('.katex')) node.removeAttribute(attr.name);
      if (node instanceof HTMLInputElement || node instanceof HTMLButtonElement || node instanceof HTMLSelectElement || node instanceof HTMLTextAreaElement) {
        (node as HTMLInputElement).disabled = true;
      }
    }
  });
  return template.innerHTML;
}

const xmlText = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/** Make a static, offline EPUB counterpart for KOReader and synced devices.
 * Scripts, forms, remote resources, and active links are removed. Inline
 * diagrams and math markup that was present in the saved file are retained. */
export function htmlDocumentToEpub(source: string, title: string, author: string): Uint8Array {
  const parsed = new DOMParser().parseFromString(source, 'text/html');
  const clean = DOMPurify.sanitize(parsed.body.innerHTML, {
    USE_PROFILES: { html: true, svg: true, mathMl: true },
    FORBID_TAGS: ['script', 'link', 'meta', 'base', 'form', 'input', 'button', 'select', 'textarea', 'iframe', 'object', 'embed', 'audio', 'video'],
    FORBID_ATTR: ['srcset', 'onload', 'onclick', 'onerror', 'onmouseover'],
  });
  const doc = new DOMParser().parseFromString(`<body>${clean}</body>`, 'text/html');
  doc.body.querySelectorAll<HTMLElement>('a').forEach(a => {
    const href = a.getAttribute('href') || '';
    if (href && !href.startsWith('#')) a.removeAttribute('href');
  });
  doc.body.querySelectorAll<HTMLImageElement>('img').forEach(img => {
    // Remote images cannot travel with the EPUB. Keep useful captions in their place.
    if (img.getAttribute('src') && !img.getAttribute('src')!.startsWith('data:image/')) {
      const alt = doc.createTextNode(img.alt ? `[Image: ${img.alt}]` : '');
      img.replaceWith(alt);
    }
  });
  const headings = [...doc.body.querySelectorAll<HTMLElement>('h1,h2,h3,h4')];
  const nav = headings.map((h, i) => {
    const id = `read-section-${i + 1}`;
    h.id = id;
    return `<li><a href="chapter.xhtml#${id}">${xmlText(h.textContent?.trim() || `Section ${i + 1}`)}</a></li>`;
  }).join('');
  const safeTitle = xmlText(title || 'HTML document');
  const safeAuthor = xmlText(author || 'Read');
  const modified = '2020-01-01T12:00:00Z';
  const header = '<?xml version="1.0" encoding="UTF-8"?>';
  const xhtml = `${header}<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${safeTitle}</title><style>body{font-family:serif;line-height:1.55;margin:5%;}img,svg{max-width:100%;height:auto;}pre{white-space:pre-wrap;overflow-wrap:anywhere;}h1,h2,h3,h4{break-after:avoid-page;}table{max-width:100%;border-collapse:collapse;}td,th{padding:.3em;border:1px solid #888;}</style></head><body>${doc.body.innerHTML}</body></html>`;
  const navigation = `${header}<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><h1>${safeTitle}</h1><ol>${nav || `<li><a href="chapter.xhtml">${safeTitle}</a></li>`}</ol></nav></body></html>`;
  const stableId = encodeURIComponent(title || 'html-document').slice(0, 120);
  const opf = `${header}<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:read:html:${stableId}</dc:identifier><dc:title>${safeTitle}</dc:title><dc:creator>${safeAuthor}</dc:creator><dc:language>en</dc:language><meta property="dcterms:modified">${modified}</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>`;
  const files: Zippable = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(`${header}<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`),
    'book.opf': strToU8(opf),
    'nav.xhtml': strToU8(navigation),
    'chapter.xhtml': strToU8(xhtml),
  };
  return zipSync(files, { level: 4, mtime: new Date(modified) });
}
