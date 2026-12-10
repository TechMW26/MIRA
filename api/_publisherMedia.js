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

// Only follow links actually published on the selected site. A newsroom or
// product gallery often carries coverage that never appears in the first SERP.
function publisherSections(html, source) {
  const links = new Map();
  const stories = new Map();
  const markup = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const origin = new URL(source).origin;
  const press = /\b(?:news|press|media)\b/i.test(new URL(source).pathname);
  for (const match of markup.matchAll(/<a\b[^>]*?\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi)) {
    const resolved = publicMediaUrl(match[1], source);
    if (!resolved) continue;
    const parsed = new URL(resolved);
    parsed.hash = '';
    const url = parsed.href;
    if (url === source) continue;
    const title = match[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (new URL(url).origin !== origin) {
      if (press && /^(?:read more|read (?:the )?(?:full )?(?:story|article)|view coverage)$/i.test(title)) {
        const before = markup.slice(Math.max(0, match.index - 1500), match.index);
        const headline = [...before.matchAll(/<h[2-4]\b[^>]*>([^<]{4,230})<\/h[2-4]>/gi)].at(-1)?.[1];
        if (headline) stories.set(url, { url, title: headline, source: url, type: 'news' });
      }
      continue;
    }
    if (!title || title.length > 120) continue;
    const path = new URL(url).pathname;
    const priority = /\b(?:press|news|media|gallery|photos?|videos?|team|people|leadership|founders?)\b/i.test(path) ? 2
      : /\b(?:technology|research|solutions?|case-studies|products?|about|how-it-works)\b/i.test(path) ? 1 : 0;
    if (priority) links.set(url, { url, title, priority });
  }
  return { sections: [...links.values()].sort((a, b) => b.priority - a.priority).slice(0, 5), stories: [...stories.values()] };
}

export async function fetchPublisherMedia(page, anchor = '', signal, discover = false) {
  try {
    const deadline = AbortSignal.timeout(3500);
    const response = await fetchPublicUrl(page.url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MIRA-ResearchCrawler/1.0)', Accept: 'text/html,application/xhtml+xml' },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (response.ok && /(?:text\/html|application\/xhtml\+xml)/i.test(response.headers.get('content-type') || '')) {
      const html = await readLimitedText(response, 500000);
      const source = response.url || page.url;
      const media = extractPublisherMedia(html, { ...page, url: source }, anchor);
      if (!discover) return media;
      const title = html.match(/<title\b[^>]*>([^<]{1,250})<\/title>/i)?.[1]?.trim() || page.title;
      return { ...media, ...publisherSections(html, source), article: { url: source, title, type: 'article' } };
    }
    await response.body?.cancel().catch(() => {});
  } catch {
    signal?.throwIfAborted();
  }
  return { images: [], videos: [] };
}
