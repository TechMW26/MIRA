export const config = { maxDuration: 30 };

import {
  detectFreshnessIntent,
  extractGooglePublishedAt,
  freshnessWindow,
  normalizePublishedAt,
  rankFreshResults,
} from './_searchFreshness.js';
import {
  conceptReferenceRelevant, conflictsWithDefinitionTitle, expandCompoundWords, fuseSearchProviders, hasMatchingPublisher, isExplanatoryReference,
  normalizeDefinitionIntent, selectConceptEvidence, usesTopicalDefinition,
} from '../src/services/searchRelevance.js';
import { searchJina } from './_jinaSearch.js';
import { encyclopediaDefinitions } from './_encyclopedia.js';
import { guardRequest } from './_requestSecurity.js';
import { fetchPublisherMedia, selectPublisherPages } from './_publisherMedia.js';
import { publicMediaUrl, publisherVideo, distinctMedia, isArticleReference, MEDIA_TARGET } from '../src/services/publisherMedia.js';
import { matchesCoverage, mediaIdentity, relatedArticles } from './_relatedCoverage.js';

const BRAVE_KEY = process.env.BRAVE_SEARCH_API_KEY;
const GOOGLE_KEY = process.env.GOOGLE_SEARCH_API_KEY;
const GOOGLE_CX = process.env.GOOGLE_SEARCH_CX;

function cleanRssText(value = '') {
  return String(value || '')
    .replace(/<!\[CDATA\[|\]\]>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code) => Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRSS(xml) {
  const items = [];
  const blocks = xml.split('<item>').slice(1);
  for (const block of blocks) {
    const title = cleanRssText(block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
    const desc = cleanRssText(block.match(/<description[^>]*>([\s\S]*?)<\/description>/i)?.[1] || '');
    const rawLink = block.match(/<link>([^<]+)<\/link>/)?.[1]?.trim()
      || block.match(/<guid[^>]*>([^<]+)<\/guid>/)?.[1]?.trim() || '';
    const publishedAt = normalizePublishedAt(
      block.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1]
      || block.match(/<dc:date>([^<]+)<\/dc:date>/i)?.[1]
      || '',
    );
    const cleanLink = rawLink.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    // Decode Bing redirect URLs to get real URL
    let url = cleanLink;
    try {
      const u = new URL(cleanLink);
      const real = u.searchParams.get('url') || u.searchParams.get('r');
      if (real) url = decodeURIComponent(real);
    } catch {}
    if (title.length > 3) items.push({ title, snippet: desc || title, url, ...(publishedAt ? { publishedAt } : {}) });
  }
  return items;
}

async function searchBrave(query, fresh = false, window = freshnessWindow(query)) {
  if (!BRAVE_KEY) return null;
  try {
    const params = new URLSearchParams({
      q: query,
      count: '10',
      search_lang: 'en',
      safesearch: 'moderate',
      spellcheck: 'true',
      extra_snippets: 'true',
      ...(fresh ? { freshness: window.brave } : {}),
    });
    const res = await fetch(
      `https://api.search.brave.com/res/v1/web/search?${params}`,
      { headers: { 'Accept': 'application/json', 'X-Subscription-Token': BRAVE_KEY }, signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const results = (data?.web?.results || []).map(r => ({
      title: r.title,
      snippet: [r.description, ...(Array.isArray(r.extra_snippets) ? r.extra_snippets.slice(0, 2) : [])].filter(Boolean).join(' '),
      url: r.url,
      ...(normalizePublishedAt(r.page_age || r.age || r.published || '') ? { publishedAt: normalizePublishedAt(r.page_age || r.age || r.published || '') } : {}),
    })).filter(r => r.snippet);
    return results.length ? results : null;
  } catch { return null; }
}

async function searchGoogle(query, fresh = false, window = freshnessWindow(query)) {
  if (!GOOGLE_KEY || !GOOGLE_CX) return null;
  try {
    const res = await fetch(
      `https://www.googleapis.com/customsearch/v1?key=${GOOGLE_KEY}&cx=${GOOGLE_CX}&q=${encodeURIComponent(query)}&num=10&safe=active&hl=en${fresh ? `&dateRestrict=${window.google}&sort=date` : ''}`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const results = (data?.items || []).map(r => ({
      title: r.title,
      snippet: r.snippet || r.title,
      url: r.link,
      ...(extractGooglePublishedAt(r) ? { publishedAt: extractGooglePublishedAt(r) } : {}),
    })).filter(r => r.snippet);
    return results.length ? results : null;
  } catch { return null; }
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const ANCHOR_STOP = new Set(['the','a','an','of','to','for','in','on','with','and','or','but','is','are','was','were','what','how','why','when','where','this','that','it','its','they','them','about','more','can','you','tell','please','show','give','find','search','get','some','latest','current','recent','new','news','blog','blogs','article','articles','image','images','photo','picture','video','videos','media','device','product','object','thing','system','technology']);

function normalizeSearchText(value = '') {
  return String(value || '').normalize('NFKC').toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/["'`“”‘’]/g, ' ')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function searchTokens(value = '') {
  return normalizeSearchText(value).split(' ').filter((word) => word.length >= 3 && !ANCHOR_STOP.has(word));
}

function extractAnchorPhrase(value = '') {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const quoted = text.match(/["“]([^"”]{2,80})["”]/)?.[1]?.trim();
  if (quoted) return quoted;
  const title = text.match(/\b[A-Z][A-Za-z0-9&+.-]*(?:\s+[A-Z][A-Za-z0-9&+.-]*){1,5}\b/)?.[0]?.trim();
  if (title) return title.replace(/^(?:the|a|an)\s+/i, '');
  return text.split(/[,;|:()]/)[0].trim().split(/\s+/).slice(0, 4).join(' ');
}

export function buildAnchorScope(anchor = '') {
  const phrase = expandCompoundWords(extractAnchorPhrase(anchor));
  const terms = Array.from(new Set(searchTokens(phrase || anchor))).slice(0, 6);
  return { phrase, phraseNorm: normalizeSearchText(phrase), terms };
}

function anchorThreshold(scope) {
  return scope?.terms?.length >= 2 ? 2 : 1;
}

function scoreAgainstAnchor(text = '', scope) {
  if (!scope?.terms?.length) return 0;
  const haystack = normalizeSearchText(text);
  if (!haystack) return 0;
  let score = scope.phraseNorm && haystack.includes(scope.phraseNorm) ? 10 : 0;
  for (const term of scope.terms) {
    if (haystack.includes(term)) score += 1;
  }
  return score;
}

function mediaConfidence(item, scope, getText) {
  const normalized = normalizeSearchText(getText(item));
  if (!normalized || !scope?.terms?.length) return 0;
  const matchedTerms = scope.terms.filter((term) => normalized.includes(term)).length;
  const exactPhrase = Boolean(scope.phraseNorm && normalized.includes(scope.phraseNorm));
  const coverage = matchedTerms / scope.terms.length;
  return Number(Math.min(1, (exactPhrase ? 0.72 : 0) + (coverage * 0.55)).toFixed(2));
}

function highConfidenceMedia(items, scope, getText) {
  if (!Array.isArray(items) || !items.length || !scope?.terms?.length) return [];
  return items
    .map((item) => ({ ...item, confidence: mediaConfidence(item, scope, getText) }))
    .filter((item) => item.confidence >= 0.55)
    .sort((a, b) => b.confidence - a.confidence);
}

function filterByAnchor(items, scope, getText, strict = false) {
  if (!Array.isArray(items) || !items.length || !scope?.terms?.length) return items || [];
  const scored = items.map((item) => ({ item, score: scoreAgainstAnchor(getText(item), scope) }));
  const exact = scored.filter((entry) => scope.phraseNorm && entry.score >= 10);
  if (exact.length) return exact.map((entry) => entry.item);
  if (!strict) return items;
  return scored.filter((entry) => entry.score >= anchorThreshold(scope)).map((entry) => entry.item);
}

function classifyArticle(result = {}) {
  const url = String(result.url || '').toLowerCase();
  const text = `${result.title || ''} ${result.snippet || ''}`.toLowerCase();
  const isNews = /\b(news|breaking|report|reported|announced|update|today|yesterday)\b/.test(text)
    || /\/(?:news|world|politics|business|technology|tech|science|sports)\//.test(url);
  const isBlog = /\b(blog|opinion|guide|analysis|explainer|review|how to)\b/.test(text)
    || /\/(?:blog|blogs|insights|stories|posts|article)\//.test(url);
  return isNews ? 'news' : (isBlog ? 'blog' : 'article');
}

function decodeHtmlEntities(value = '') {
  return String(value || '')
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function cleanImageText(value = '') {
  return decodeHtmlEntities(value)
    .replace(/[\uE000-\uF8FF]/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseBingImageMetadata(html = '', query = '', anchorScope = null, strictAnchor = false) {
  const items = [];
  const seen = new Set();
  const tags = html.match(/<a\b(?=[^>]*\biusc\b)[^>]*>/gi) || [];
  for (const tag of tags) {
    const attr = tag.match(/\bm=(['"])(.*?)\1/i)?.[2];
    if (!attr) continue;
    let meta;
    try {
      meta = JSON.parse(decodeHtmlEntities(attr));
    } catch {
      continue;
    }
    const original = meta.murl || '';
    const thumbnail = meta.turl || original;
    const source = meta.purl;
    const title = cleanImageText(meta.t || meta.desc || '');
    const desc = cleanImageText(meta.desc || '');
    const key = original || thumbnail;
    if (!publicMediaUrl(source) || !publicMediaUrl(original) || !publicMediaUrl(thumbnail) || seen.has(key)) continue;
    if (/(?:^|[\s/_.-])(?:logos?|icons?|avatars?|wallpapers?|clipart|favicons?)(?:[\s/_.-]|$)/i.test(title + ' ' + new URL(original).pathname)) continue;
    seen.add(key);
    items.push({
      url: original || thumbnail,
      thumbnail,
      title,
      snippet: desc,
      source,
      _score: scoreAgainstAnchor(`${title} ${desc} ${source} ${original}`, anchorScope),
    });
  }

  const filtered = strictAnchor
    ? filterByAnchor(items, anchorScope, (im) => `${im.title || ''} ${im.source || ''} ${im.url || ''}`, true)
    : items;

  return filtered.map(({ _score, ...item }) => item);
}

function imageQueryVariants(query = '', anchorScope = null) {
  const unquoted = String(query || '').replace(/["“”]/g, '').trim();
  const phrase = anchorScope?.phrase || '';
  return Array.from(new Set([
    query,
    unquoted,
    phrase,
    phrase ? `${phrase} photo` : '',
    phrase ? `${phrase} images` : '',
  ].filter(Boolean)));
}

function buildResultAnchoredImageQuery(results = [], anchorScope = null, fallback = '') {
  if (!anchorScope?.terms?.length) return fallback;
  const hit = (results || []).find((result) => scoreAgainstAnchor(`${result.title || ''} ${result.snippet || ''}`, anchorScope) >= 10)
    || (results || []).find((result) => scoreAgainstAnchor(`${result.title || ''} ${result.snippet || ''}`, anchorScope) >= anchorThreshold(anchorScope));
  if (!hit?.title) return fallback;
  const cleaned = cleanImageText(hit.title)
    .replace(/\s+[-|–—]\s+[^-|–—]{2,40}$/g, '')
    .replace(/["“”]/g, '')
    .split(/\s+/)
    .slice(0, 10)
    .join(' ')
    .trim();
  return cleaned || fallback;
}

async function searchBingNews(query) {
  try {
    const res = await fetch(
      `https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss`,
      { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;
    const items = parseRSS(await res.text()).slice(0, 5);
    return items.length ? items : null;
  } catch { return null; }
}

async function searchBingWeb(query, signal) {
  try {
    const res = await fetch(
      `https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss`,
      { headers: { 'User-Agent': UA }, signal: signal || AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;
    const items = parseRSS(await res.text()).slice(0, 8);
    return items.length ? items : null;
  } catch { return null; }
}

async function searchGoogleNews(query) {
  try {
    const res = await fetch(
      `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`,
      { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;
    const items = parseRSS(await res.text()).slice(0, 5);
    return items.length ? items : null;
  } catch { return null; }
}

async function searchDDG(query) {
  try {
    const res = await fetch(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
      { signal: AbortSignal.timeout(5000) }
    );
    const d = await res.json();
    const results = [];
    if (d.Answer) results.push({ title: 'Direct Answer', snippet: d.Answer, url: '' });
    if (d.AbstractText) results.push({ title: d.Heading || query, snippet: d.AbstractText, url: d.AbstractURL || '' });
    return results.length ? results : null;
  } catch { return null; }
}

async function searchDDGHtml(query) {
  try {
    const res = await fetch(
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
      {
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!res.ok) return null;
    const html = await res.text();
    const blocks = html.split(/class="result results_links[^"]*"/i).slice(1, 15);
    const results = blocks.map((block) => {
      const anchor = block.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!anchor) return null;
      let url = decodeHtmlEntities(anchor[1]);
      try {
        const parsed = new URL(url, 'https://html.duckduckgo.com');
        url = parsed.searchParams.get('uddg') ? decodeURIComponent(parsed.searchParams.get('uddg')) : parsed.href;
      } catch { /* keep raw URL */ }
      const title = cleanImageText(anchor[2]);
      const snippet = cleanImageText(
        block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>/i)?.[1] || title,
      );
      return title ? { title, snippet: snippet || title, url } : null;
    }).filter(Boolean);
    return results.length ? results : null;
  } catch {
    return null;
  }
}

// === Media: YouTube + Bing Images scrapers ===
// YouTube includes recommendations, advertisements, and UI labels in the page.
// Read only video renderers from the search results' item sections.
const BLOCKED_VIDEO_IDS = new Set(['dQw4w9WgXcQ', 'oHg5SJYRHA0', 'xvFZjo5PgG0', 'iik25wqIuFo']);

function youtubeResults(html, fresh) {
  const data = html.match(/(?:var )?ytInitialData\s*=\s*([\s\S]+?);\s*<\/script>/)?.[1];
  if (!data) return [];
  const contents = JSON.parse(data)?.contents;
  const primary = contents?.twoColumnSearchResultsRenderer?.primaryContents || contents?.singleColumnSearchResultsRenderer;
  const sections = primary?.sectionListRenderer?.contents || [];
  const results = [];
  const text = value => value?.simpleText || value?.runs?.map(run => run.text).join('') || '';
  for (const section of sections) {
    for (const row of section.itemSectionRenderer?.contents || []) {
      const video = row.videoRenderer;
      if (!video || !/^[\w-]{11}$/.test(video.videoId) || BLOCKED_VIDEO_IDS.has(video.videoId)) continue;
      const title = text(video.title);
      const published = text(video.publishedTimeText);
      if (!title || (fresh && /\b(?:[2-9]|\d{2,}) years? ago\b/i.test(published))) continue;
      const metadata = [text(video.ownerText), ...(video.detailedMetadataSnippets || []).map(item => text(item.snippetText))];
      const url = `https://www.youtube.com/watch?v=${video.videoId}`;
      results.push({ ...publisherVideo(url, title, url), snippet: metadata.filter(Boolean).join(' ').slice(0, 600) });
    }
  }
  return results;
}

async function searchYouTube(query, anchorScope, strictAnchor, signal) {
  try {
    const fresh = /\b(latest|current|new|recent|today|this\s+year|202[5-9])\b/i.test(query);
    const url = new URL('https://www.youtube.com/results');
    url.searchParams.set('search_query', query);
    if (fresh) url.searchParams.set('sp', 'CAMSAhAB');
    const timeout = AbortSignal.timeout(6500);
    const res = await fetch(url.href, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) return [];
    const found = youtubeResults(await res.text(), fresh);
    return filterByAnchor(found, anchorScope, item => item.title + ' ' + item.snippet, strictAnchor);
  } catch { return []; }
}

// === Instagram via DuckDuckGo HTML search ===
// DDG indexes /p/ and /reel/ URLs reasonably well; Bing aggressively blocks
// site: queries. We embed via Instagram's own /embed endpoint.
async function searchInstagram(query) {
  try {
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:instagram.com ${query}`)}`;
    const res = await fetch(ddgUrl, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const re = /instagram\.com\/(p|reel)\/([A-Za-z0-9_-]+)/g;
    const seen = new Set();
    const out = [];
    let m;
    while ((m = re.exec(html)) !== null && out.length < 3) {
      const kind = m[1];
      const id = m[2];
      const key = `${kind}/${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        platform: 'instagram',
        videoId: id,
        title: `Instagram ${kind === 'reel' ? 'Reel' : 'Post'}`,
        url: `https://www.instagram.com/${kind}/${id}/`,
        embed: `https://www.instagram.com/${kind}/${id}/embed/`,
        thumbnail: '',
      });
    }
    return out.length ? out : null;
  } catch { return null; }
}

async function searchBingImages(query, anchorScope = null, strictAnchor = false, signal) {
  try {
    const variants = imageQueryVariants(query, anchorScope);
    const timeout = AbortSignal.timeout(3500);
    const budget = signal ? AbortSignal.any([signal, timeout]) : timeout;
    for (const variant of variants.slice(0, 2)) {
      const res = await fetch(
        `https://www.bing.com/images/search?q=${encodeURIComponent(variant)}&form=HDRSC2&first=1`,
        { headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' }, signal: budget }
      );
      if (!res.ok) continue;
      const html = await res.text();
      const metadataImages = parseBingImageMetadata(html, variant, anchorScope, strictAnchor);
      if (metadataImages.length) return metadataImages;
    }
    return null;
  } catch { return null; }
}

async function expandMediaCoverage({ media, pages, publisherMedia, mediaEvidence, results, subject, definition, anchorScope, signal }) {
  const relatedTo = pages[0].url;
  const seen = new Set(pages.map(page => page.url));
  const sections = publisherMedia.flatMap(record => record.sections || []).filter(section => {
    if (seen.has(section.url)) return false;
    seen.add(section.url);
    return true;
  }).slice(0, 4);
  const identity = mediaIdentity(subject, mediaEvidence, publisherMedia);
  const terms = identity.named.length ? identity.named.slice(0, 2) : identity.terms.slice(0, 3);
  const qualified = [subject, ...terms].join(' ');
  const exact = '"' + subject.replace(/["“”]/g, '') + '"';
  const seekImages = media.images.length < MEDIA_TARGET;
  const seekVideos = media.videos.length < MEDIA_TARGET;
  const seekArticles = media.articles.length < MEDIA_TARGET || seekImages;
  const official = mediaEvidence.find(page => hasMatchingPublisher([page], subject));
  const preciseName = official && identity.subjectWords.length >= 3;
  function relevant(item) {
    if (!preciseName) return matchesCoverage(item, identity, definition);
    // A publisher with the exact same domain name corroborates its full
    // multiword name. Do not require unrelated SERP words like "reviews".
    const text = ' ' + normalizeSearchText(expandCompoundWords([item.title, item.snippet].filter(Boolean).join(' '))) + ' ';
    return text.includes(' ' + identity.subjectWords.join(' ') + ' ') || text.includes(' ' + identity.subjectWords.join('') + ' ');
  }
  const [sectionResults, coverage, bingCoverage, indexed, webVideos, exactVideos, qualifiedVideos, images] = await Promise.all([
    Promise.allSettled(sections.map(section => fetchPublisherMedia(section, subject, signal, true))),
    seekArticles && (terms.length || !definition) ? searchJina(qualified + ' news coverage', { signal }) : null,
    seekArticles ? searchBingWeb(qualified, signal) : null,
    seekVideos ? searchJina(exact + ' site:youtube.com', { signal }) : null,
    seekVideos ? searchBingWeb(exact + ' site:youtube.com/watch', signal) : null,
    seekVideos ? searchYouTube(exact, anchorScope, true, signal) : null,
    seekVideos && qualified !== subject ? searchYouTube(qualified, anchorScope, true, signal) : null,
    seekImages ? searchBingImages(exact, anchorScope, true, signal) : null,
  ]);
  const extraPages = sectionResults.filter(entry => entry.status === 'fulfilled').map(entry => entry.value);
  const articles = relatedArticles([...(coverage || []), ...results, ...(bingCoverage || [])], identity, definition, relatedTo);
  const stories = extraPages.flatMap(record => (record.stories || []).map(item => ({ ...item, relatedTo })));
  media.articles = distinctMedia([...media.articles, ...stories, ...articles]);
  const videoRecords = [...(exactVideos || []), ...(qualifiedVideos || []), ...(indexed || []), ...(webVideos || [])];
  const supplementaryVideos = videoRecords.filter(relevant)
    .map(item => publisherVideo(item.url, item.title, item.url)).filter(item => item && !BLOCKED_VIDEO_IDS.has(item.videoId))
    .map(item => ({ ...item, relatedTo }));
  const supplementaryImages = (images || []).filter(item => relevant(item) || hasMatchingPublisher([{ url: item.source }], subject))
    .map(item => ({ ...item, relatedTo }));
  for (const [key, discovered] of [['images', supplementaryImages], ['videos', supplementaryVideos]]) {
    const mixed = extraPages.flatMap(record => record[key].map((item, rank) => ({ item, rank })))
      .sort((a, b) => a.rank - b.rank).map(entry => entry.item);
    media[key] = distinctMedia([...media[key].slice(0, 3), ...mixed, ...media[key].slice(3), ...discovered]);
  }
  if ((media.images.length < MEDIA_TARGET || media.videos.length < MEDIA_TARGET) && articles.length && !signal.aborted) {
    const candidates = articles.filter(item => !seen.has(item.url)).slice(0, 4);
    const found = await Promise.allSettled(candidates.map(page => fetchPublisherMedia(page, subject, signal)));
    const mediaPages = found.filter(entry => entry.status === 'fulfilled').map(entry => entry.value);
    for (const key of ['images', 'videos']) {
      media[key] = distinctMedia([...media[key], ...mediaPages.flatMap(page => page[key].map(item => ({ ...item, relatedTo })))]);
    }
  }
  media.articles = distinctMedia([...media.articles, ...extraPages.flatMap(record => record.article ? [record.article] : [])]);
}

export async function POST(req) {
  const guarded = guardRequest(req, { limit: 30, windowMs: 60_000, key: 'search' });
  if (guarded) return guarded;
  try {
    const { query, relevanceQuery, definitionSubject, definitionIntent, referenceSearch, includeMedia = true, mediaQuery, anchor, strictAnchor = false, freshness = false } = await req.json();
    if (!query?.trim()) return new Response(JSON.stringify({ error: 'Query required', results: [] }), { status: 400 });
    const searchQuery = query.trim();
    const definition = typeof definitionSubject === 'string' ? definitionSubject.trim().slice(0, 100) : '';
    const intent = definition && definitionIntent ? normalizeDefinitionIntent(definitionIntent) : null;
    const topical = Boolean(intent && usesTopicalDefinition(intent));
    const mediaSearchQuery = String(mediaQuery || searchQuery).trim();
    const anchorScope = buildAnchorScope(anchor || mediaSearchQuery);
    const shouldFetchMedia = includeMedia !== false;
    // Definition answers describe one documented referent, so their gallery
    // comes from the same evidence pages used to identify it.
    const searchMediaIndependently = shouldFetchMedia && (!definition || topical);
    const fresh = detectFreshnessIntent(searchQuery, freshness);
    const window = freshnessWindow(searchQuery);

    // A review- or price-specific query can return only third-party articles.
    // Look up the supplied media subject itself so its own gallery is reachable.
    const lookupSubject = shouldFetchMedia && !topical && (anchor || mediaQuery) && anchorScope.phrase &&
      normalizeSearchText(anchorScope.phrase) !== normalizeSearchText(searchQuery);
    const [jina, brave, google, bingWeb, bing, gnews, ddg, ddgHtml, videos, bingImages, instagram, publisherJina, publisherBing, encyclopedia] = await Promise.all([
      searchJina(searchQuery),
      searchBrave(searchQuery, fresh, window),
      searchGoogle(searchQuery, fresh, window),
      searchBingWeb(searchQuery),
      searchBingNews(searchQuery),
      searchGoogleNews(searchQuery),
      searchDDG(searchQuery),
      searchDDGHtml(searchQuery),
      searchMediaIndependently ? searchYouTube(mediaSearchQuery, anchorScope, strictAnchor) : null,
      searchMediaIndependently ? searchBingImages(mediaSearchQuery, anchorScope, strictAnchor) : null,
      searchMediaIndependently && !topical ? searchInstagram(mediaSearchQuery) : null,
      lookupSubject ? searchJina(anchorScope.phrase, { signal: req.signal }) : null,
      lookupSubject ? searchBingWeb(anchorScope.phrase, AbortSignal.any([req.signal, AbortSignal.timeout(5000)])) : null,
      referenceSearch === true && intent?.kind === 'concept' ? encyclopediaDefinitions(definition, intent, req.signal) : null,
    ]);

    const providerGroups = [
      { provider: 'encyclopedia', results: encyclopedia, weight: 1 },
      { provider: 'jina', results: jina, weight: 4 },
      { provider: 'brave', results: brave, weight: 3 },
      { provider: 'google', results: google, weight: 3 },
      { provider: 'duckduckgo-html', results: ddgHtml, weight: 2 },
      { provider: 'duckduckgo', results: ddg, weight: 2 },
      { provider: 'bing-web', results: bingWeb, weight: 1.5 },
      { provider: 'bing-news', results: bing, weight: fresh ? 2.5 : 1 },
      { provider: 'google-news', results: gnews, weight: fresh ? 2.5 : 1 },
    ];
    const rankingQuery = String(relevanceQuery || anchor || searchQuery).trim();
    let results = topical
      ? selectConceptEvidence(providerGroups.flatMap(group => group.results || []), definition, intent)
      : fuseSearchProviders(providerGroups, rankingQuery, 10, definition);
    if (fresh) results = rankFreshResults(results, window);
    else results = results.slice(0, 8);
    const activeProviders = providerGroups.filter((group) => group.results?.length).map((group) => group.provider);
    const source = results.length ? `fused:${activeProviders.join('+')}` : 'none';

    if (strictAnchor && !definition) {
      results = filterByAnchor(results, anchorScope, (r) => `${r.title || ''} ${r.snippet || ''} ${r.url || ''}`, true);
    }

    // Search providers have already resolved these URLs. Avoid blocking the
    // response on a second HEAD request to every result; only enrich media.
    const mediaCandidates = topical ? results : [...results, ...[...(publisherJina || []), ...(publisherBing || []), ...providerGroups.flatMap(group => group.results || [])]
      .filter(item => hasMatchingPublisher([item], anchorScope.phrase))];
    const publisherSubject = definition || (hasMatchingPublisher(mediaCandidates, anchorScope.phrase) ? anchorScope.phrase : '');
    const { pages, entityHost } = selectPublisherPages(mediaCandidates, topical ? '' : publisherSubject);
    const mediaEvidence = definition && !topical ? pages : mediaCandidates;
    // An explainer can use a synonym throughout the article, including its
    // lead image caption. Read its declared media using the selected title.
    const mediaPages = topical ? results.filter(row => isArticleReference(row.url)).slice(0, MEDIA_TARGET) : pages;
    const publisherMedia = shouldFetchMedia
      ? await Promise.all(mediaPages.filter(page => !publisherVideo(page.url))
        .map(page => fetchPublisherMedia(page, topical ? page.title : definition || anchorScope.phrase, req.signal, Boolean(entityHost))))
      : [];
    const sourceImages = publisherMedia.flatMap(media => media.images);
    const sourceVideos = publisherMedia.flatMap(media => media.videos);
    const indexedVideos = shouldFetchMedia
      ? mediaEvidence.map(result => publisherVideo(result.url, result.title, result.url)).filter(Boolean)
      : [];

    let resolvedBingImages = bingImages || [];
    if (searchMediaIndependently && strictAnchor && !sourceImages.length && !resolvedBingImages.length) {
      const resultImageQuery = buildResultAnchoredImageQuery(results, anchorScope, mediaSearchQuery);
      if (resultImageQuery && resultImageQuery !== mediaSearchQuery) {
        const resultAnchoredImages = await searchBingImages(resultImageQuery, anchorScope, true);
        if (Array.isArray(resultAnchoredImages) && resultAnchoredImages.length) {
          resolvedBingImages = resultAnchoredImages;
        }
      }
    }

    const articleMedia = highConfidenceMedia(
      shouldFetchMedia ? mediaEvidence.filter(item => isArticleReference(item.url)) : [],
      anchorScope,
      (item) => `${item.title || ''} ${item.snippet || ''} ${item.url || ''}`,
    ).map((item) => ({
      type: classifyArticle(item),
      title: item.title || '',
      snippet: item.snippet || '',
      url: item.url || '',
      publishedAt: item.publishedAt || '',
      confidence: item.confidence,
    }));

    // Surface media from the retrieved publisher before independent search hits.
    const seenImg = new Set();
    const mergedImages = [];
    const discoveredImages = highConfidenceMedia(
      resolvedBingImages,
      anchorScope,
      (item) => `${item.title || ''} ${item.source || ''} ${item.url || ''}`,
    );
    for (const im of [...sourceImages, ...discoveredImages]) {
      if (!publicMediaUrl(im.url) || !publicMediaUrl(im.source) || !publicMediaUrl(im.thumbnail || im.url) || seenImg.has(im.url)) continue;
      seenImg.add(im.url);
      mergedImages.push(im);
    }

    const seenVid = new Set();
    const mergedVideos = [];
    const discoveredVideos = highConfidenceMedia(
      [...indexedVideos, ...(videos || []), ...(instagram || [])],
      anchorScope,
      (item) => `${item.title || ''} ${item.snippet || ''} ${item.url || ''}`,
    );
    for (const v of [...sourceVideos, ...discoveredVideos]) {
      const key = v.url || v.embed;
      if (!key || seenVid.has(key)) continue;
      seenVid.add(key);
      mergedVideos.push({ ...v, source: v.source || v.url });
    }

    // Exact titles can also belong to songs, companies or artworks. Filter
    // before taking the gallery limit so relevant media have room to appear.
    const evidenceUrls = new Set(mediaPages.map(page => page.url));
    const onTopic = item => !conflictsWithDefinitionTitle(item.title, definition, intent)
      && (!item.platform || isExplanatoryReference(item, definition, intent))
      && (evidenceUrls.has(item.source) || conceptReferenceRelevant(item, definition, intent));
    const topicalMedia = items => distinctMedia(topical ? items.filter(onTopic) : items);
    const media = { videos: topicalMedia(mergedVideos), images: topicalMedia(mergedImages), articles: distinctMedia(articleMedia) };
    if (shouldFetchMedia && topical && results.length && (media.images.length < MEDIA_TARGET || media.videos.length < MEDIA_TARGET)) {
      const signal = AbortSignal.any([req.signal, AbortSignal.timeout(4000)]);
      const [images, clips] = await Promise.all([
        media.images.length < MEDIA_TARGET ? searchBingImages(mediaSearchQuery + ' illustrations', anchorScope, false, signal) : null,
        media.videos.length < MEDIA_TARGET ? searchJina(mediaSearchQuery + ' site:youtube.com/watch', { signal }) : null,
      ]);
      media.images = topicalMedia([...media.images, ...(images || [])]);
      media.videos = distinctMedia([...media.videos, ...(clips || []).filter(onTopic)
        .flatMap(item => {
          const video = publisherVideo(item.url, item.title, item.url);
          return video && !BLOCKED_VIDEO_IDS.has(video.videoId) && isExplanatoryReference(video, definition, intent)
            ? [{ ...video, snippet: item.snippet || '' }] : [];
        })]);
    }
    if (shouldFetchMedia && !topical && pages.length && Object.values(media).some(items => items.length < MEDIA_TARGET)) {
      const subject = definition || anchorScope.phrase || searchQuery;
      // Optional galleries must leave enough of the function lifetime to return
      // the retrieved evidence to the answer, even when a secondary source stalls.
      const signal = AbortSignal.any([req.signal, AbortSignal.timeout(8000)]);
      try {
        await expandMediaCoverage({ media, pages, publisherMedia, mediaEvidence, results, subject, definition, anchorScope, signal });
      } catch (error) {
        if (!signal.aborted) throw error;
        req.signal.throwIfAborted();
      }
    }
    return new Response(JSON.stringify({
      results,
      media,
      source,
      freshness: {
        requested: fresh,
        maxAgeDays: fresh ? window.maxAgeDays : null,
        newestPublishedAt: results.find((result) => result.publishedAt)?.publishedAt || '',
        retrievedAt: new Date().toISOString(),
      },
    }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message, results: [], media: { videos: [], images: [], articles: [] } }), {
      status: 500, headers: { 'Content-Type': 'application/json' },
    });
  }
}
