// Fetch RSS/Atom through Read's server: feeds generally do not enable CORS.
// The server applies the same public-host and redirect checks as article import.
export async function fetchNewsFeedXml(url: string, token?: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`/api/feed?url=${encodeURIComponent(url)}`, {
      headers: { 'X-Read-Client': '1', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      redirect: 'error', cache: 'no-store',
    });
  } catch {
    throw new Error("Couldn't reach the Read server.");
  }
  if (res.status === 404) throw new Error('Feed fetching needs the Read web server.');
  if (!res.ok) throw new Error((await res.text().catch(() => '')) || `HTTP ${res.status}`);
  return res.text();
}
