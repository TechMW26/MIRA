import { normalizeSearchValue, expandCompoundWords } from '../src/services/searchRelevance.js';
import { publicMediaUrl, isArticleReference } from '../src/services/publisherMedia.js';

const COMMON = new Set(('this that these those they their them what which when where with without how into from about ' +
  'available model official source technology technologies project product products company group latest new newest ' +
  'first major more information news events report reports launches launch launched innovation innovations ' +
  'introducing discover introduction overview home homepage learn highlights showcases features future coverage ' +
  'system systems solution solutions platform explained explains science smart guide research study team story ' +
  'image images photo photos diagram diagrams case studies video videos using uses used city cities based designed ' +
  'your people brings marks covers green clean carbon capture digital world global today blog press our meet ' +
  'achieve supports visit real read chapter historic step powered start insights').split(/\s+/));

export function mediaIdentity(subject, pages, collections) {
  const subjectWords = normalizeSearchValue(expandCompoundWords(subject)).split(' ').filter(Boolean);
  const text = [
    ...pages.map(page => page.title || ''),
    ...collections.flatMap(media => [...(media.images || []), ...(media.videos || [])].map(item => item.title || '')),
  ];
  const names = new Map();
  for (const title of new Set(text)) {
    const unique = new Set(title.match(/\b[A-Z][A-Za-z]{3,}\b/g) || []);
    for (const name of unique) {
      const key = name.toLowerCase();
      if (!COMMON.has(key) && !subjectWords.includes(key) && !subjectWords.join('').includes(key)) {
        names.set(key, (names.get(key) || 0) + 1);
      }
    }
  }
  const named = [...names].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const terms = [...new Set(pages.flatMap(page => normalizeSearchValue(page.snippet || '').split(' ')))]
    .filter(word => word.length > 4 && !COMMON.has(word) && !subjectWords.includes(word) && !subjectWords.join('').includes(word));
  return { subjectWords, named, terms };
}

export function matchesCoverage(item, identity, definition) {
  const text = normalizeSearchValue(expandCompoundWords([item.title, item.snippet].filter(Boolean).join(' ')));
  if (!text) return false;
  const words = new Set(text.split(' '));
  const name = identity.subjectWords;
  if (!name.length) return false;
  if (definition) {
    if (!(' ' + text + ' ').includes(' ' + name.join(' ') + ' ') && !words.has(name.join(''))) return false;
    // A same-spelling hit needs an independently observed place, organization,
    // or combination of details from the primary source.
    if (identity.named.length) return words.has(identity.named[0]);
    return identity.terms.filter(word => words.has(word)).length >= 2;
  }
  return name.filter(word => words.has(word)).length >= Math.max(1, Math.ceil(name.length * 0.65));
}

export function relatedArticles(records, identity, definition, relatedTo) {
  const articles = new Map();
  for (const record of records) {
    const url = publicMediaUrl(record?.url);
    if (!isArticleReference(url) || !matchesCoverage(record, identity, definition)) continue;
    const host = new URL(url).hostname;
    if (host === 'news.google.com' || /(?:^|\.)(?:facebook|instagram|linkedin|tiktok|x|twitter|youtube|reddit|pinterest)\.com$/.test(host)) continue;
    if (/\.(?:pdf|jpe?g|webp|png|zip)$/i.test(new URL(url).pathname)) continue;
    articles.set(url, { url, title: record.title, snippet: record.snippet, type: 'article', relatedTo });
  }
  return [...articles.values()];
}
