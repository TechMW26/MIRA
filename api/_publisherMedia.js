import { extractPublisherMedia, publicMediaUrl } from '../src/services/publisherMedia.js';
import { hasMatchingPublisher, selectDefinitionEvidence } from '../src/services/searchRelevance.js';
import { fetchPublicUrl, readLimitedText } from './_publicUrl.js';

// Preserve ranked source order. For a definition with an exact publisher
// domain, look there for the product instead of mixing unrelated namesakes.
export function selectPublisherPages(results = [], definition = '') {
  const candidates = results.filter(result => publicMediaUrl(result.url));
  let pages = definition ? selectDefinitionEvidence(candidates, definition) : candidates;
  const publisher = definition && pages.find(page => hasMatchingPublisher([page], definition));
  const entityHost = publisher ? new URL(publisher.url).hostname.replace(/^www\./, '') : '';
  if (publisher) {
    const homepage = new URL('/', publisher.url).href;
    const firstPage = pages.find(page => new URL(page.url).href === homepage);
    pages = [firstPage || { url: homepage, title: definition }, ...pages];
  }
  const seen = new Set();
  pages = pages.filter(page => {
    const url = publicMediaUrl(page.url);
    if (seen.has(url)) return false;
    seen.add(url);
    return true;
  }).slice(0, 3);
  return { pages, entityHost };
}

export async function fetchPublisherMedia(page, anchor = '', signal) {
  try {
    const deadline = AbortSignal.timeout(3500);
    const response = await fetchPublicUrl(page.url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MIRA-ResearchCrawler/1.0)', Accept: 'text/html,application/xhtml+xml' },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (response.ok && /(?:text\/html|application\/xhtml\+xml)/i.test(response.headers.get('content-type') || '')) {
      const html = await readLimitedText(response, 500000);
      return extractPublisherMedia(html, { ...page, url: response.url || page.url }, anchor);
    }
    await response.body?.cancel().catch(() => {});
  } catch {
    signal?.throwIfAborted();
  }
  return { images: [], videos: [] };
}
