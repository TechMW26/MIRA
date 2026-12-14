import { diagnosticError, diagnosticLog, diagnosticWarn } from './diagnostics.js';
import { distinctMedia, isArticleReference, MEDIA_TARGET } from './publisherMedia.js';
import { publicCitationUrl } from './referenceMedia.js';
import {
  buildSearchQueryVariants,
  conceptReferenceRelevant,
  matchedDefinitionName,
  extractSearchSubject,
  hasMatchingPublisher,
  normalizeSearchValue,
  normalizeDefinitionIntent,
  rankDefinitionEvidence,
  selectDefinitionEvidence,
  selectConceptEvidence,
  usesTopicalDefinition,
  rankSearchResults,
} from './searchRelevance.js';

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 522, 524]);

const QUERY_NORMALIZATIONS = [
  [/\byatch\b/gi, 'yacht'],
  [/\byaht\b/gi, 'yacht'],
  [/\brn\b/gi, 'right now'],
  [/\bpls\b/gi, 'please'],
  [/\bu\.?s\.?a\b/gi, 'USA'],
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function cleanSearchEvidenceText(value = '', limit = 1400) {
  const cleaned = String(value || '')
    .replace(/<!\[CDATA\[|\]\]>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, '$1')
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code) => Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, limit).trim();
}

function cleanSearchResult(result = {}) {
  return {
    ...result,
    title: cleanSearchEvidenceText(result.title, 240),
    snippet: cleanSearchEvidenceText(result.snippet || result.title, 1400),
  };
}

export function buildSearchRetryQueries(query = '', freshness = false) {
  const raw = String(query || '').replace(/\s+/g, ' ').trim();
  const normalized = QUERY_NORMALIZATIONS.reduce(
    (value, [pattern, replacement]) => value.replace(pattern, replacement),
    raw,
  ).replace(/\s+/g, ' ').trim();
  const original = normalized || raw;
  if (!original) return [];
  const cleaned = extractSearchSubject(original)
    .replace(/^(?:mujhe|mere\s+ko)\s+/i, '')
    .replace(/\s+ke\s+baare\s+(?:me|mein)\b[\s\S]*$/i, '')
    .replace(/\s+(?:ke\s+)?(?:current\s+)?(?:verified\s+)?details?\s+batao\b[\s\S]*$/i, '')
    .replace(/\s+(?:kuch\s+)?batao\b[\s\S]*$/i, '')
    .trim();
  const withoutFillers = cleaned.replace(/\b(?:please|kindly|information|details|about)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const locationMatch = withoutFillers.match(/^(.{3,100}?)\s+in\s+([A-Za-z][A-Za-z .'-]{1,50})$/i);
  const locationFirst = locationMatch
    ? `${locationMatch[2].trim()} ${locationMatch[1].trim()}`
    : '';
  const quotedLocation = locationMatch
    ? `"${locationMatch[1].trim()}" ${locationMatch[2].trim()}`
    : '';
  return Array.from(new Set([
    ...buildSearchQueryVariants(withoutFillers || original, freshness),
    quotedLocation,
    locationFirst,
    raw,
  ].filter((value) => value && value.length >= 2))).slice(0, freshness ? 7 : 6);
}

export function buildEvidenceFallbackAnswer(payload = {}, query = '') {
  const results = rankSearchResults(
    (Array.isArray(payload?.results) ? payload.results : []).map(cleanSearchResult),
    query,
    4,
  )
    .filter((result) => result?.title && result?.snippet)
    .slice(0, 4);
  if (!results.length) {
    return `I searched for “${String(query || '').trim()}”, but the available sources did not contain enough relevant evidence to answer reliably.`;
  }

  const details = results.map((result) => {
    const published = result.publishedAt ? new Date(result.publishedAt) : null;
    const date = published && !Number.isNaN(published.getTime())
      ? ` (${published.toLocaleDateString('en-US', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      })})`
      : '';
    const safeUrl = /^https?:\/\//i.test(result.url || '') && String(result.url).length <= 320
      ? result.url
      : '';
    const titleText = cleanSearchEvidenceText(result.title, 180) || 'Source';
    const title = safeUrl ? `[${titleText}](${safeUrl})` : titleText;
    return `- ${title}${date}`;
  });
  return `I found sources, but could not finish a reliable answer to your question. The links below are available for reference; I have not synthesized or verified a conclusion from them. Please retry the answer.\n\n### Sources\n\n${details.join('\n')}`;
}

async function readSearchResponse(response) {
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload?.error || payload?.message || `Search failed (${response.status})`;
    const error = new Error(String(message));
    error.status = response.status;
    throw error;
  }
  return payload || { results: [], media: { videos: [], images: [], articles: [] } };
}

export function isSearchResultRelevant(payload, query = '') {
  return rankSearchResults(payload?.results, query, 1).length > 0;
}

function hasUsefulSearchData(payload, query, includeMedia = false, requireTextResults = false) {
  const hasMedia = includeMedia && ((Array.isArray(payload?.media?.videos) && payload.media.videos.length)
    || (Array.isArray(payload?.media?.images) && payload.media.images.length)
    || (Array.isArray(payload?.media?.articles) && payload.media.articles.length));
  const hasRelevantText = isSearchResultRelevant(payload, query);
  return requireTextResults ? hasRelevantText : Boolean(hasMedia || hasRelevantText);
}

async function searchWebOnce(payload = {}, options = {}) {
  const {
    attemptsPerQuery = 2,
    retryEmpty = true,
    signal,
  } = options;
  const freshness = Boolean(payload?.freshness);
  const definitionSubject = String(payload.definitionSubject || '').trim();
  const topical = usesTopicalDefinition(payload.definitionIntent);
  const variants = retryEmpty
    ? buildSearchRetryQueries(payload?.query, freshness)
    : [String(payload?.query || '').trim()].filter(Boolean);
  // Generic spelling corrections (for example "yaht" to "yacht") may change a name.
  const queryVariants = topical
    ? [...new Set([payload.query, ...(retryEmpty ? [`"${definitionSubject}" ${payload.definitionIntent.qualifier || 'meaning'}`] : [])])]
    : definitionSubject && retryEmpty ? [...new Set([definitionSubject, `"${definitionSubject}"`, ...variants])]
    : variants;

  let lastPayload = null;
  let lastError = null;
  let requestCount = 0;
  const relevanceQuery = definitionSubject || extractSearchSubject(payload?.anchor || payload?.query || '');
  diagnosticLog('search', 'search started', {
    query: String(payload?.query || '').slice(0, 180),
    freshness,
    includeMedia: Boolean(payload?.includeMedia),
    variants: queryVariants.length,
  });

  for (const query of queryVariants) {
    for (let attempt = 1; attempt <= attemptsPerQuery; attempt += 1) {
      signal?.throwIfAborted();
      requestCount += 1;
      const startedAt = Date.now();
      try {
        diagnosticLog('search', 'search attempt', {
          query: String(query).slice(0, 180),
          attempt,
          requestCount,
        });
        const response = await fetch('/api/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, query, relevanceQuery }),
          signal,
        });
        const data = await readSearchResponse(response);
        const clean = (Array.isArray(data?.results) ? data.results : []).map(cleanSearchResult);
        const rankedData = {
          ...data,
          results: topical ? selectConceptEvidence(clean, definitionSubject, payload.definitionIntent)
            : definitionSubject ? selectDefinitionEvidence(clean, definitionSubject)
            : rankSearchResults(clean, relevanceQuery || payload.query, 8),
        };
        lastPayload = rankedData;
        if (definitionSubject ? rankedData.results.length > 0 : hasUsefulSearchData(
          rankedData,
          relevanceQuery || payload.query,
          Boolean(payload?.includeMedia),
          Boolean(payload?.requireTextResults),
        )) {
          diagnosticLog('search', 'search completed', {
            queryUsed: String(query).slice(0, 180),
            attempts: requestCount,
            source: rankedData?.source || 'unknown',
            resultCount: rankedData.results.length,
            videoCount: Array.isArray(rankedData?.media?.videos) ? rankedData.media.videos.length : 0,
            imageCount: Array.isArray(rankedData?.media?.images) ? rankedData.media.images.length : 0,
            elapsedMs: Date.now() - startedAt,
          });
          return {
            ...rankedData,
            searchMeta: {
              ...(data.searchMeta || {}),
              originalQuery: payload.query,
              queryUsed: query,
              attempts: requestCount,
              recovered: requestCount > 1 || query !== payload.query,
            },
          };
        }
        diagnosticWarn('search', 'search returned no useful results', {
          query: String(query).slice(0, 180),
          attempt,
          requestCount,
        });
        break;
      } catch (error) {
        signal?.throwIfAborted();
        if (error?.name === 'AbortError') throw error;
        lastError = error;
        const retryable = !error?.status || RETRYABLE_STATUS.has(error.status);
        diagnosticWarn('search', retryable ? 'search attempt failed; retrying' : 'search attempt failed', {
          query: String(query).slice(0, 180),
          attempt,
          requestCount,
          status: error?.status || 'network',
          error: error?.message || 'Unknown search error',
        });
        if (!retryable || error.status === 429) throw error;
        if (attempt >= attemptsPerQuery) break;
        await sleep(250 * (2 ** (attempt - 1)));
      }
    }
  }

  if (lastPayload) {
    diagnosticWarn('search', 'search exhausted without useful results', {
      originalQuery: String(payload?.query || '').slice(0, 180),
      attempts: requestCount,
    });
    return {
      ...lastPayload,
      searchMeta: {
        ...(lastPayload.searchMeta || {}),
        originalQuery: payload.query,
        queryUsed: queryVariants.at(-1) || payload.query,
        attempts: requestCount,
        recovered: false,
        exhausted: true,
      },
    };
  }

  diagnosticError('search', 'search exhausted with error', {
    originalQuery: String(payload?.query || '').slice(0, 180),
    attempts: requestCount,
    error: lastError?.message || 'Web search failed after retries.',
  });
  throw lastError || new Error('Web search failed after retries.');
}

export function buildDeepResearchQueries(query = '', anchor = '') {
  const raw = String(query || '').replace(/\s+/g, ' ').trim();
  const subject = extractSearchSubject(raw) || raw;
  if (!subject) return [];
  if (/\b(?:alternatives?|competitors?)\b/i.test(subject)) {
    const focus = anchor || subject;
    return [...new Set([raw, `${focus} pricing plans`, `${focus} comparison reviews`])];
  }
  const words = subject.split(/\s+/).filter(Boolean);
  const quoted = subject.includes(' ') && words.length <= 8 ? `"${subject}"` : subject;
  const productResearch = /\b(?:app|application|platform|product|software|market|competitor|engagement|retention|gamification|benchmark|ratings?|reputation|civic|community|users?)\b/i.test(subject);
  if (productResearch) {
    return Array.from(new Set([
      raw,
      `${subject} case studies user engagement retention benchmarks research`,
      `${subject} competitors product strategy trust safety best practices`,
    ].filter(Boolean))).slice(0, 3);
  }
  if (!/\b(?:company|brand|labs|inc|ltd|business|reputation|organisation|organization|startup)\b/i.test(subject)) {
    return [...new Set([raw, `${subject} primary evidence`, `${subject} independent review limitations`])];
  }
  return Array.from(new Set([
    raw,
    `${quoted} official website company profile LinkedIn social media`,
    `${quoted} reviews reputation complaints news articles credibility`,
  ].filter(Boolean))).slice(0, 3);
}

function mergeDeepResults(payloads = [], query = '', definitionSubject = '') {
  const results = [];
  const seen = new Set();
  for (const payload of payloads) {
    for (const result of payload?.results || []) {
      const key = String(result.url || result.title || '').toLowerCase().replace(/\/+$/, '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      results.push(cleanSearchResult(result));
    }
  }
  return definitionSubject
    ? rankDefinitionEvidence(results, definitionSubject, 16)
    : rankSearchResults(results, query, 16);
}

// Media belongs to the lookup that returned it. Keep the source and original
// URL together across retries, crawls and parallel research steps.
export function mergeReferenceMedia(...collections) {
  const media = {};
  for (const kind of ['images', 'videos', 'articles']) {
    const items = collections.flatMap(collection => Array.isArray(collection?.[kind]) ? collection[kind] : []);
    media[kind] = distinctMedia(kind === 'articles' ? items.filter(item => isArticleReference(item?.url)) : items);
  }
  return media;
}

export function referenceMediaForSearch(data, query) {
  const articles = (data.results || []).map(({ url, title, type, publishedAt }) => ({
    url, title: title || url, type: type || 'article', ...(publishedAt ? { publishedAt } : {}),
  }));
  const media = mergeReferenceMedia(data.media, { articles });
  // Enrich the existing card in place in the gallery order, even if the
  // media provider and the text search both supplied the same article.
  const excerpts = new Map((data.results || []).map(row => [row.url, cleanSearchEvidenceText(row.snippet, 800)]));
  media.articles = media.articles.map(article => {
    const snippet = excerpts.get(article.url);
    return snippet && snippet !== article.title ? { ...article, snippet } : article;
  });
  if (!Object.values(media).some(items => items.length)) return null;
  return {
    ...media, query, galleryVersion: 2,
    ...(usesTopicalDefinition(data.definitionIntent) ? { definitionIntent: normalizeDefinitionIntent(data.definitionIntent) } : {}),
  };
}

function definitionMedia(results, subject, media) {
  const pageKey = url => String(url || '').replace(/\/$/, '');
  const pages = new Set(results.map(result => pageKey(result.url)));
  const hostname = value => {
    try { return new URL(value).hostname.toLowerCase().replace(/^www\./, ''); }
    catch { return ''; }
  };
  const hosts = new Set(results.map(result => hostname(result.url)));
  // The exact-name route selects one publisher. Keep references from that
  // publisher (including its home page), never a discarded namesake's gallery.
  const publisherSelected = hasMatchingPublisher(results, subject);
  const keep = url => pages.has(pageKey(url)) || (publisherSelected && hosts.has(hostname(url)));
  return {
    images: media.images.filter(item => keep(item.source) || keep(item.relatedTo)),
    videos: media.videos.filter(item => keep(item.source) || keep(item.relatedTo) || pages.has(pageKey(item.url))),
    articles: media.articles.filter(item => keep(item.url) || keep(item.relatedTo)),
  };
}

export async function crawlSearchResults(results = [], signal, { includeMedia = false, anchor = '' } = {}) {
  const urls = results
    .map((result) => result?.url)
    .filter((url) => /^https?:\/\//i.test(url || ''))
    .slice(0, 5);
  if (!urls.length) return [];
  try {
    const response = await fetch('/api/crawl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls, ...(includeMedia ? { includeMedia, anchor } : {}) }),
      signal,
    });
    const payload = await response.json().catch(() => ({}));
    return Array.isArray(payload?.pages) ? payload.pages : [];
  } catch {
    signal?.throwIfAborted();
    return [];
  }
}

function citedMediaSubject(urls, publicQuery, articles) {
  // Historic task messages can have a private goal in "query". Only relay
  // an exact name visible in the public citation itself.
  const candidate = typeof publicQuery === 'string' ? extractSearchSubject(publicQuery) : '';
  const name = normalizeSearchValue(candidate).replaceAll(' ', '');
  const confirmed = name.length >= 3 && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'-]{0,99}$/u.test(candidate) && urls.some(value => {
    try {
      const url = new URL(value);
      return matchedDefinitionName(url.hostname, name) || matchedDefinitionName(decodeURIComponent(url.pathname), name);
    } catch { return false; }
  });
  if (confirmed) return candidate;

  // For a saved research task such as a request for employee reviews, recover
  // the publisher's public name from another cited site's title and its domain.
  const publishers = new Set();
  for (const url of urls) {
    const label = new URL(url).hostname.replace(/^www\./, '').split('.')[0];
    const key = normalizeSearchValue(label).replaceAll(' ', '');
    if (key.length >= 3 && hasMatchingPublisher([{ url }], key)) publishers.add(key);
  }
  const allowed = new Set(urls);
  const names = new Map();
  for (const article of Array.isArray(articles) ? articles : []) {
    const url = publicCitationUrl(article?.url);
    if (!allowed.has(url)) continue;
    const host = new URL(url).hostname.replace(/^www\./, '');
    for (const key of publishers) {
      if (hasMatchingPublisher([{ url }], key)) continue;
      const publicName = matchedDefinitionName(String(article.title || '').slice(0, 240), key);
      if (!publicName) continue;
      const match = names.get(key) || { name: publicName, hosts: new Set() };
      match.hosts.add(host);
      names.set(key, match);
    }
  }
  const [first, next] = [...names.values()].sort((a, b) => b.hosts.size - a.hosts.size);
  return first && first.hosts.size > (next?.hosts.size || 0) ? first.name : '';
}

export async function loadCitedMedia(urls, signal, publicQuery = '', existing = {}) {
  urls = [...new Set(urls.map(publicCitationUrl).filter(Boolean))];
  const subject = citedMediaSubject(urls, publicQuery, existing?.articles);
  const intent = existing?.definitionIntent && normalizeDefinitionIntent(existing.definitionIntent);
  const topical = usesTopicalDefinition(intent);
  const collections = [];
  let readable = false;
  let discoveryFailed = false;
  function hasCoverage() {
    const media = mergeReferenceMedia(existing, ...collections);
    return Object.values(media).every(items => items.length >= MEDIA_TARGET);
  }
  function addMedia(media) {
    if (!media) return;
    if (!topical) { collections.push(media); return; }
    const topic = extractSearchSubject(publicQuery);
    collections.push(Object.fromEntries(['images', 'videos', 'articles'].map(key => [
      key, (media[key] || []).filter(item => conceptReferenceRelevant(item, topic, intent)),
    ])));
  }
  if (subject && (!topical || subject === extractSearchSubject(publicQuery))) {
    try {
      const found = await searchWeb({
        query: subject, definitionSubject: subject, includeMedia: true, anchor: subject, crawl: false,
        // A stored qualifier may come from an older or edited message. Only
        // reclassify the public subject verified against its citation URL.
        ...(topical ? { resolveDefinitionIntent: true } : {}),
      }, { signal, retryEmpty: false, attemptsPerQuery: 1 });
      const citedHosts = new Set(urls.map(url => new URL(url).hostname.replace(/^www\./, '')));
      if (found.results.some(result => citedHosts.has(new URL(result.url).hostname.replace(/^www\./, '')))) {
        addMedia(referenceMediaForSearch(found, subject));
        readable = true;
      }
    } catch {
      signal?.throwIfAborted();
      discoveryFailed = true;
    }
  }
  for (let start = 0; start < urls.length && !hasCoverage(); start += 5) {
    signal?.throwIfAborted();
    const deadline = AbortSignal.timeout(25_000);
    const batchSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let pages;
    try {
      pages = await crawlSearchResults(urls.slice(start, start + 5).map(url => ({ url })), batchSignal, { includeMedia: true, anchor: subject });
    } catch (error) {
      signal?.throwIfAborted();
      if (deadline.aborted) {
        discoveryFailed = true;
        continue;
      }
      throw error;
    }
    // The crawl route returns a row for every requested URL, including
    // restricted pages. An empty batch or a transient failure is retryable.
    if (!pages.length || pages.some(page => page.status === 0 || RETRYABLE_STATUS.has(page.status)
        || ['timed-out', 'rate-limited'].includes(page.accessStatus))) discoveryFailed = true;
    const available = pages.filter(page => page.accessStatus === 'ok');
    if (available.length) readable = true;
    available.forEach(page => addMedia(page.media));
  }
  if (!readable && !hasCoverage()) throw new Error('The cited pages could not be reached. Please try again.');
  const found = mergeReferenceMedia(...collections);
  return discoveryFailed && !hasCoverage() ? { ...found, discoveryIncomplete: true } : found;
}

async function searchWebDeep(payload = {}, options = {}) {
  const queries = buildDeepResearchQueries(payload?.query, payload.anchor);
  const searches = await Promise.allSettled(queries.map((query, index) => searchWebOnce({
    ...payload,
    query,
    anchor: payload.anchor || payload.query,
    deepResearch: false,
  }, {
    ...options,
    attemptsPerQuery: index === 0 ? 2 : 1,
    retryEmpty: index === 0,
  })));
  options.signal?.throwIfAborted();
  const payloads = searches.flatMap((entry) => entry.status === 'fulfilled' ? [entry.value] : []);
  if (!payloads.length) {
    const failure = searches.find((entry) => entry.status === 'rejected');
    throw failure?.reason || new Error('Deep web research failed.');
  }
  const results = mergeDeepResults(payloads, payload.anchor || payload.query, payload.definitionSubject);
  const pages = payload.crawl === false ? [] : await crawlSearchResults(results, options.signal, payload);
  const pagesByUrl = new Map(pages.map((page) => [String(page.url || '').replace(/\/+$/, ''), page]));
  const enrichedResults = results.map((result) => {
    const page = pagesByUrl.get(String(result.url || '').replace(/\/+$/, ''));
    if (!page) return result;
    const pageEvidence = page.accessStatus === 'ok' ? cleanSearchEvidenceText(page.content || page.summary || '', 2_400) : '';
    return {
      ...result,
      ...(pageEvidence ? { snippet: [result.snippet, pageEvidence].filter(Boolean).join('\n'), crawled: true } : {}),
      accessStatus: page.accessStatus || 'unavailable',
    };
  });
  const first = payloads[0] || {};
  return {
    ...first,
    results: enrichedResults,
    ...(payload.includeMedia ? { media: mergeReferenceMedia(...payloads.map(item => item.media), ...pages.filter(page => page.accessStatus === 'ok').map(page => page.media)) } : {}),
    source: `deep:${payloads.map((item) => item.source).filter(Boolean).join('+') || 'search'}`,
    research: {
      deep: true,
      queries,
      crawled: pages.filter((page) => page.accessStatus === 'ok').length,
      restricted: pages.filter((page) => page.accessStatus && page.accessStatus !== 'ok')
        .map((page) => ({ url: page.url, status: page.accessStatus })),
    },
    searchMeta: {
      ...(first.searchMeta || {}),
      originalQuery: payload.query,
      queryUsed: queries.join(' | '),
      attempts: payloads.reduce((sum, item) => sum + Number(item.searchMeta?.attempts || 1), 0),
      deep: true,
    },
  };
}

export async function searchWeb(payload = {}, options = {}) {
  const { resolveDefinitionIntent, ...request } = payload;
  if (request.definitionSubject && (resolveDefinitionIntent || request.definitionIntent)) {
    const intent = request.definitionIntent ? normalizeDefinitionIntent(request.definitionIntent)
      : await lookupDefinitionIntent(request.definitionSubject, options.signal);
    try {
      const data = usesTopicalDefinition(intent)
        ? await searchTopicalDefinition(request, options, intent)
        : await searchWebEvidence(request, options);
      return { ...data, definitionIntent: intent };
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof Error) error.definitionIntent = intent;
      throw error;
    }
  }
  return searchWebEvidence(request, options);
}

async function lookupDefinitionIntent(subject, signal) {
  const timeout = AbortSignal.timeout(9000);
  try {
    const response = await fetch('/api/search-query', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'definition-intent', subject }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return normalizeDefinitionIntent(response.ok ? (await response.json()).intent : null);
  } catch {
    signal?.throwIfAborted();
    return normalizeDefinitionIntent();
  }
}

async function searchTopicalDefinition(payload, options, intent) {
  const subject = payload.definitionSubject;
  const existingWords = new Set(normalizeSearchValue(subject).split(' '));
  const extra = [...new Set(intent.qualifier.split(' ').filter(word => word && !existingWords.has(normalizeSearchValue(word))))];
  // A short query finds introductory sources. All field terms remain
  // available to rank the retrieved material and for a more specific retry.
  const query = intent.kind === 'entity' ? [subject, ...extra].join(' ')
    : [subject, ...extra.slice(0, 2), 'explained'].join(' ');
  const scoped = { ...payload, anchor: subject, definitionIntent: intent };
  const broad = searchWebOnce({ ...scoped, query }, options);
  let data;
  if (intent.kind === 'concept') {
    // Gather an additional set of educational sources independently. A failed
    // lookup must leave the other set available to answer the user.
    const referenceQuery = [subject, intent.synonym || extra[0], '(site:edu OR site:gov OR site:ac.uk OR site:britannica.com)'].filter(Boolean).join(' ');
    const [general, references] = await Promise.allSettled([
      broad, searchWebOnce({ ...scoped, query: referenceQuery, referenceSearch: true, includeMedia: false }, { ...options, retryEmpty: false, attemptsPerQuery: 1 }),
    ]);
    options.signal?.throwIfAborted();
    if (general.status === 'rejected' && references.status === 'rejected') throw general.reason;
    data = general.value || references.value;
    data.results = selectConceptEvidence([...(references.value?.results || []), ...(general.value?.results || [])], subject, intent);
  } else {
    data = await broad;
  }
  const sources = data.results;
  if (payload.includeMedia) {
    const media = mergeReferenceMedia(data.media);
    const byUrl = new Map(sources.map(row => [row.url, row]));
    const keep = item => {
      const source = byUrl.get(item.source) || byUrl.get(item.url);
      return conceptReferenceRelevant(source ? { ...item, snippet: source.snippet } : item, subject, intent);
    };
    data.media = Object.fromEntries(Object.entries(media).map(([key, items]) => [key, items.filter(keep)]));
  }
  if (!sources.length || payload.crawl === false) return data;

  const deadline = AbortSignal.timeout(8000);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  let pages;
  try {
    pages = await crawlSearchResults(sources.slice(0, 3), signal);
  } catch {
    options.signal?.throwIfAborted();
    return data;
  }
  const evidence = new Map(pages.filter(page => page.accessStatus === 'ok').map(page => [page.url, page]));
  data.results = sources.map(source => {
    const page = evidence.get(source.url);
    const passages = cleanSearchEvidenceText(page?.content || '', 12000).split(/(?<=[.!?])\s+|\n+/)
      .filter(snippet => conceptReferenceRelevant({ snippet, url: source.url }, subject, intent))
      .join(' ').slice(0, 1600);
    return passages ? { ...source, snippet: source.snippet + '\n' + passages, crawled: true } : source;
  });
  return data;
}

async function searchWebEvidence(payload, options) {
  if (payload?.deepResearch) return searchWebDeep(payload, options);
  let data = await searchWebOnce(payload, options);
  if (!payload.definitionSubject || !data.results?.length) return data;
  const subject = payload.definitionSubject;
  if (options.retryEmpty !== false && !hasMatchingPublisher(data.results, subject)) {
    // A social post or a third-party story may be all a broad search returned.
    // Try the exact spelling with a publisher qualifier before treating it as
    // the best available source. An outage here must retain the earlier lead.
    try {
      const publisher = await searchWebOnce({ ...payload, query: `"${subject}" official website` }, {
        ...options, retryEmpty: false, attemptsPerQuery: 1,
      });
      data = {
        ...data,
        results: selectDefinitionEvidence([...publisher.results, ...data.results], subject),
        ...(payload.includeMedia ? { media: mergeReferenceMedia(publisher.media, data.media) } : {}),
      };
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error?.name === 'AbortError') throw error;
    }
  }
  if (payload.includeMedia) {
    data = { ...data, media: definitionMedia(data.results, subject, mergeReferenceMedia(data.media)) };
  }
  const first = data.results[0];
  if (payload.crawl === false || !first) return data;

  // A homepage snippet may describe what a company builds without identifying
  // the named product. Read the selected source before synthesizing a definition.
  const timeout = AbortSignal.timeout(8_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let pages;
  try {
    pages = await crawlSearchResults([first], signal, { includeMedia: payload.includeMedia, anchor: subject });
  } catch (error) {
    options.signal?.throwIfAborted();
    if (!timeout.aborted) throw error;
    return data;
  }
  const page = pages.find(row => row?.accessStatus === 'ok'
    && String(row.url).replace(/\/$/, '') === first.url.replace(/\/$/, ''));
  if (payload.includeMedia && page?.media) {
    data = { ...data, media: mergeReferenceMedia(data.media, page.media) };
  }
  const pageText = cleanSearchEvidenceText(page?.content || '', 12_000);
  if (!pageText) return data;
  return { ...data, results: [
    { ...first, snippet: first.snippet + '\n' + pageText, crawled: true },
    ...data.results.slice(1),
  ] };
}
