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
    if (subject && subject.length <= 100 && subject.split(' ').length <= 8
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
