import { publicMediaUrl, publisherVideo } from './publisherMedia.js';

// Require the media itself to be the object of the request. In phrases like
// "video based AI", "photo editors" or "YouTube analytics" it modifies a noun.
const mediaTarget = /\b(?:videos?|clips?|media|images?|photos?|pictures?|reels?|social posts?|youtube|instagram)\b(?=$|[,.!?;:/]|\s+(?:of|on|about|for|from|with|showing|featuring|related to|that|where|and|or|only|please|thanks)\b)/i;
const mediaAction = /\b(?:show|find|fetch|get|search|check|look up|pull|give|include|add|share|display)\b[^.!?\n]{0,70}/gi;
const substantiveRequest = /\b(?:who|what|why|how|explain|tell me|details?|overview|summari[sz]e|summary|analy[sz]e|analysis|compare|comparison|alternatives?|recommend(?:ations?)?|review|pricing|prices?|costs?|specs?|features?|benefits?|identify|verify|latest|current|news|(?:deep[- ]*)?research|information|info)\b/i;

export function isExplicitMediaSearch(text = '') {
  for (const [clause] of String(text).matchAll(mediaAction)) {
    const target = mediaTarget.exec(clause);
    if (target && !/\b(?:create|generate|edit|make|produce|turn|convert|analy[sz]e|summari[sz]e)\b/i.test(clause.slice(0, target.index))) return true;
  }
  return false;
}

export function isMediaRequest(text = '') {
  const request = String(text || '').trim().replace(/\s+/g, ' ');
  if (!mediaTarget.test(request)) return false;
  if (isExplicitMediaSearch(request)) return true;
  // Also accept short gallery follow-ups such as "more photos please",
  // "videos of this device" and "Anam demo videos".
  return /^(?:(?:please|just|only|more|some|related|relevant|a few|a|an|\d+)\s+)*(?:videos?|clips?|media|images?|photos?|pictures?|reels?|social posts?|youtube|instagram)\b/i.test(request)
    || /\b(?:videos|clips|images|photos|pictures|reels|social posts)(?: please)?[.!?]*$/i.test(request)
      && !/\b(?:create|generate|make|record|edit|draw|write|produce|design|turn|convert|analy[sz]e|summari[sz]e)\b/i.test(request);
}

export function isMediaOnlyRequest(text = '') {
  return isMediaRequest(text) && !substantiveRequest.test(text);
}

// Search results and previously saved messages may both supply gallery items.
// Keep raw embed URLs out of iframe attributes; only supported players are constructed here.
function mediaTitle(value = '') {
  const entities = {
    quot: '"', '#34': '"', '#39': "'", apos: "'", amp: '&', lt: '<', gt: '>',
    ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–',
  };
  return String(value || '').replace(/&(quot|#34|#39|apos|amp|lt|gt|ldquo|rdquo|lsquo|rsquo|mdash|ndash);/gi, (_, name) => entities[name.toLowerCase()])
    .replace(/\s+/g, ' ').trim();
}

function getVideoPlayer(value) {
  if (!value) return null;
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, '');
  const parts = url.pathname.split('/').filter(Boolean);
  const video = publisherVideo(value);
  if (video?.platform === 'youtube') {
    return { type: 'iframe', platform: 'YouTube', url: `https://www.youtube-nocookie.com/embed/${video.videoId}` };
  }
  if (host === 'instagram.com' && ['p', 'reel', 'tv'].includes(parts[0]) && /^[\w-]+$/.test(parts[1] || '')) {
    return { type: 'iframe', platform: 'Instagram', url: `https://www.instagram.com/${parts[0]}/${parts[1]}/embed/` };
  }
  if (url.protocol === 'https:' && video?.platform === 'article') {
    return { type: 'video', url: value };
  }
  return null;
}

export function referenceMediaItems(records, kind) {
  const items = [];
  const seen = new Set();
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || typeof record !== 'object') continue;
    const thumbnail = publicMediaUrl(record.thumbnail);
    const url = publicMediaUrl(record.url) || (kind === 'image' ? thumbnail : '');
    const source = publicMediaUrl(record.source) || publicMediaUrl(record.sourceUrl) || url;
    const embed = publicMediaUrl(record.embed);
    const player = kind === 'video' ? getVideoPlayer(url) || getVideoPlayer(embed) : null;
    const destination = url || source || player?.url;
    if (!destination || (kind === 'image' && !url)) continue;
    const key = player?.url || destination;
    if (seen.has(key)) continue;
    seen.add(key);
    const sourceUrl = source || destination;
    const host = new URL(sourceUrl).hostname.replace(/^www\./, '');
    items.push({
      key, kind, player, url: destination, sourceUrl, host,
      thumbnail: thumbnail || (kind === 'image' ? url : ''),
      title: mediaTitle(record.title) || (kind === 'article' ? host : kind === 'image' ? 'Image' : 'Video'),
    });
  }
  return items;
}

export function publicCitationUrl(value) {
  const url = publicMediaUrl(value);
  if (!url) return '';
  const parsed = new URL(url);
  if (!parsed.hostname.includes('.') && !parsed.hostname.includes(':')) return '';
  const signed = [...parsed.searchParams.keys()].some(key =>
    /^(?:access_token|api[_-]?key|auth(?:orization)?|token|sig(?:nature)?|x-amz-.+|x-goog-.+)$/i.test(key));
  return signed ? '' : url;
}

export function researchSourceUrl(value) {
  const href = publicCitationUrl(value);
  if (!href) return '';
  // Literal brackets in a page path or query can look like an executable MIRA
  // marker when the resulting message is parsed. Preserve IPv6 host brackets.
  const url = new URL(href);
  const safeBrackets = text => text.replaceAll('[', '%5B').replaceAll(']', '%5D');
  return url.origin + safeBrackets(url.pathname + url.search);
}

export function researchSourceLinks(sources) {
  const links = new Map();
  // A fallback citation should point to the passages used for this answer.
  // Title-only cards remain available in the original research gallery.
  const read = sources.filter(source => source?.readForFollowup);
  const excerpts = sources.filter(source => typeof source?.snippet === 'string' && source.snippet.trim() && source.snippet !== source.title);
  const references = read.length ? read : [...excerpts, ...sources];
  for (const source of references) {
    const url = researchSourceUrl(source?.url);
    if (!url || links.has(url)) continue;
    // Source titles are untrusted and can contain MIRA controls or Markdown.
    // Use the validated host as a label and wrap the canonical URL for paths with parentheses.
    const host = new URL(url).hostname.replace(/^www\.|^\[|\]$/g, '');
    links.set(url, `[${host}](<${url}>)`);
    if (links.size === 3) break;
  }
  return [...links.values()].join(' · ');
}

export function canLoadCitedMedia(message = {}) {
  return message.role === 'assistant' && (!message.type || message.type === 'text')
    && !message.isStreaming && !message.isThinkingActive && !message.interrupted && !message.recoveredLocally
    && !message.privateTalio && !message.talioSealed && !message.workspaceHistory && !message.localOnly
    && !message.generatedMedia && !message.image?.length && !message.exportFormat;
}

export async function extractCitedReferenceUrls(message = {}) {
  if (!canLoadCitedMedia(message)) return [];
  const urls = new Set();
  for (const article of Array.isArray(message.media?.articles) ? message.media.articles : []) {
    const url = publicCitationUrl(article?.url);
    if (url) urls.add(url);
  }
  const text = String(message.content || '');
  if (!text.includes('[')) return [...urls];

  // Parse the same Markdown constructs the reader sees. Code, HTML, image
  // syntax and unused link declarations must never cause a media request.
  const { markdownLanguage } = await import('@codemirror/lang-markdown');
  const tree = markdownLanguage.parser.parse(text);
  const definitions = new Map();
  tree.iterate({ enter(node) {
    if (node.name !== 'LinkReference') return;
    const label = node.node.getChild('LinkLabel'), target = node.node.getChild('URL');
    if (label && target) definitions.set(text.slice(label.from, label.to).toLowerCase(), text.slice(target.from, target.to));
  } });
  let sourcesSection = false;
  tree.iterate({ enter(node) {
    const type = node.name;
    if (['Blockquote', 'CodeBlock', 'FencedCode', 'InlineCode', 'HTMLBlock', 'Image', 'LinkReference'].includes(type)) return false;
    const content = () => text.slice(node.from, node.to);
    if (/^(?:ATXHeading|SetextHeading)/.test(type) || type === 'Paragraph') {
      const heading = content().replace(/^[#\s*_]+|[\s*_:]+$/g, '').trim();
      if (/^(?:sources?|references?|citations?|further reading)$/i.test(heading)) sourcesSection = true;
      else if (type !== 'Paragraph') sourcesSection = false;
      else if (node.node.parent?.name === 'Document' && !/^\s*\[/.test(heading)) sourcesSection = false;
    }
    if (type !== 'Link') return;
    const marks = node.node.getChildren('LinkMark');
    if (marks.length < 2) return false;
    const label = text.slice(marks[0].to, marks[1].from).trim();
    const direct = node.node.getChild('URL'), labelRef = node.node.getChild('LinkLabel');
    const ref = labelRef ? text.slice(labelRef.from, labelRef.to) : '';
    const raw = direct ? text.slice(direct.from, direct.to) : definitions.get((ref && ref !== '[]' ? ref : `[${label}]`).toLowerCase());
    const url = publicCitationUrl(raw?.replace(/^<|>$/g, ''));
    if (!url) return false;
    const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    const labelId = label.toLowerCase().replace(/[^a-z0-9]/g, '');
    const before = text.slice(Math.max(text.lastIndexOf('\n', node.from - 1) + 1, node.from - 100), node.from);
    const attributed = /(?:\b(?:source|sources|references?|citation|via|according to|reported by|published by|per)[:\s–—-]+)$/i.test(before);
    if (sourcesSection || attributed || /^\d+$|^(?:source|reference|official (?:site|website))$/i.test(label)
      || label.toLowerCase() === host || labelId === host.split('.')[0].replaceAll('-', '')) urls.add(url);
    return false;
  } });
  return [...urls];
}
