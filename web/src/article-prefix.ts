export type ArticleLink = { url: string; action: 'read' | 'save' | 'listen' | 'summary' | 'map' };

// Android apps often send the link inside text instead of the URL field.
// Keep the source in the fragment for links we generate ourselves.
export function shareUrl(source: string): string {
  return location.origin + '/share#url=' + encodeURIComponent(source);
}

export function bookmarklet(): string {
  const destination = JSON.stringify(shareUrl(''));
  const script = "(()=>{const u=new URL(location.href);if(!/^https?:$/.test(u.protocol)||u.username||u.password)return;u.hash='';window.open(" +
    destination + "+encodeURIComponent(u.href),'_blank','noopener,noreferrer')})()";
  return 'javascript:' + encodeURIComponent(script);
}

function sharedSource(page: URL): string {
  const fields = page.hash.startsWith('#url=') ? new URLSearchParams(page.hash.slice(1)) : page.searchParams;
  const direct = fields.get('url')?.trim();
  const text = fields.get('text') || fields.get('title') || '';
  const links = text.match(/https?:\/\/[^\s<>"“”]+/gi) || [];
  if (!direct && links.length > 1) throw Error('Share one article link at a time.');
  const source = direct || links[0] || '';
  if (!/^https?:\/\//i.test(source)) throw Error('Share a public article URL from your browser.');
  return source;
}

// The outer query belongs to the source. Never decode a raw URL's escaped
// path delimiters. Accept a fully encoded URL and HTTPS shorthand too.
export function articleLink(page: URL): ArticleLink | null {
  const shared = page.pathname === '/share';
  const route = /^\/(?:(save|listen|read|summary|map)\/)?(.*)$/i.exec(page.pathname);
  if (!route) return null;
  const action = (route[1]?.toLowerCase() || 'read') as ArticleLink['action'];
  let raw = shared ? sharedSource(page) : route[2];
  if (!route[1] && !/^(?:https?[:%]|(?:[\w-]+\.)+[a-z]{2,}(?:\/|$))/i.test(raw)) return null;
  if (/^(?:manifest\.webmanifest|sw\.js|icon\.png|favicon\.ico|robots\.txt|index\.html|apple-touch-icon\.png)$/i.test(raw)) return null;
  const invalid = new Error('Use a public HTTP or HTTPS article link without credentials.');
  if (/^https?%3a/i.test(raw)) {
    try { raw = decodeURIComponent(raw); } catch { throw invalid; }
  }
  if (!raw || /[\\\s]/.test(raw) || raw.startsWith('/')) throw invalid;
  raw = raw.replace(/^(https?):\/(?!\/)/i, '$1://');
  let source: URL;
  try {
    source = new URL((/^[a-z][\w+.-]*:/i.test(raw) ? raw : 'https://' + raw) + (shared ? '' : page.search));
  } catch { throw invalid; }
  if (!/^https?:$/.test(source.protocol) || source.username || source.password ||
      !source.hostname.includes('.') || source.hostname === page.hostname ||
      source.hostname.endsWith('.local') || /^[\d.]+$/.test(source.hostname)) throw invalid;
  source.hash = '';
  return { url: source.href, action };
}
