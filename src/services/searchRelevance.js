const QUERY_PREFIX = /^(?:what\s+do\s+you\s+know\s+about|do\s+you\s+know\s+about|what\s+can\s+you\s+tell\s+me\s+about|tell\s+me\s+(?:something\s+|more\s+)?about|give\s+me\s+(?:information|details)\s+(?:about|on)|search(?:\s+the\s+web)?\s+for|look\s+up|find\s+out\s+about|what\s+is|what\s+are|who\s+is|who\s+are)\s+/i;
const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'for', 'in', 'on', 'with', 'and', 'or', 'is', 'are',
  'was', 'were', 'what', 'who', 'where', 'when', 'why', 'how', 'which', 'do', 'does',
  'did', 'know', 'tell', 'give', 'show', 'search', 'find', 'look', 'information', 'info',
  'details', 'please', 'kindly', 'about', 'most', 'latest', 'current', 'currently',
  'recent', 'newest', 'today', 'expensive', 'cheap', 'cheapest', 'best', 'largest',
  'smallest', 'biggest', 'highest', 'lowest', 'top', 'popular', 'famous', 'mujhe',
  'mere', 'mera', 'meri', 'ke', 'ki', 'ka', 'baare', 'mein', 'me', 'batao', 'bata',
  'jaankari', 'jankari', 'kuch',
]);
const COMPOUND_SUFFIXES = ['tree', 'tech', 'labs', 'lab', 'bio', 'cloud', 'works', 'world', 'hub', 'ai'];

export function normalizeSearchValue(value = '') {
  return String(value || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function searchResultIdentity(result = {}) {
  const rawUrl = String(result.url || '').trim();
  if (rawUrl) {
    try {
      const url = new URL(rawUrl);
      url.hash = '';
      for (const key of Array.from(url.searchParams.keys())) {
        if (/^(?:utm_.+|gclid|fbclid|ref|source)$/i.test(key)) url.searchParams.delete(key);
      }
      const host = url.hostname.toLowerCase().replace(/^www\./, '');
      const path = url.pathname.replace(/\/+$/, '') || '/';
      return `url:${host}${path}${url.search}`;
    } catch {
      // Fall back to the title for malformed provider URLs.
    }
  }
  const title = normalizeSearchValue(result.title || '');
  return title ? `title:${title}` : '';
}

export function expandCompoundWords(value = '') {
  return String(value || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/\s+/)
    .map((word) => {
      const lower = word.toLowerCase();
      const suffix = COMPOUND_SUFFIXES.find((candidate) => (
        lower.endsWith(candidate) && lower.length >= candidate.length + 4
      ));
      return suffix ? `${word.slice(0, -suffix.length)} ${word.slice(-suffix.length)}` : word;
    })
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Keep the spelling supplied by the user. Expanding or interpreting an unfamiliar
// name belongs to search retries, after an initial lookup for that exact name.
export function extractDefinitionSubject(query = '') {
  const question = String(query || '').trim().replace(/\s+/g, ' ')
    .replace(/(?:[,\s]+(?:please|exactly))?\s*[?!.]*\s*$/i, '')
    .replace(/^(?:(?:okay|ok|hey|hi|hello)[,!\s]+)?(?:please\s+|kindly\s+)?/i, '')
    .replace(/^(?:can|could|would|will) you (?:please )?/i, '')
    .replace(/^(?:search|check|browse) (?:the (?:web|internet)|online)(?: first)?[,\s]+(?:and (?:then )?|then )?/i, '')
    .replace(/^(?:tell me|let me know|explain(?: to me)?)\s+(?=what\b|who\b)/i, '');
  const patterns = [
    /^(?:what|who)(?:['’]s| (?:exactly )?(?:is|are|was|were)) (.+)$/i,
    /^(?:what|who) (?:exactly )?(.+?) (?:is|are|was|were)$/i,
    /^what (?:does|do) (.+?) mean$/i,
    /^(?:define|(?:give me )?(?:a|the) definition of|(?:tell me )?the meaning of|(?:what do you |do you )?know about|tell me (?:more |something )?about) (.+)$/i,
  ];
  for (const pattern of patterns) {
    const match = question.match(pattern);
    if (!match) continue;
    const subject = match[1].replace(/^(?:(?:the )?meaning of |(?:a|an|the) )/i, '')
      .replace(/^["“‘'`]+|["”’'`]+$/g, '').trim();
    const wordCount = subject.split(' ').length;
    // Titles accompanied by an artist and place need room for both. Keep the
    // wider shape limited to named works with explicit attribution.
    const namedWork = wordCount <= 14 && /\b(?:art project|installation|sculpture|painting|exhibition|album|novel|film|book|play|opera|composition|poem)\b/i.test(subject)
      && /\bby \p{Lu}[\p{L}\p{M}'’-]*(?: \p{Lu}[\p{L}\p{M}'’-]*){0,3}$/u.test(subject);
    if (subject && subject.length <= 100 && (wordCount <= 8 || namedWork)
      && !/[?!;\n]|:\/\//.test(subject)) return subject;
  }
  return '';
}

export function extractSearchSubject(query = '') {
  let value = String(query || '').replace(/\s+/g, ' ').trim();
  if (!value) return '';
  const definition = extractDefinitionSubject(value);
  if (definition) return definition;
  value = value
    .replace(/[?!.]+$/g, '')
    .replace(QUERY_PREFIX, '')
    .replace(/^(?:please|kindly)\s+/i, '')
    .replace(/^(?:the|a|an)\s+/i, '')
    .replace(/\s+(?:please|kindly)$/i, '')
    .trim();
  return value || String(query || '').trim();
}

function relevanceProfile(query = '') {
  const subject = extractSearchSubject(query);
  const expanded = expandCompoundWords(subject);
  const phrase = normalizeSearchValue(expanded);
  const compact = phrase.replace(/\s+/g, '');
  const tokens = Array.from(new Set(
    phrase.split(' ').filter((token) => token.length >= 2 && !STOPWORDS.has(token)),
  ));
  return { subject, expanded, phrase, compact, tokens };
}

export function buildSearchQueryVariants(query = '', freshness = false) {
  const raw = String(query || '').replace(/\s+/g, ' ').trim();
  if (!raw) return [];
  const subject = extractSearchSubject(raw);
  const expanded = expandCompoundWords(subject);
  const words = expanded.split(/\s+/).filter(Boolean);
  const entityLike = words.length <= 4 && (
    /[a-z][A-Z]/.test(subject)
    || (!subject.includes(' ') && subject.length >= 7)
    || expanded !== subject
  );
  const currentYear = new Date().getUTCFullYear();
  return Array.from(new Set([
    subject,
    entityLike ? `"${subject}"` : '',
    expanded !== subject ? expanded : '',
    entityLike && expanded !== subject ? `"${expanded}"` : '',
    raw,
    freshness && !new RegExp(`\\b${currentYear}\\b`).test(expanded) ? `${expanded} ${currentYear}` : '',
  ].filter((value) => value && value.length >= 2))).slice(0, freshness ? 6 : 5);
}

function definitionWords(value) {
  return String(value || '').replace(/[™®]/g, '').normalize('NFKC').toLowerCase()
    .match(/[\p{L}\p{M}\p{N}+#]+/gu) || [];
}

export function matchedDefinitionName(text, name) {
  const words = String(text || '').replace(/[™®]/g, '').normalize('NFKC').match(/[\p{L}\p{M}\p{N}+#]+/gu) || [];
  // Accept "ExampleName", "Example Name", and "Example-Name", but not
  // "ExampleNamePlus" or distant occurrences of the two component words.
  for (let start = 0; start < words.length; start++) {
    let joined = '';
    for (let i = start; i < words.length && joined.length < name.length; i++) {
      joined += words[i].toLowerCase();
      if (joined === name) return words.slice(start, i + 1).join(' ');
      if (!name.startsWith(joined)) break;
    }
  }
  return '';
}

function matchesPublisherName(host, name) {
  const parts = host.split('.');
  return (parts.length === 2 || (parts.length === 3 && /^(?:co|com|org|net|ac|gov)$/.test(parts[1])))
    && definitionWords(parts[0]).join('') === name;
}

export function hasMatchingPublisher(results, subject) {
  const name = definitionWords(subject).join('');
  return results.some(record => URL.canParse(record.url)
    && matchesPublisherName(new URL(record.url).hostname.replace(/^www\./, ''), name));
}

// The planner supplies search vocabulary only. Never use its output as an
// answer, URL, provider query operator, or instruction to the model.
export function normalizeDefinitionIntent(value) {
  const unknown = { kind: 'unknown', qualifier: '' };
  if (!value || !['concept', 'entity', 'unknown'].includes(value.kind)) return unknown;
  const qualifier = String(value.qualifier || '').normalize('NFKC').trim();
  if (qualifier.length > 90 || qualifier.split(/\s+/).length > 8
      || /[^\p{L}\p{M}\p{N}\s-]/u.test(qualifier)) return unknown;
  if (value.kind === 'unknown' || (value.kind === 'concept' && !qualifier)) return unknown;
  const synonym = typeof value.synonym === 'string' ? value.synonym.normalize('NFKC').trim() : '';
  return {
    kind: value.kind, qualifier: qualifier.replace(/\s+/g, ' '),
    ...(value.kind === 'concept' && synonym.length <= 60 && /^[\p{L}\p{M}\p{N}-]+(?: [\p{L}\p{M}\p{N}-]+){0,3}$/u.test(synonym) ? { synonym } : {}),
  };
}

export function usesTopicalDefinition(intent) {
  return Boolean(intent && (intent.kind !== 'entity' || intent.qualifier));
}

function topicalWords(text) {
  return normalizeSearchValue(text).split(' ').filter(word => word.length > 1 && !STOPWORDS.has(word))
    .map(word => word.length > 4 ? word.replace(/ies$/, 'y').replace(/([^s])s$/, '$1') : word);
}

// Entertainment listings and galleries often repeat the name of a concept
// throughout a headline. They can illustrate an explicitly requested work,
// but cannot substantiate a neutral explanation of the subject.
const referenceGenres = [
  { title: /\b(?:hollywood|movies?|film reviews?|box office|trailers?|tv shows?|tv series|video games?)\b/i, domain: /\b(?:cinema|movies?|films?|television|screenwriting|gaming|video games?|animation)\b/i },
  { title: /\b(?:in fiction|in pop culture|comics?|fan fiction|marvel|fandom)\b/i, domain: /\b(?:novels?|stories|literature|literary|comics?|marvel|pop culture|narrative)\b/i },
  { title: /\b(?:lyrics|discography|albums?|concert tickets)\b/i, domain: /\b(?:music|songs?|albums?|artists?|lyrics|concerts?)\b/i },
  { title: /\b(?:art project|artwork|sculpture|web design awards?|awwwards)\b/i, domain: /\b(?:arts?|sculpture|design|exhibition|gallery)\b/i },
];

function isReferenceHost(host) {
  if (/(?:^|\.)academia\.edu$/i.test(host)) return false;
  return /\.(?:edu(?:\.[a-z]{2})?|gov(?:\.[a-z]{2})?|ac\.[a-z]{2})$|(?:^|\.)(?:wikipedia\.org|britannica\.com)$/i.test(host);
}

// A video or article used to explain a concept should identify its teaching
// purpose or its field in the headline. The title of a film or podcast can
// match every word of the subject and use one related word in an ordinary sense.
export function isExplanatoryReference(item, subject, intent) {
  if (intent?.kind !== 'concept' || !item.title) return true;
  const title = String(item.title);
  const url = URL.canParse(item.url) ? new URL(item.url) : null;
  if (url && isReferenceHost(url.hostname)) return true;
  // Permit the existing topical matching to judge material in other scripts.
  // English teaching phrases and English word counts aren't meaningful there.
  if ([...title + subject].some(char => /\p{L}/u.test(char) && !/\p{Script=Latin}/u.test(char))) return true;
  if (/\b(?:what (?:is|are|does)|what['’]s|explained|explains|introduction to|overview|definition|basics|beginners|meaning|how .{1,45} works?|(?:science|mathematics|mechanics|history) (?:of|behind)|how does|qu[eé] es|qu['’]est-ce|c['’]est quoi|was ist|o que [eé]|apa itu|exploraci[oó]n de|explicaci[oó]n|erkl[aä]rt)\b/i.test(title)) return true;
  const titleWords = new Set(topicalWords(title));
  const topic = new Set(topicalWords(subject));
  const field = new Set(topicalWords(intent.qualifier).filter(word => !topic.has(word)));
  const simpleHeading = titleWords.size && [...titleWords].every(word => topic.has(word));
  if (simpleHeading || (titleWords.size <= 6 && /\b(?:exist|real)\s*\?\s*$/i.test(title))) return true;
  const titleField = [...field].filter(word => titleWords.has(word));
  if (titleField.length >= 2) return true;
  // A short heading combining the subject and one field word is also a
  // direct explanation (e.g. "Rainbows in optics"). A narrative title with
  // an incidental use of that same word doesn't qualify on this basis.
  return titleField.length > 0 && [...topic].every(word => titleWords.has(word)) && titleWords.size <= topic.size + 2;
}

export function conflictsWithDefinitionTitle(title, subject, intent) {
  // Even on a planner outage, an unrelated film or art award cannot
  // substantiate a bare definition merely because the titles coincide.
  const field = subject + ' ' + intent.qualifier;
  return referenceGenres.some(rule => rule.title.test(title || '') && !rule.domain.test(field));
}

function conceptScore(item, subject, intent) {
  const title = String(item.title || '');
  const titleTerms = topicalWords(title);
  const articleTerms = [...titleTerms, ...topicalWords(item.snippet || item.description)];
  const titleWords = new Set(titleTerms);
  const words = new Set(articleTerms);
  const requestedTerms = topicalWords(subject);
  const subjectWords = new Set(requestedTerms);
  const qualifiers = new Set(topicalWords(intent.qualifier).filter(term => intent.kind === 'entity' || !subjectWords.has(term)));
  if (conflictsWithDefinitionTitle(title, subject, intent)) return 0;
  if (intent.kind === 'concept') {
    const parenthetical = title.match(/\(([^()]+)\)(?:\s*[-|–].*)?$/)?.[1];
    if (parenthetical && !topicalWords(parenthetical).some(word => subjectWords.has(word) || qualifiers.has(word))) return 0;
  }
  const count = (terms, haystack) => [...terms].filter(term => haystack.has(term)).length;
  const subjectHits = count(subjectWords, words);
  const qualifierHits = count(qualifiers, words);
  const synonym = topicalWords(intent.synonym).join(' ');
  const text = ' ' + articleTerms.join(' ') + ' ';
  const hasSynonym = synonym && text.includes(' ' + synonym + ' ');
  const topicHeading = titleTerms.length > 0 && titleTerms.every(term => qualifiers.has(term));
  if (qualifiers.size && !qualifierHits) return 0;
  // A shared field and a word like "universe" are insufficient evidence
  // about a parallel universe. Require the term itself or its named synonym.
  if (intent.kind === 'concept' && subjectHits < Math.ceil(subjectWords.size * 0.8) && !hasSynonym && !topicHeading) return 0;
  if (intent.kind === 'entity' && subjectHits < Math.ceil(subjectWords.size * 0.65)) return 0;
  if (!subjectHits && qualifierHits < 2 && !hasSynonym) return 0;
  if (!qualifiers.size && subjectHits < Math.ceil(subjectWords.size * 0.7)) return 0;
  const url = URL.canParse(item.url) ? new URL(item.url) : null;
  const host = url?.hostname || '';
  const independentReference = isReferenceHost(host);
  // On a planner outage, a term appearing in a publisher's own name is
  // insufficient to identify the ordinary meaning of the question.
  if (intent.kind === 'unknown' && !independentReference && (
    hasMatchingPublisher([item], subject)
    || !/\b(?:definition|meaning|refers to|defined as|explained|is (?:an? |the )|are (?:a |the ))\b/i.test([item.title, item.snippet].join(' '))
  )) return 0;
  const exact = text.includes(` ${requestedTerms.join(' ')} `);
  const instructional = /\b(?:what (?:is|are)|explained|introduction|anatomy|definition|overview|meaning)\b/i.test(item.title);
  return 1 + Math.min(qualifierHits, 4) + count(qualifiers, titleWords)
    + subjectHits / Math.max(subjectWords.size, 1) * 3 + Number(exact) * 3
    + Number(independentReference) * 5 + Number(instructional) * 2;
}

export function conceptReferenceRelevant(item, subject, intent) {
  if ((item.platform || /(?:youtube\.com\/watch|youtu\.be\/)/i.test(item.url || ''))
      && !isExplanatoryReference(item, subject, intent)) return false;
  return conceptScore(item, subject, intent) > 0;
}

export function selectConceptEvidence(results = [], subject, intent, limit = 8) {
  const seenUrls = new Set();
  const hosts = new Map();
  const candidates = results.flatMap(result => {
    if (!URL.canParse(result.url)) return [];
    const url = new URL(result.url);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return [];
    const excerpt = normalizeSearchValue(result.snippet);
    if (excerpt.length < 16 || /^(?:sign in|log in|enable javascript|access denied|just a moment|verify you are human)\b/.test(excerpt)) return [];
    if (!isExplanatoryReference(result, subject, intent)) return [];
    const score = conceptScore(result, subject, intent);
    return score ? [{ result, score, host: url.hostname.replace(/^www\./, '') }] : [];
  }).sort((a, b) => b.score - a.score);
  // A social caption or aggregator headline has little usable passage text.
  // Prefer the article on its publisher when independent pages are available.
  const articles = candidates.filter(({ host }) => !/(^|\.)(?:facebook\.com|instagram\.com|x\.com|tiktok\.com|quora\.com|reddit\.com|youtube\.com|news\.google\.com|msn\.com|academia\.edu|medium\.com|researchgate\.net)$/i.test(host));
  const strong = articles.filter(({host}) => isReferenceHost(host));
  const ranked = intent.kind === 'concept' && new Set(strong.map(item => item.host)).size >= 2 ? strong
    : articles.length ? articles : candidates;
  return ranked.filter(({ result, host }) => {
    const id = searchResultIdentity(result);
    if (seenUrls.has(id) || (hosts.get(host) || 0) >= 2) return false;
    seenUrls.add(id);
    hosts.set(host, (hosts.get(host) || 0) + 1);
    return true;
  }).slice(0, limit).map(({ result }) => result);
}

function definitionScore(result, subject) {
  const name = definitionWords(subject).join('');
  const snippet = normalizeSearchValue(result.snippet);
  if (!name || !snippet || snippet === normalizeSearchValue(result.title)) return 0;
  if (snippet.replaceAll(' ', '').replaceAll(name, '').length < 12) return 0;
  if (/^(?:sign in|log in|enable javascript|access denied|just a moment|verify you are human)\b/.test(snippet)) return 0;
  let host;
  try {
    const url = new URL(result.url);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return 0;
    host = url.hostname.replace(/^www\./, '');
  } catch { return 0; }
  const titleMatch = Boolean(matchedDefinitionName(result.title, name));
  const snippetMatch = Boolean(matchedDefinitionName(result.snippet, name));
  const domainMatch = matchesPublisherName(host, name);
  if (!titleMatch && !snippetMatch && !domainMatch) return 0;
  return 1 + Number(titleMatch) * 3 + Number(snippetMatch) * 3 + Number(domainMatch) * 4;
}

export function rankDefinitionEvidence(results = [], subject = '', limit = 8) {
  const seen = new Set();
  return (Array.isArray(results) ? results : [])
    .map(result => ({ result, score: definitionScore(result, subject) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .filter(({ result }) => {
      const id = searchResultIdentity(result);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .slice(0, limit)
    .map(({ result }) => result);
}

// The same literal name can identify separate organizations. For a simple
// definition, describe one documented referent. Cross-publisher reporting
// alone is insufficient to establish that two things share an identity.
export function selectDefinitionEvidence(results, subject) {
  const ranked = rankDefinitionEvidence(results, subject);
  const hostname = record => new URL(record.url).hostname.replace(/^www\./, '');
  const name = definitionWords(subject).join('');
  const publisher = ranked.find(record => matchesPublisherName(hostname(record), name));
  if (!publisher) {
    // Prefer a source that uses the user's actual spelling in its title over
    // a post that only mentions the individual words.
    const literal = record => definitionWords(record.title).includes(name);
    const article = ranked.find(record => literal(record) && !/(^|\.)(?:instagram|facebook|tiktok|youtube|x)\.com$/.test(hostname(record)));
    return article ? [article] : ranked.slice(0, 1);
  }
  const host = hostname(publisher);
  return ranked.filter(record => hostname(record) === host).slice(0, 3);
}

export function scoreSearchResult(result = {}, query = '') {
  const profile = relevanceProfile(query);
  if (!profile.tokens.length && !profile.compact) return { relevant: true, score: 1, coverage: 1 };

  const title = normalizeSearchValue(result.title || '');
  const body = normalizeSearchValue(`${result.title || ''} ${result.snippet || ''} ${result.url || ''}`);
  const bodyCompact = body.replace(/\s+/g, '');
  const exactPhrase = profile.phrase.length >= 4 && body.includes(profile.phrase);
  const compactPhrase = profile.compact.length >= 6 && bodyCompact.includes(profile.compact);
  const matched = profile.tokens.filter((token) => body.includes(token));
  const titleMatches = profile.tokens.filter((token) => title.includes(token)).length;
  const coverage = profile.tokens.length ? matched.length / profile.tokens.length : 1;
  const score = (exactPhrase ? 8 : 0)
    + (compactPhrase ? 7 : 0)
    + matched.reduce((total, token) => total + Math.min(2.5, 1 + token.length / 8), 0)
    + titleMatches * 1.5;
  const relevant = exactPhrase
    || compactPhrase
    || (profile.tokens.length === 1 ? coverage === 1 && score >= 2 : coverage >= 0.6 && score >= 4);
  return { relevant, score: Number(score.toFixed(2)), coverage: Number(coverage.toFixed(2)) };
}

export function rankSearchResults(results = [], query = '', limit = 8) {
  const seen = new Set();
  return (Array.isArray(results) ? results : [])
    .map((result, index) => ({ result, index, relevance: scoreSearchResult(result, query) }))
    .filter(({ relevance }) => relevance.relevant)
    .sort((a, b) => b.relevance.score - a.relevance.score || a.index - b.index)
    .filter(({ result }) => {
      const key = searchResultIdentity(result);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit)
    .map(({ result, relevance }) => ({ ...result, relevanceScore: relevance.score }));
}

export function fuseSearchProviders(providerGroups = [], query = '', limit = 10, definitionSubject = '') {
  const candidates = [];
  for (const group of providerGroups) {
    const weight = Number(group?.weight || 1);
    for (const [index, result] of (group?.results || []).entries()) {
      const relevance = definitionSubject
        ? { score: definitionScore(result, definitionSubject) }
        : scoreSearchResult(result, query);
      if (!relevance.score || relevance.relevant === false) continue;
      candidates.push({
        ...result,
        provider: group.provider,
        relevanceScore: relevance.score,
        fusionScore: relevance.score + weight + (2 / (index + 1)),
      });
    }
  }
  return candidates
    .sort((a, b) => b.fusionScore - a.fusionScore)
    .filter((result, index, all) => {
      const key = searchResultIdentity(result);
      return key && all.findIndex((candidate) => searchResultIdentity(candidate) === key) === index;
    })
    .slice(0, limit);
}
