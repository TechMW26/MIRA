// A deterministic, local feature encoder. Word features retain exact terms;
// character trigrams add a smaller signal for spelling and inflection.
const DIMENSIONS = 384;
const MODEL_VERSION = 1;
const stopWords = new Set(('a an the and or but to of with from for on in at by as if is it its are was were be being been do does did has have having can could would should may how what why which when where who whom i we you your me my us our they their this these that those please tell explain give about using use much work works help make makes ' +
  'el la los las de del que en por para con un una como cómo qué le les des du et est une un dans pour der die das und ein ist wie von ein eine ' +
  'क्या कैसे क्यों कब है हैं एक और की का के को में से पर लिए करें यह तो तथा ' +
  '的 是 了 在 为 什么 为什么 如何 请 吗 这个 那个 和 へ の に は を と です ます か が').split(/\s+/u));
const cjkWords = new Intl.Segmenter('und', { granularity: 'word' });

function tokens(text) {
  if (typeof text !== 'string') return [];
  const words = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  const terms = [];
  for (const word of words) {
    if (/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(word)) {
      for (const part of cjkWords.segment(word)) {
        if (part.isWordLike && !stopWords.has(part.segment)) terms.push(part.segment);
      }
    } else if (word.length > 1 && word.length <= 64 && !stopWords.has(word) && /\p{L}/u.test(word)) {
      if (/^[a-z]{3,}ies$/.test(word)) terms.push(word.slice(0, -3) + 'y');
      else if (/^[a-z]{3,}s$/.test(word) && !/(ss|us|is)$/.test(word)) terms.push(word.slice(0, -1));
      else terms.push(word);
    }
  }
  return terms;
}

function hash(text, seed = 2166136261) {
  let value = seed;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  return value >>> 0;
}

function embedTerms(terms) {
  const vector = Array(DIMENSIONS).fill(0);
  function add(feature, weight) {
    const bits = hash(feature);
    vector[bits % DIMENSIONS] += (bits >>> 31 ? -1 : 1) * weight;
  }
  for (const term of new Set(terms)) {
    add('w:' + term, 1);
    const padded = '^' + term + '$';
    const weight = 0.24 / Math.sqrt(term.length);
    for (let i = 0; i < term.length; i++) add('c:' + padded.slice(i, i + 3), weight);
  }
  const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
  return norm ? vector.map(x => Number((x / norm).toFixed(6))) : vector;
}

export function embedLearningText(text) {
  return embedTerms(tokens(text));
}

function pairKey(record) {
  if (typeof record?.question !== 'string' || typeof record.answer !== 'string') return '';
  const pair = record.question.trim() + '\u0000' + record.answer.trim();
  if (!record.question.trim() || !record.answer.trim()) return '';
  return 'p' + hash(pair).toString(36) + '-' + hash(pair, 5381).toString(36);
}

// Each approved question/answer is a positive example. Fit an IDF-weighted
// vocabulary prototype for each question from terms observed in its answer.
// Thus a future query may match evidence using words absent from the question.
// Rebuilding from the remaining pairs removes the corresponding associations.
export function fitLearningModel(records) {
  const pairs = new Map();
  const documentFrequency = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    const key = pairKey(record);
    if (!key || pairs.has(key)) continue;
    const question = new Set(tokens(record.question));
    if (!question.size) continue;
    const frequencies = new Map();
    for (const term of tokens(record.answer)) frequencies.set(term, (frequencies.get(term) || 0) + 1);
    for (const term of new Set([...question, ...frequencies.keys()])) {
      documentFrequency.set(term, (documentFrequency.get(term) || 0) + 1);
    }
    for (const term of question) frequencies.delete(term);
    pairs.set(key, frequencies);
  }
  // Prefix token keys to stay independent of Object.prototype and of storage
  // layers that treat consecutive numeric keys as arrays.
  const idf = Object.fromEntries([...documentFrequency].map(([term, df]) => [
    't' + term, 1 + Math.log((1 + pairs.size) / (1 + df)),
  ]));
  const prototypes = {};
  for (const [key, frequencies] of pairs) {
    const weighted = [...frequencies].map(([term, count]) => ({
      term, weight: (1 + Math.log(count)) * idf['t' + term],
    }));
    weighted.sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term, 'en'));
    prototypes[key] = weighted.slice(0, 80).map(entry => entry.term);
  }
  return { version: MODEL_VERSION, documents: pairs.size, idf, prototypes };
}

export function rankLearningExamples(query, records, limit = 3, model) {
  if (!Array.isArray(records) || !Number.isInteger(limit) || limit <= 0) return [];
  const queryTerms = [...new Set(tokens(query))];
  if (!queryTerms.length) return [];
  const queryVector = embedTerms(queryTerms);
  const fitted = model?.version === MODEL_VERSION && model.idf && model.prototypes;
  const maxIdf = fitted ? 1 + Math.log(1 + Math.max(0, Number(model.documents) || 0)) : 1;
  const weights = queryTerms.map(term => {
    const weight = fitted && model.idf['t' + term];
    return Number.isFinite(weight) && weight >= 1 ? weight : maxIdf;
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const seen = new Set();
  const ranked = [];
  for (const record of records) {
    const key = pairKey(record);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const questionTerms = new Set(tokens(record.question));
    const learned = fitted && model.prototypes[key];
    const learnedTerms = new Set(Array.isArray(learned) ? learned : []);
    let questionWeight = 0;
    let answerWeight = 0;
    let answerMatches = 0;
    queryTerms.forEach((term, i) => {
      if (questionTerms.has(term)) questionWeight += weights[i];
      else if (learnedTerms.has(term)) { answerWeight += weights[i]; answerMatches++; }
    });
    const coverage = (questionWeight + answerWeight) / totalWeight;
    // A hash collision alone must never return someone's unrelated example.
    // Require multiple corroborating terms for matches found only in an answer.
    if (coverage < 0.45 || (!questionWeight && answerMatches < 2)) continue;
    const saved = record.vector;
    const vector = Array.isArray(saved) && saved.length === DIMENSIONS && saved.every(Number.isFinite)
      ? saved : embedTerms(questionTerms);
    const cosine = queryVector.reduce((sum, x, i) => sum + x * vector[i], 0);
    const score = (questionWeight + 0.65 * answerWeight) / totalWeight + 0.20 * Math.max(0, Math.min(1, cosine));
    ranked.push({ record, score });
  }
  return ranked.sort((a, b) => b.score - a.score).slice(0, limit).map(item => item.record);
}
