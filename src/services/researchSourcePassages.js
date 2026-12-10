import { publicCitationUrl } from './referenceMedia.js';
import { hasMatchingPublisher, normalizeSearchValue } from './searchRelevance.js';
import { cleanSearchEvidenceText, crawlSearchResults } from './webSearch.js';

const attributionTopics = [
  { request: /\b(?:founders?|founding|founded|origins?|who (?:started|established))\b/i, role: /\b(?:co[- ]?)?(?:founders?|founded|established|started)\b/i },
  { request: /\b(?:inventors?|invented|creators?|who created)\b/i, role: /\b(?:co[- ]?)?(?:inventors?|invented|creators?|created)\b/i },
  { request: /\b(?:authors?|authored|who wrote)\b/i, role: /\b(?:co[- ]?)?(?:authors?|authored|written|wrote)\b/i },
];

function attributionScore(sentence, topic) {
  const mention = topic?.role.exec(sentence);
  if (!mention) return 0;
  const after = sentence.slice(mention.index + mention[0].length);
  const before = sentence.slice(0, mention.index);
  // "Founded in 2008" provides a date. Prefer a passage that actually
  // attributes the work, e.g. "founded in 2008 by …" or "… co-founded".
  const namesRole = /(?:ers?|ors?)$/i.test(mention[0]);
  const namedAfter = (namesRole && /^(?:\s+(?:is|are|was|were|include)|\s*[:,–—])?\s+\p{Lu}[\p{L}\p{M}'’-]+\s+\p{Lu}/u.test(after))
    || /^[^.!?。！？]{0,120}?\bby\s+\p{Lu}[\p{L}\p{M}'’-]+/u.test(after);
  const namedBefore = namesRole
    ? /\p{Lu}[\p{L}\p{M}'’-]+\s+\p{Lu}[\p{L}\p{M}'’-]+,\s*(?:the |a )?$/u.test(before)
    : /\p{Lu}[\p{L}\p{M}'’-]+\s+\p{Lu}[\p{L}\p{M}'’-]+\s+$/u.test(before);
  return namedAfter || namedBefore ? 2 : 1;
}

function passageFor(page, request, topic) {
  const rawSummary = cleanSearchEvidenceText(page.summary, 340);
  const summary = /\bskip to (?:main )?content\b|(?:\s\*\s.*){3}/i.test(rawSummary) ? '' : rawSummary;
  const content = cleanSearchEvidenceText(page.content, 24_000);
  if (/\berror 404\b|\bthe page you (?:are|were) looking for (?:could not be found|does not exist)\b/i.test(content.slice(0, 800))) return '';
  if (!content || summary.startsWith(content)) return summary;
  const terms = [...new Set(normalizeSearchValue(request).split(' ')
    .filter(word => word.length >= 4 && !/^(?:these|those|this|that|from|based|findings|sources|about|please|tell|what|company|their)$/.test(word))
    .map(word => word.slice(0, 5)))].slice(0, 24);
  const sentences = content.match(/[^.!?。！？।]+[.!?。！？।]*/gu) || [];
  let best = '', bestScore = 0;
  for (const sentence of sentences) {
    const words = normalizeSearchValue(sentence).split(' ');
    const score = topic ? attributionScore(sentence, topic)
      : terms.filter(term => words.some(word => word.startsWith(term))).length;
    if (score > bestScore) { best = sentence.trim(); bestScore = score; }
  }
  // Without an explicit credit, a leadership section still gives the model
  // useful context. Keep its heading with its contents so roles stay intact.
  const leadership = topic && !bestScore
    ? /(?:^|\s)#{1,4}\s+(?:(?:our|the|meet the)\s+)?(?:leadership|leaders|leading|directors|management|team)\b/i.exec(content) : null;
  const selected = best || (leadership ? content.slice(leadership.index).trim().split(/\s+#{1,4}\s+/)[0] : content);
  const mention = topic?.role.exec(selected);
  const start = selected.length > 1000 && mention ? Math.max(0, mention.index - 200) : 0;
  const passage = selected.slice(start, start + 1000).trim();
  const overview = summary || (leadership && sentences.find(sentence => sentence.length <= 600
    && /\b(?:our (?:journey|story) (?:began|begins|started)|headquartered in|began (?:in|as)|is (?:a|an) (?:group|business|company|conglomerate))\b/i.test(sentence))) || '';
  if (overview.includes(passage)) return overview;
  if (passage.startsWith(overview)) return passage;
  return [overview.trim(), passage].filter(Boolean).join(' ');
}

function sourcePriority(source, query, topic) {
  const path = normalizeSearchValue(new URL(source.url).pathname);
  const details = `${source.title} ${path}`;
  const publisher = hasMatchingPublisher([source], query) || hasMatchingPublisher([source], source.title);
  if (!topic) return Number(publisher);
  let score = publisher ? 3 : 0;
  if (topic.role.test(details)) score += 5;
  if (/\b(?:history|story|profiles?|interview|background|origins?|press releases?|about us)\b/i.test(details)) score += 2;
  if (/\b(?:jobs?|reviews?|careers?|vacanc(?:y|ies)|complaints?)\b/i.test(details)) score -= 3;
  return score;
}

// Read only previously cited public pages. Neither the follow-up text nor
// the rest of the conversation belongs in the outbound crawl request.
export async function hydrateResearchSources(research, { request = '', signal, crawl = crawlSearchResults } = {}) {
  signal?.throwIfAborted();
  if (!research || research.only) return research;
  const topic = attributionTopics.find(item => item.request.test(request));
  const excerpts = research.sources.filter(source => source.snippet && source.snippet !== source.title);
  if (excerpts.some(source => !topic || attributionScore(source.snippet, topic) === 2)) return research;
  const candidates = research.sources.filter(source => source.fromGallery && publicCitationUrl(source.url));
  const selected = candidates.map(source => ({ source, score: sourcePriority(source, research.query, topic) }))
    .sort((a, b) => b.score - a.score).slice(0, 2).map(item => item.source);
  if (!selected.length) return research;

  // Each request has its own result. A slow or blocked directory must not
  // discard an earlier publisher response when the reader times out.
  const stopWaiting = new AbortController();
  const deadlines = [stopWaiting.signal, AbortSignal.timeout(30_000)];
  if (signal) deadlines.push(signal);
  const crawlSignal = AbortSignal.any(deadlines);
  const passages = new Map();
  let softDeadlinePassed = false;
  const timer = setTimeout(() => {
    softDeadlinePassed = true;
    if (passages.size) stopWaiting.abort();
  }, 18_000);
  try {
    await Promise.allSettled(selected.map(async source => {
      const url = publicCitationUrl(source.url);
      const pages = await crawl([{ url }], crawlSignal);
      const page = pages.find(row => row?.accessStatus === 'ok' && publicCitationUrl(row.url) === url);
      if (!page) return;
      const snippet = passageFor(page, request, topic);
      if (snippet) {
        passages.set(url, snippet);
        if (softDeadlinePassed) stopWaiting.abort();
      }
    }));
  } finally {
    clearTimeout(timer);
  }
  signal?.throwIfAborted();
  if (!passages.size) return research;
  return { ...research, sources: research.sources.map(source => {
    const snippet = passages.get(publicCitationUrl(source.url));
    if (!snippet) return source;
    const saved = source.snippet && source.snippet !== source.title ? source.snippet : '';
    return { ...source, readForFollowup: true, snippet: saved && !snippet.includes(saved) ? `${snippet} ${saved}` : snippet };
  }) };
}
