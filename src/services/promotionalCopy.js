const AUTHOR = /^(?:(?:please|kindly|can you|could you|would you|help me|i (?:want|need)(?: you to)?)\s+)*(?:write|draft|create|compose|generate|craft|make|give me)\b/i;
const COPY = /\b(?:(?:instagram|social(?: media)?|facebook|linkedin|promotional|marketing|product)\s+(?:posts?|captions?|copy|ads?)|(?:ad|advertising|sales|marketing|promotional|product)\s+copy|(?:posts?|captions?)\s+(?:for|on)\s+(?:instagram|facebook|linkedin)|captions?|product descriptions?)\b/i;
const EXISTING = /\b(?:rewrite|rephrase|edit|proofread|translate|transcribe|export|verbatim|as[- ]is|word for word|approved (?:post|copy|caption)|existing (?:post|caption)|quote (?:from|the)|quoting|quotation|exact (?:quote|wording)|analysis of|review of|summary of|critique of|feedback on)\b/i;
const SUBJECT = /\b(?:for|about|promoting|featuring|advertising)\s+(?:(?:the|my|our|a|an|this|new)\s+)*([^.!?;,:\n]{2,95})/i;
const UNCERTAIN = /\b(?:unverified|unconfirmed|unknown|maybe|perhaps|hypothetical(?:ly)?|suppose|supposing|if|might|could|unsure|uncertain|not|no|never|avoid|budget|example|assume|imaginary|fictional)\b|n['’]t\b|\b(?:you|the assistant|the draft)\s+(?:said|suggested|claimed)\b/i;

// The number and unit alone cannot establish what the measurement describes.
const DURATION_USES = [
  ['burn', /\b(?:burn(?:s|ing)?|burn[- ]?time)\b/i],
  ['power', /\b(?:battery|playback|runtime|run[- ]?time|per charge)\b/i],
  ['charge', /\b(?:recharg(?:e|es|ing)|charging|fully charged)\b/i],
  ['warranty', /\b(?:warranty|warranties|guaranteed? cover(?:age)?)\b/i],
  ['returns', /\b(?:returns?|refunds?|money[- ]back)\b/i],
  ['trial', /\b(?:trial|free trial)\b/i],
  ['cold', /\b(?:cold|chilled|frozen|ice retention)\b/i],
  ['hot', /\b(?:hot|heat retention)\b/i],
  ['wear', /\b(?:wear|hold|hydration|protection)\b/i],
];
const MEASURE = /(?:[$€£₹]\s*\d[\d,]*(?:\.\d+)?|\b(?:USD|EUR|GBP|INR)\s*\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\+?\s*[- ]?\s*(?:%|percent\b|hours?\b|hrs?\b|minutes?\b|mins?\b|days?\b|years?\b|months?\b|mAh\b|ml\b|millilit(?:er|re)s?\b|fl\.?\s*oz\b|ounces?\b|oz\b|kg\b|kilograms?\b|grams?\b|g\b|USD\b|EUR\b|GBP\b|INR\b))/gi;
const UNITS = [
  ['usd', /\$|usd/i], ['eur', /€|eur/i], ['gbp', /£|gbp/i], ['inr', /₹|inr/i],
  ['hour', /h(?:ou)?rs?/i], ['minute', /min/i], ['day', /day/i], ['year', /year/i], ['month', /month/i],
  ['percent', /%|percent/i], ['ml', /ml|millilit/i], ['mah', /mah/i],
  ['floz', /fl\.?\s*oz/i], ['oz', /oz|ounce/i], ['kg', /kg|kilogram/i], ['g', /g/i],
];
const MONEY = new Set(['usd','eur','gbp','inr']);
const TIME = new Set(['hour','minute','day','year','month']);

// Textual claims carry their own evidence keys. A suggested scene can depict
// props and light without asserting how the promoted product was manufactured.
const FACTUAL_PROPERTIES = [
  ['small-batch', /\bsmall[- ]?batch(?:es)?/i],
  ['handmade', /\b(?:hand[- ]?(?:made|crafted)|(?:made|crafted) by hand)\b/i],
  ['vegan', /\bvegan/i], ['cruelty-free', /\bcruelty[- ]?free/i],
  ['compostable', /\bcompostable/i], ['biodegradable', /\bbiodegradable/i],
  ['leakproof', /\bleak[- ]?proof/i], ['waterproof', /\bwater[- ]?proof/i],
  ['water-resistant', /\bwater[- ]?resistant/i], ['scratch-resistant', /\bscratch[- ]?resistant/i],
  ['dishwasher-safe', /\bdishwasher[- ]?safe/i], ['hypoallergenic', /\bhypoallergenic/i],
  ['lab-tested', /\b(?:lab(?:oratory)?[- ]tested|tested in (?:an? |the )?lab)\b/i],
  ['stock', /\b(?:in[- ]stock|(?:available|in (?:our|the) shop) now|ready to ship)\b/i],
  ['limited-stock', /\b(?:limited stock|while (?:stocks?|supplies) last|selling out)\b/i],
];

function qualitativeFacts(text) {
  const facts = FACTUAL_PROPERTIES.filter(([, pattern]) => pattern.test(text)).map(([key]) => key);
  for (const match of text.matchAll(/\b(?:hand[- ]?(poured|stitched|woven|sewn|rolled|assembled|finished|painted)|(poured|stitched|woven|sewn|rolled|assembled|finished|painted) by hand)/gi)) {
    facts.push('hand-' + (match[1] || match[2]).toLowerCase());
  }
  for (const match of text.matchAll(/\b(slow|even|clean|smokeless|long)[-, ]+(?:(slow|even|clean|smokeless|long)[-, ]+)?burn(?:ing|s)?\b/gi)) {
    facts.push(...match.slice(1).filter(Boolean).map(word => 'burn-' + word.toLowerCase()));
  }
  for (const match of text.matchAll(/\bburns? (slowly|evenly|cleanly)(?: and (slowly|evenly|cleanly))?\b/gi)) {
    facts.push(...match.slice(1).filter(Boolean).map(word => 'burn-' + word.toLowerCase().slice(0, -2)));
  }
  for (const match of text.matchAll(/\b(?:(?:made|crafted|woven|built|formulated|blended|infused) (?:entirely )?(?:from|with|of)|formulated using|contains) (?:a |an |the )?([^,.!?;:\n]{2,65}?)\s*(?=,|[.!?;:]|$| and (?:is|has|comes|offers))/gi)) {
    facts.push('material-' + match[1].trim().toLowerCase().replace(/[- ]+/g, ' '));
  }
  for (const match of text.matchAll(/\b(?:[Mm]ade|[Mm]anufactured|[Aa]ssembled|[Pp]roduced|[Gg]rown) in ([\p{Lu}][\p{L}'’-]*(?: +[\p{Lu}][\p{L}'’-]*){0,3})/gu)) {
    facts.push('origin-' + match[1].toLowerCase());
  }
  for (const match of text.matchAll(/\b(bpa|paraben|fragrance|sulfate|gluten|latex|phthalate|plastic|toxin)[- ]?free/gi)) {
    facts.push('free-' + match[1].toLowerCase());
  }
  for (const match of text.matchAll(/\b(FSC|GOTS|USDA[- ]organic|fair[- ]trade|OEKO[- ]TEX)(?:[- ]certified)?\b|\bcertified[- ](organic|fair[- ]trade|vegan)\b/gi)) {
    facts.push('certification-' + (match[1] || match[2]).toLowerCase().replace(/[- ]/g, ''));
  }
  return facts;
}

const SCENT_LIST = /\b(?:fills? (?:the|your|a) (?:room|home|space) with|(?:scent|fragrance|aroma|flavou?r) (?:notes? )?of|(?:scent|fragrance|tasting|flavou?r) notes?\s*:|(?:top |base |middle )?notes? of)\s+([^.!?;\n]+)/i;
const SCENT_FILLER = /\b(?:a|an|the|of|and|with|touch|whisper|hint|sweetness|notes?|warm|fresh|freshly|dark|rich|soft|roasted|subtle|light|gentle|delicate)\b/gi;

function scentWords(value) {
  // Collapsing repeated letters tolerates minor spelling differences in a name.
  return (value.toLowerCase().replace(SCENT_FILLER, ' ').match(/[\p{L}\p{N}]+/gu) || []).map(word => word.replace(/(.)\1+/gu, '$1'));
}

function groundScentList(sentence, supported) {
  const list = SCENT_LIST.exec(sentence);
  if (!list) return sentence;
  const entries = list[1].split(/,\s*(?:and\s+)?|\s+and\s+/iu);
  if (/^fills? /i.test(list[0]) && !/\b(?:scent|aroma|fragrance|sweetness|notes?)\b/i.test(list[1])
      && !scentWords(list[1]).some(word => supported.has(word))) return sentence;
  const allowed = entries.filter(entry => {
    const words = scentWords(entry);
    return words.length && words.every(word => supported.has(word));
  });
  if (allowed.length === entries.length) return sentence;
  if (!allowed.length) return '';
  return sentence.replace(list[0], () => list[0].slice(0, -list[1].length) + allowed.join(' and '));
}

function productFacts(clause) {
  const facts = qualitativeFacts(clause);
  for (const match of clause.matchAll(MEASURE)) {
    const unit = UNITS.find(([, pattern]) => pattern.test(match[0]))?.[0];
    const quantity = match[0].match(/\d[\d,]*(?:\.\d+)?/)[0].replaceAll(',', '');
    const before = clause.slice(0, match.index);
    const after = clause.slice(match.index + match[0].length);
    const around = before.slice(-38) + ' ' + after.slice(0, 38);
    const qualifier = match[0].includes('+') ? 'at least' : (before.match(/\b(up to|at least|more than|less than|over|under|from|around|about)\s*$/i)?.[1]?.toLowerCase() || '');
    let kind = unit;
    if (TIME.has(unit)) {
      if (/^\s+(?:left\b|until\b|from now\b|to (?:join|shop|order|enter|register)\b)/i.test(after)
          || /\b(?:sale|offer|event|stream|launch|webinar)\s+(?:starts?|ends?|opens?|closes?|begins?)\s+in\s*$/i.test(before)) continue;
      const use = DURATION_USES.find(([, pattern]) => pattern.test(around));
      if (!use) continue;
      kind = use[0];
    } else if (unit === 'percent') {
      const use = around.match(/\b(off|discount|recycled|organic|cotton|faster|longer|quieter|lighter|pure|natural|sugar[- ]free)\b/i);
      if (!use) continue;
      kind = use[1].toLowerCase().replace('discount', 'off');
    } else if (MONEY.has(unit)) {
      kind = /\b(?:save|saving|cashback|cash back)\b/i.test(around) ? 'savings' : 'price';
    }
    facts.push([kind, unit, quantity, qualifier].join(':'));
  }
  return facts;
}

export function promotionalBrief(request, history = [], { conversationId, userId } = {}) {
  if (typeof request !== 'string' || !AUTHOR.test(request.trim()) || !COPY.test(request) || EXISTING.test(request)) return null;
  const namedSubject = SUBJECT.exec(request)?.[1].toLowerCase().split(/\s+(?:with|in|that|and|using|including|mentioning|but|without|to)\s+/u)[0].trim();
  const subject = /^(?:it|this|that|the product|instagram|our product)$/i.test(namedSubject) ? '' : namedSubject;
  const namesSubject = text => subject && text.toLowerCase().replace(/(.)\1+/gu, '$1').includes(subject.replace(/(.)\1+/gu, '$1'));
  const sources = [request];
  const users = history.filter(turn => turn.role === 'user' && typeof turn.content === 'string'
    && (!conversationId || !turn.conversationId || turn.conversationId === conversationId)
    && (!userId || !turn.author?.uid || turn.author.uid === userId)
    && !turn.privateTalio && !turn.talioSealed && !turn.workspaceHistory && !turn.webPage && !turn.promptContent && !turn.attachments?.length);
  if (subject) {
    for (const turn of users) {
      if (namesSubject(turn.content)) sources.push(turn.content);
    }
  } else if (users.length) {
    // A caption with an implicit subject can use the immediately preceding brief.
    sources.push(users.at(-1).content);
  }
  const supported = new Set();
  const scent = new Set(scentWords(subject || ''));
  for (const source of sources) {
    let relevant = source === request || !subject;
    for (const sentence of source.split(/(?<=[.!?])\s+|\n+|;\s*|\s+(?:whereas|but)\s+/iu)) {
      if (namesSubject(sentence)) relevant = true;
      else if (source !== request && subject && !/^\s*(?:it|its|price|cost|battery|burn time|warranty|capacity|weight|volume|ours|scent|notes|made|hand|poured|certified|manufactured|contains)\b/i.test(sentence)) relevant = false;
      if (!relevant || UNCERTAIN.test(sentence) || sentence.trimEnd().endsWith('?')) continue;
      const supplied = sentence.replace(/“[^”]*”|"[^"]*"|`[^`]*`/gu, ' ')
        .split(/\b(?:suggested scene|visual direction|background|scene)\s*:|\b(?:beside|next to|alongside)\b/iu, 1)[0];
      const notes = SCENT_LIST.exec(supplied)?.[1];
      if (notes) for (const word of scentWords(notes)) scent.add(word);
      for (const fact of productFacts(supplied)) supported.add(fact);
    }
  }
  return { supported, scent };
}

function groundSentence(sentence, supported) {
  const unsupported = text => productFacts(text).some(fact => !supported.has(fact));
  if (!unsupported(sentence)) return sentence;
  const parts = sentence.split(/(,\s+(?:and\s+)?|;\s+|\s+[—–]\s+|\s+(?:and|with)\s+)/u);
  let kept = '';
  let removed = false;
  for (let i = 0; i < parts.length; i += 2) {
    if (unsupported(parts[i])) {
      removed = true;
      continue;
    }
    if (!parts[i]) continue;
    kept += (kept ? parts[i - 1] || '' : '') + parts[i];
  }
  // If a condition spans a connector, remove the complete sentence rather
  // than leave behind an unsupported number detached from its attribution.
  if (!removed || unsupported(kept) || /^\s*(?:slow|even|clean|smokeless|long)\s*$/i.test(kept)) return '';
  if (kept && /[.!?]$/.test(sentence) && !/[.!?]$/.test(kept)) kept += sentence.at(-1);
  return kept;
}

export function groundPromotionalCopy(answer, brief) {
  if (!brief || !answer) return answer;
  const grounded = answer.split('\n').map(line => {
    const scene = /\b(?:suggested scene|visual (?:scene|direction)|scene direction)\s*:/i.exec(line);
    const draft = scene ? line.slice(0, scene.index) : line;
    const tags = draft.replace(/#[\p{L}\p{N}_-]+/gu, tag =>
      qualitativeFacts(tag.slice(1)).some(fact => !brief.supported.has(fact)) ? '' : tag);
    const revised = tags.split(/(?<=[.!?])(?=\s)/u)
      .map(sentence => groundSentence(groundScentList(sentence, brief.scent), brief.supported)).join('');
    if (revised === draft) return line;
    const clean = line.match(/^\s*/u)[0] + revised.trim().replace(/(#\S+) {2,}(?=#)/gu, '$1 ');
    return scene ? (clean ? clean + ' ' : '') + line.slice(scene.index) : clean;
  }).join('\n');
  if (grounded === answer) return answer;
  const substantive = grounded.replace(/^\s*(?:hashtags?|caption|on-image text)\s*:?\s*$/gimu, '').trim();
  return substantive ? grounded.replace(/\n{3,}/g, '\n\n').trim() : '';
}

export async function finishPromotionalCopy(answer, brief, regenerate) {
  const checked = groundPromotionalCopy(answer, brief);
  if (checked) return checked;
  // A draft consisting solely of claims needs fresh copy. Validate that one
  // revision as well, including when the provider is unavailable.
  let revision = '';
  try { revision = await regenerate(); } catch { /* A brief-specific question remains available. */ }
  return groundPromotionalCopy(revision, brief) || 'Which confirmed product detail should the caption highlight?';
}
