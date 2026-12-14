import { researchSourceLinks } from './referenceMedia.js';
import { isSearchResultRelevant } from './webSearch.js';
import { isAssistantIdentityQuestion } from './contextPolicy.js';

const IDENTITY_QUESTION_RE = /\b(who (?:made|built|created|powers) you|what model)\b/i;
// Results being present proves retrieval succeeded, not that a claim is verified.
const EMPTY_RETRIEVAL_CLAIM_RE = /\b(?:search (?:returned|produced|yielded) (?:zero|no) results|no (?:search )?results (?:were (?:returned|provided)|came back))\b/i;
const ACCESS_DENIAL_RE = /\bI (?:cannot|can['’]?t|am unable to) (?:browse|search) (?:the (?:web|internet)|online)\b/i;

function normalizeRepetitionBlock(value = '') {
  return String(value || '')
    .toLowerCase()
    .replace(/[`*_>#\[\](){}]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function removeResponseRepetition(answer = '') {
  const blocks = String(answer || '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const kept = [];
  const seen = new Set();
  let removedDuplicate = false;

  blocks.forEach((block) => {
    const trimmed = block.trim();
    if (!trimmed) return;

    // Generated code and quoted source material may intentionally repeat.
    if (trimmed.includes('```')) {
      kept.push(trimmed);
      return;
    }

    const normalized = normalizeRepetitionBlock(trimmed);
    if (normalized.length >= 40 && seen.has(normalized)) {
      removedDuplicate = true;
      return;
    }

    kept.push(trimmed);
    if (normalized.length >= 40) seen.add(normalized);
  });

  // Models often stop halfway through one final copy of a repeated block.
  if (removedDuplicate && kept.length > 1) {
    const finalBlock = normalizeRepetitionBlock(kept.at(-1));
    const isRepeatedFragment = finalBlock.length >= 12
      && Array.from(seen).some((block) => block !== finalBlock && block.startsWith(finalBlock));
    if (isRepeatedFragment) kept.pop();
  }

  return kept.join('\n\n').trim();
}

export function assessResponseQuality({
  answer = '',
  userQuery = '',
  searchData = null,
  searchQuery = '',
} = {}) {
  const text = String(answer || '').trim();
  const reasons = [];
  const grounded = Array.isArray(searchData?.results) && searchData.results.length > 0;
  const evidenceRelevant = grounded && isSearchResultRelevant(searchData, searchQuery || userQuery);
  const identityRequested = isAssistantIdentityQuestion(userQuery) || IDENTITY_QUESTION_RE.test(userQuery);

  if (!text) reasons.push('empty-answer');
  if (!identityRequested && /^\s*i(?:'m| am) mira\b/i.test(text)) {
    reasons.push('irrelevant-identity-introduction');
  }
  if (grounded && ACCESS_DENIAL_RE.test(text)) reasons.push('false-capability-denial');
  if (grounded && EMPTY_RETRIEVAL_CLAIM_RE.test(text)) reasons.push('incorrect-retrieval-status');
  const normalized = normalizeRepetitionBlock(text);
  if (grounded && normalized.length >= 80 && searchData.results.some(row =>
    normalizeRepetitionBlock(row.snippet) === normalized
  )) reasons.push('copied-search-snippet');

  return {
    ok: reasons.length === 0,
    reasons,
    grounded,
    evidenceRelevant,
  };
}

export function buildQualityCorrectionPrompt({
  userQuery = '',
  reasons = [],
  freshnessRequested = false,
} = {}) {
  return [
    'QUALITY CORRECTION: The previous draft was rejected by the host.',
    `Original user question: "${String(userQuery || '').trim()}"`,
    `Problems detected: ${reasons.join(', ') || 'failed to answer directly'}.`,
    'Produce a fresh final answer, not a critique of the previous draft.',
    'Answer the question immediately in the first sentence.',
    'Write like a thoughtful human: natural wording, varied sentence length, plain language, and no canned AI filler or repetitive conclusion.',
    'Never use an em dash. Rewrite with normal punctuation or a new sentence.',
    'Use the supplied REAL-TIME WEB SEARCH DATA when present, but do not print numeric citation markers such as [1] or [1, 2]. Source provenance is rendered separately by the host.',
    'Assess which claims the evidence actually supports. A matching title may still leave the requested fact unknown. Explain any uncertainty that materially changes the answer. Keep the original question in focus.',
    'Do not summarize irrelevant search results. Ignore irrelevant evidence.',
    freshnessRequested
      ? 'The user asked for current information: use the newest relevant dated evidence and state the exact evidence date.'
      : '',
    'If evidence genuinely conflicts, state the best-supported conclusion and the uncertainty briefly.',
  ].filter(Boolean).join('\n');
}

// Use the URLs from retrieval for attribution. The provider can supply prose
// without having to reproduce a URL from memory.
export function appendDefinitionSources(answer, results = [], { showReferences = false } = {}) {
  if (!answer) return answer;
  const sources = results.map(record => {
    if (!URL.canParse(record?.url)) return null;
    const url = new URL(record.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return {url: url.href, link: `[${url.hostname.replace(/^www\./, '')}](<${url.href}>)`};
  });
  const known = new Set(sources.filter(Boolean).map(source => source.url));
  let hasCitation = false;
  if (!known.size) {
    // A citation presented as its own sentence has no useful label to retain.
    answer = answer.replace(/(^|[.!?][ \t]+|\n[ \t]*)\[(?:source|reference|citation)(?:\s+\d+)?\]\((?:<[^>\n]+>|https?:\/\/[^\s)]+)\)[.!]?(?=\s|$)[ \t]*/gi, '$1');
  }
  let text = answer.replace(/\[([^\]\n]+)\]\((?:<([^>\n]+)>|(https?:\/\/[^\s)]+))\)/g, (link, label, wrapped, raw) => {
    const href = wrapped || raw;
    if (!URL.canParse(href) || !known.has(new URL(href).href)) return label;
    hasCitation = true;
    return link;
  });
  text = text.replace(/([ \t]*)\[S\d+(?:,\s*S\d+)*\](?:[ \t]*\[S\d+(?:,\s*S\d+)*\])*/g, (group, space) => {
    const links = new Set([...group.matchAll(/S(\d+)/g)].map(match => sources[Number(match[1]) - 1]?.link).filter(Boolean));
    if (!links.size) return '';
    hasCitation = true;
    return space + [...links].join(' · ');
  }).trimEnd();
  const first = sources.find(Boolean);
  if (hasCitation || !first) return text;
  if (showReferences) {
    const links = researchSourceLinks(results);
    return links ? text + '\n\n**Sources**\n\n' + links : text;
  }
  return `${text}\n\nLookup source: ${first.link}`;
}

export function humanizeAssistantText(answer = '') {
  const lines = String(answer || '').replace(/\r\n?/g, '\n').split('\n');
  let insideFence = false;

  const humanized = lines.map((line) => {
    if (/^\s*```/.test(line)) {
      insideFence = !insideFence;
      return line;
    }
    if (insideFence) return line;
    return line
      .replace(/\s*—\s*/g, ', ')
      .replace(/\b(?:It is important to note that|It should be noted that)\s+([a-z])/gi, (_match, letter) => letter.toUpperCase())
      .replace(/\bIn conclusion,\s*([a-z])/gi, (_match, letter) => letter.toUpperCase())
      .replace(/\bAdditionally,\s*/gi, 'Also, ')
      .replace(/\bFurthermore,\s*/gi, 'Also, ');
  }).join('\n');

  return removeResponseRepetition(humanized);
}

export function polishAssistantAnswer(answer = '', { grounded = false } = {}) {
  let text = humanizeAssistantText(answer).trim();
  if (!text) return '';

  text = text
    .replace(/^\s*(?:(?:sure|certainly|of course|absolutely|great question)\b[!,.]*\s*)+(?=\S)/i, '')
    .replace(/\n{2,}(?:Let me know if you(?:'d| would) like|Feel free to ask if you(?:'d| would) like|I can also help (?:you )?with)[^\n]*[.!]?\s*$/i, '')
    .trim();

  if (grounded) {
    text = text
      .replace(/^\s*(?:#{1,6}[ \t]*)?summary\b[ \t]*:?[ \t]*(?:\n+[ \t]*|(?=\S))/i, '')
      .replace(/(^|\n)[ \t]*#{1,6}[ \t]+(Sources|References)[ \t]*[-:][ \t]*/gi, '$1### $2\n\n- ')
      .replace(/\s*\[(?:\d+(?:\s*,\s*\d+)*)\]/g, '')
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/\bHere (?:are|is) (?:some |a few )?(?:key |important )?(?:facts|details|points)(?::)?[ \t]*/gi, '')
      .replace(/\butili[sz]es\b/gi, 'uses')
      .replace(/\bbio-engineering\b/gi, 'bioengineered');
  }

  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n[ \t]*\n[ \t]*\n+/g, '\n\n')
    .trim();
}
