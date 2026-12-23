export type ArticleLink = { url: string; action: 'read' | 'save' | 'listen' };

// The outer query belongs to the source. Never decode a raw URL's escaped
// path delimiters. Accept a fully encoded URL and HTTPS shorthand too.
export function articleLink(page: URL): ArticleLink | null {
  const route = /^\/(?:(save|listen|read)\/)?(.*)$/i.exec(page.pathname);
  if (!route) return null;
  const action = (route[1]?.toLowerCase() || 'read') as ArticleLink['action'];
  let raw = route[2];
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
    source = new URL((/^[a-z][\w+.-]*:/i.test(raw) ? raw : 'https://' + raw) + page.search);
  } catch { throw invalid; }
  if (!/^https?:$/.test(source.protocol) || source.username || source.password ||
      !source.hostname.includes('.') || source.hostname === page.hostname ||
      source.hostname.endsWith('.local') || /^[\d.]+$/.test(source.hostname)) throw invalid;
  source.hash = '';
  return { url: source.href, action };
}
