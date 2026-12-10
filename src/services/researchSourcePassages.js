import { publicCitationUrl } from './referenceMedia.js';
import { hasMatchingPublisher, normalizeSearchValue } from './searchRelevance.js';
import { cleanSearchEvidenceText, crawlSearchResults } from './webSearch.js';

function passageFor(page, request) {
  const summary = cleanSearchEvidenceText(page.summary, 340);
  const content = cleanSearchEvidenceText(page.content, 24_000);
  if (!content || summary.startsWith(content)) return summary;
  const terms = [...new Set(normalizeSearchValue(request).split(' ')
    .filter(word => word.length >= 4 && !/^(?:these|those|this|that|from|based|findings|sources|about|please|tell|what|company|their)$/.test(word))
    .map(word => word.slice(0, 5)))].slice(0, 24);
  const sentences = content.match(/[^.!?。！？।]+[.!?。！？।]*/gu) || [];
  let best = '', bestScore = 0;
  for (const sentence of sentences) {
    const words = normalizeSearchValue(sentence).split(' ');
    const score = terms.filter(term => words.some(word => word.startsWith(term))).length;
    if (score > bestScore) { best = sentence.trim(); bestScore = score; }
  }
  const passage = (best || content).slice(0, 1000).trim();
  if (summary.includes(passage)) return summary;
  if (passage.startsWith(summary)) return passage;
  return [summary, passage].filter(Boolean).join(' ');
}

// Older galleries saved only titles and links. Read at most two of the
// original public articles. Only their URLs leave the chat in this request.
export async function hydrateResearchSources(research, { request = '', signal, crawl = crawlSearchResults } = {}) {
  if (!research || research.only || research.sources.some(source => source.snippet && source.snippet !== source.title)) return research;
  const candidates = research.sources.filter(source => source.fromGallery && publicCitationUrl(source.url));
  const publisher = candidates.find(source =>
    hasMatchingPublisher([source], research.query) || hasMatchingPublisher([source], source.title));
  const selected = [...new Set([publisher, ...candidates].filter(Boolean))].slice(0, 2);
  if (!selected.length) return research;

  const timeout = AbortSignal.timeout(6000);
  let pages;
  try {
    pages = await crawl(selected.map(source => ({ url: source.url })), signal ? AbortSignal.any([signal, timeout]) : timeout);
  } catch {
    signal?.throwIfAborted();
    return research;
  }
  signal?.throwIfAborted();
  const passages = new Map();
  for (const page of pages) {
    const url = publicCitationUrl(page?.url);
    if (page?.accessStatus !== 'ok' || !selected.some(source => publicCitationUrl(source.url) === url)) continue;
    const snippet = passageFor(page, request);
    if (snippet) passages.set(url, snippet);
  }
  if (!passages.size) return research;
  return { ...research, sources: research.sources.map(source => {
    const snippet = passages.get(publicCitationUrl(source.url));
    return snippet ? { ...source, snippet } : source;
  }) };
}
