import { validatePublicHttpUrl } from './publicWebUrl.js';
import { expandCompoundWords, hasMatchingPublisher, normalizeSearchValue } from './searchRelevance.js';

function decode(value = '') {
  return String(value).replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&nbsp;/gi, ' ')
    .replace(/&#x([\da-f]+);/gi, (_, code) => parseInt(code, 16) <= 0x10ffff ? String.fromCodePoint(parseInt(code, 16)) : '')
    .replace(/&#(\d+);/g, (_, code) => Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : '').trim();
}

export function publicMediaUrl(raw, base) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    const url = new URL(decode(raw), base);
    if (!url.hostname.includes('.') && !url.hostname.includes(':')) return '';
    return validatePublicHttpUrl(url.href)?.href || '';
  } catch { return ''; }
}

function attributes(tag) {
  const attrs = Object.create(null);
  for (const match of tag.matchAll(/\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attrs[match[1].toLowerCase()] = decode(match[2] ?? match[3] ?? match[4]);
  }
  return attrs;
}

export function publisherVideo(raw, title, source, thumbnail = '') {
  const url = publicMediaUrl(raw, source);
  if (!url) return null;
  const target = new URL(url);
  const host = target.hostname.replace(/^(?:www\.|m\.)/i, '');
  const id = host === 'youtu.be' ? target.pathname.slice(1)
    : ['youtube.com', 'youtube-nocookie.com'].includes(host)
      ? (target.pathname === '/watch' ? target.searchParams.get('v') : target.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)/)?.[1]) : null;
  if (id && /^[\w-]{11}$/.test(id)) return {
    platform: 'youtube', videoId: id, title, source, url: `https://www.youtube.com/watch?v=${id}`,
    embed: `https://www.youtube.com/embed/${id}`, thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  };
  const instagram = host === 'instagram.com' && target.pathname.match(/^\/(p|reel|tv)\/([\w-]+)\/?(?:embed\/?)?$/);
  if (instagram) return {
    platform: 'instagram', videoId: instagram[2], title, source,
    url: `https://www.instagram.com/${instagram[1]}/${instagram[2]}/`,
    embed: `https://www.instagram.com/${instagram[1]}/${instagram[2]}/embed/`, thumbnail: publicMediaUrl(thumbnail, source),
  };
  if (/\.(?:mp4|webm|ogg|ogv)$/i.test(target.pathname)) {
    return { platform: 'article', url, title, source, thumbnail: publicMediaUrl(thumbnail, source) };
  }
  return null;
}

export function isArticleReference(raw) {
  const value = publicMediaUrl(raw);
  if (!value || publisherVideo(value)) return false;
  const url = new URL(value);
  if (url.hostname === 'news.google.com' && url.pathname.startsWith('/rss/')) return false;
  return !/\.(?:avif|gif|jpe?g|png|svg|webp|zip)$/i.test(url.pathname);
}

// Examine publisher-declared markup as data. Never run scripts or infer media
// URLs from titles. A page's ordinary images must match the requested subject.
export function extractPublisherMedia(html = '', page = {}, anchor = '') {
  const source = publicMediaUrl(page.url);
  if (!source) return { images: [], videos: [] };
  const doc = String(html).slice(0, 500000);
  const images = new Map();
  const videos = new Map();
  const words = normalizeSearchValue(expandCompoundWords(anchor)).split(' ').filter(w => w.length > 1 && !/^(?:the|of|to|by|in|for|on|with|and|is|an|what|about|show|please|images?|videos?|pictures?|photos?|site)$/.test(w));
  const relevant = (value, requireName = false) => {
    const normalized = normalizeSearchValue(expandCompoundWords(value));
    if (!words.length) return Boolean(normalized);
    const tokens = new Set(normalized.split(' '));
    if (words.every(w => tokens.has(w))) return true;
    if (words.length > 1 && normalized.replace(/\s/g, '').includes(words.join(''))) return true;
    return !requireName && words.length > 2 && words.filter(w => tokens.has(w)).length >= Math.ceil(words.length * 0.6);
  };
  const markup = doc.replace(/<!--[\s\S]*?-->|<(script|style|nav|footer)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const meta = Object.create(null);
  for (const [tag] of markup.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attributes(tag);
    if (a.content) meta[(a.property || a.name || '').toLowerCase()] ??= a.content;
  }
  const pageTitle = String(meta['og:title'] || page.title || '').slice(0, 200);
  const namedPublisher = Boolean(anchor && hasMatchingPublisher([page], anchor));
  const peoplePage = namedPublisher && /\/(?:team|people|leadership|founders?)(?:[/-]|$)/i.test(new URL(source).pathname);
  function addImage(raw, caption, declared = false, figure = false, linkedCard = false) {
    const url = publicMediaUrl(raw, source);
    if (!url) return;
    const path = new URL(url);
    const original = path.pathname === '/_next/image' && path.searchParams.get('url');
    const identity = original ? publicMediaUrl(original, url) : url;
    if (!identity) return;
    let filename = new URL(identity).pathname;
    try { filename = decodeURIComponent(filename); } catch {}
    // Interactive maps are composed of individual coordinate tiles. Even
    // when a reader lists them as images, a tile is not a standalone figure.
    const tile = filename.match(/\/(\d{1,2})\/(\d{1,8})\/(\d{1,8})(?:@2x)?\.(?:png|webp|jpe?g)$/i);
    if (tile && +tile[1] <= 24 && +tile[2] < 2 ** +tile[1] && +tile[3] < 2 ** +tile[1]) return;
    if (/(?:^|[\/_. -])(?:bg|background)(?:[\/_. -]|$)/i.test(filename)) return;
    const text = `${caption || ''} ${filename}`;
    if (/(?:^|[\s/_.-])(?:logos?|favicons?|avatars?|icons?|pixel|tracking|sprite|placeholder|spacer|banner[-_ ]ad)(?:[\s/_.-]|$)/i.test(text)
      || /\.(?:js|css|svg)$/i.test(filename)) return;
    const genericPreview = /(?:^|\/)(?:og[-_]?image|opengraph[-_]?image|social[-_](?:card|share|preview))\b/i.test(filename);
    if (genericPreview && new URL(identity).hostname !== new URL(source).hostname) return;
    // An image-only link to another page is often a navigation or brand
    // tile. A partial company-name match alone cannot identify it as a photo.
    const match = relevant(text, linkedCard || /\b(?:group|company|corporation|association)\s*$/i.test(anchor));
    // A captioned editorial photo on the entity's own site can depict a
    // person or event whose caption does not repeat the publisher's name.
    const publisherFigure = namedPublisher && figure && /[\p{L}]{3}/u.test(caption) && !/^(?:photo|image|figure|slide|picture)(?:\s*\d+)?$/i.test(caption.trim());
    if (!match && !publisherFigure && !(declared && relevant(pageTitle))) return;
    const score = publisherFigure ? 5 : match ? (declared ? 3 : 4) : 1;
    if ((images.get(identity)?.score || 0) >= score) return;
    images.set(identity, {
      score, genericPreview,
      item: { url, thumbnail: url, title: (caption || pageTitle).slice(0, 200), source, confidence: match || publisherFigure ? 1 : 0.8 },
    });
  }
  function addVideo(raw, caption, thumbnail, declared = false) {
    const item = publisherVideo(raw, (caption || pageTitle).slice(0, 200), source, thumbnail);
    if (!item || !relevant(caption || (declared ? pageTitle : ''))) return;
    videos.set(item.url, { ...item, confidence: 1 });
  }
  addImage(meta['og:image:secure_url'] || meta['og:image'] || meta['twitter:image'], meta['og:image:alt'] || pageTitle, true);
  addVideo(meta['og:video:secure_url'] || meta['og:video:url'] || meta['og:video'], pageTitle, meta['og:image'], true);
  const linkedCards = new Set();
  for (const link of markup.matchAll(/<a\b([^>]*)>\s*(<img\b[^>]*>)\s*<\/a>/gi)) {
    const href = publicMediaUrl(attributes('<a ' + link[1] + '>').href, source);
    if (href && !/\.(?:avif|gif|jpe?g|png|webp)$/i.test(new URL(href).pathname)) linkedCards.add(link[2]);
  }
  const figureCaptions = new Map();
  for (const [figure] of markup.matchAll(/<figure\b[^>]*>[\s\S]*?<\/figure>/gi)) {
    const caption = figure.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i)?.[1];
    if (caption) for (const [tag] of figure.matchAll(/<(?:img|iframe|video)\b[^>]*>/gi)) {
      figureCaptions.set(tag, decode(caption.replace(/<[^>]*>/g, ' ')));
    }
  }
  for (const match of markup.matchAll(/<(?:iframe|img|video)\b[^>]*>/gi)) {
    const tag = match[0];
    const a = attributes(tag);
    if (tag.toLowerCase().startsWith('<img')) {
      if (Number.parseInt(a.width, 10) < 50 || Number.parseInt(a.height, 10) < 40) continue;
      const srcset = a['data-srcset'] || a.srcset;
      const src = [a['data-src'], a['data-original'], a.src, srcset?.split(',').at(-1)?.trim().split(/\s+/)[0]].find(value => publicMediaUrl(value, source));
      // Team directories also label portraits with an immediately following
      // heading. Stop at the next text, image or link to avoid borrowing names.
      const following = peoplePage && markup.slice(match.index + tag.length, match.index + tag.length + 900);
      const heading = following && following.match(/^\s*(?:<\/?(?:div|span|figure|picture)\b[^>]*>\s*)*<h[2-5]\b[^>]*>([^<]{3,100})<\/h[2-5]>/i)?.[1];
      const label = figureCaptions.get(tag) || (heading && decode(heading));
      const caption = [a.alt || a.title, label].filter(Boolean).join(' — ');
      addImage(src, caption, false, Boolean(label), linkedCards.has(tag));
    } else {
      addVideo(a.src, a.title || a['aria-label'] || figureCaptions.get(tag), a.poster);
    }
  }
  for (const match of markup.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const a = attributes('<a ' + match[1] + '>');
    const caption = a.title || a['aria-label'] || decode(match[2].replace(/<[^>]*>/g, ' '));
    addVideo(a.href, caption);
  }
  for (const match of markup.matchAll(/<video\b([^>]*)>([\s\S]*?)<\/video>/gi)) {
    const a = attributes('<video ' + match[1] + '>');
    const nested = match[2].match(/<source\b[^>]*>/i)?.[0] || '';
    // A featured clip often uses a nearby editorial headline as its caption.
    const following = /\bcontrols\b/i.test(match[1]) && markup.slice(match.index + match[0].length, match.index + match[0].length + 1100);
    const heading = following && following.match(/<h[2-4]\b[^>]*>([^<]{4,230})<\/h[2-4]>/i)?.[1];
    addVideo(attributes(nested).src, a.title || a['aria-label'] || decode(heading || ''), a.poster);
  }
  // Structured data is often available even when the visible page uses client rendering.
  for (const match of doc.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let root;
    try { root = JSON.parse(match[1]); } catch { continue; }
    const queue = Array.isArray(root) ? root.slice() : [root];
    for (let i = 0; i < queue.length && i < 100; i++) {
      const node = queue[i];
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node['@graph'])) queue.push(...node['@graph'].slice(0, 100));
      const types = [node['@type']].flat().filter(type => typeof type === 'string');
      if (types.some(type => /^(?:Product|Article|NewsArticle|BlogPosting|ImageObject|VideoObject)$/i.test(type))) {
        const caption = typeof node.name === 'string' ? node.name : pageTitle;
        for (const image of [node.image].flat()) addImage(typeof image === 'string' ? image : image?.contentUrl || image?.url, caption, true);
        if (types.includes('ImageObject')) addImage(node.contentUrl || node.url, caption);
        if (types.includes('VideoObject')) addVideo(node.embedUrl || node.contentUrl, caption, [node.thumbnailUrl].flat()[0], true);
        if (node.video) queue.push(...[node.video].flat().slice(0,10));
      }
    }
  }
  // Reader summaries expose rendered media on sites whose initial HTML is an
  // application shell. These maps contain publisher links, never generated URLs.
  for (const [caption, url] of Object.entries(page.images || {})) addImage(url, caption);
  for (const [caption, url] of Object.entries(page.links || {})) addVideo(url, caption);
  const candidates = [...images.values()];
  const subjectImages = candidates.filter(image => !image.genericPreview);
  return {
    images: (subjectImages.length ? subjectImages : candidates).sort((a, b) => b.score - a.score).map(({ item }) => item),
    videos: [...videos.values()],
  };
}

export const MEDIA_TARGET = 5;
export const MEDIA_MAX = 10;

export function distinctMedia(items) {
  const seen = new Set();
  return items.filter(item => {
    const value = publicMediaUrl(item?.url);
    if (!value) return false;
    const u = new URL(value);
    if (/^(?:(?:www\.|m\.)?youtube(?:-nocookie)?\.com|youtu\.be)$/i.test(u.hostname)) {
      const video = publisherVideo(u.href);
      if (video) u.href = video.url;
    }
    if (u.pathname === '/_next/image' && u.searchParams.get('url')) {
      const original = publicMediaUrl(u.searchParams.get('url'), value);
      if (original) u.href = original;
    }
    for (const key of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$)/i.test(key)) u.searchParams.delete(key);
    if (/\.(?:png|jpe?g|webp|avif)$/i.test(u.pathname)) {
      // Mobile and desktop crops of one editorial image share a gallery slot.
      const name = u.pathname.replace(/(?:%20|[._ -])+(?:mobile|desktop)(?:(?:%20| )?\(\d+\))?(?=\.[^.]+$)/i, '');
      if (name !== u.pathname) u.pathname = name;
      u.searchParams.delete('dpl');
    }
    const key = u.href.replace(/\/$/, '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, MEDIA_MAX);
}
