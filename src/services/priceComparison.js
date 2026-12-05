// Only gate current comparisons that explicitly name multiple price inputs.
// Dates, capacity figures, and the time a page was retrieved are not quotes.
const rate = /(?:\p{Sc}|\b(?:INR|USD|GBP|EUR|Rs\.?))\s*\d|\d[\d,.]*\s*(?:\p{Sc}|\b(?:INR|USD|GBP|EUR|rupees?|dollars?|pence|cents?)\b)/iu;
const priceSubjects = /\b([\p{L}-]+)(?:\s+(?:and|vs\.?|versus)\s+([\p{L}-]+))?\s+(?:prices?|rates?|tariffs?)\b/giu;
const generic = /^(?:current|latest|today.s|new|the|their|these|local|national|market|and|at|in|of)$/i;

export function currentPriceComparisonGap(request, sources) {
  if (!/\b(?:current(?:ly)?|today|now|latest|this month)\b/i.test(request)
    || !/\b(?:cheap\w*|compar\w*|costlier|savings?|versus|vs|more expensive)\b/i.test(request)) return '';
  const subjects = [...new Set(Array.from(request.toLowerCase().matchAll(priceSubjects))
    .flatMap(match => match.slice(1, 3)).filter(word => word && !generic.test(word)))];
  if (subjects.length < 2) return '';

  // Keep the subject and quote together. A vendor page may give a battery
  // price and merely mention an unrelated fuel elsewhere in the article.
  const passages = [request, ...sources.filter(source => /^https?:\/\//i.test(source?.url || ''))
    .map(source => String(source.snippet || ''))].flatMap(text => text.split(/;|\n|[.!?](?:\s|$)/)).filter(text => rate.test(text));
  const missing = subjects.filter(subject => {
    const aliases = subject === 'gas' ? 'gas|lpg|png|cng' : subject === 'electricity' ? 'electricity|electric tariff|grid tariff|per kwh' : subject;
    return !passages.some(text => new RegExp(`\\b(?:${aliases})\\b`, 'iu').test(text));
  });
  if (!missing.length) return '';

  const storage = /\bsolar\b/i.test(request) && /\b(?:batter(?:y|ies)|storage)\b/i.test(request)
    ? ' For solar with storage, include the installed battery cost and charging losses when you compare the options.' : '';
  return `I couldn’t verify the current ${missing.join(' and ')} ${missing.length === 1 ? 'rate' : 'rates'} from the available evidence, so I can’t establish which option costs less. Compare what each costs for the same amount of use.${storage} If you share your local rates, their units, and your typical usage, I can work out the break-even point.`;
}
