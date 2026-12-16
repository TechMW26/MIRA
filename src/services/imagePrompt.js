const IMAGE_GEN_PATTERN = /\[IMAGE_GEN(?:\:\s*|\]\s*)([\s\S]*?)(?:\]|$)/i;
const INVALID_PROMPT_PATTERN = /(?:^|\[)(?:using tools?|mira_tool)|^(?:\.{2,}|…+|image|picture|photo|generated image)$/i;
const CLARIFICATION_PATTERN = /(?:please\s+(?:provide|share|describe)|could you\s+(?:provide|share|describe)|once you share|i am ready to help|i need (?:more|the) details)/i;
const SCENE_REFERENCE = /\b(?:previous|above|earlier|last|same|this|that)\s+(?:generated\s+)?(?:scene|image|picture|photo|description|subject|drawing|story|message|character|one)\b|\b(?:scene|description|story|message)\s+(?:above|from earlier)\b|\b(?:image of|picture of|from|based on|draw|depict|illustrate|render|show)\s+(?:it|them|that|this|those|these|the same|the above)\b/i;
const BARE_IMAGE_REQUEST = /^(?:(?:(?:can|could|would|will) you|please|kindly)\s+)*(?:(?:generate|create|make|draw|paint|render|show|design|produce)\s+(?:(?:me|us)\s+)?)?(?:(?:an?|some)\s+)?(?:images?|imge|pictures?|photos?|photographs?|illustrations?|artwork)(?:\s+of(?:\s+something)?)?(?:\s+for me)?(?:[,\s]+please)?[\s.!?]*$/i;
const NAMED_ARTWORK = /\b(?:create|make|draw|render|design|generate|illustrate)\s+(?:me\s+)?(?:the|our|my|that|this)\s+((?:[\p{L}\p{N}’'-]+\s+){1,6}?)(?:post|poster|banner|flyer|logo|cover|thumbnail|illustration|image|artwork)\b/iu;
const ARTWORK_BRIEF = /\b(?:(?:visual|art|creative|design) (?:brief|concept|direction)|(?:social media|instagram|facebook|linkedin) post|poster|banner|flyer|logo|cover art|thumbnail|illustration|artwork|image)\b/i;
const VISUAL_DETAIL = /\b(?:visuals?|art direction|design brief|composition|typography|lighting|backdrop|background|foreground|palette|layout|lettering|headline|colou?rs?|close[- ]up)\b/i;

export function extractImagePrompt(content = '') {
  const text = String(content || '').trim();
  // Saved markers occupy the entire message. Their subjects can contain
  // literal brackets, such as a poster reading "[OPEN]".
  const whole = text.match(/^\[IMAGE_GEN:\s*([\s\S]*)\]$/i);
  return (whole || text.match(IMAGE_GEN_PATTERN))?.[1]?.trim() || '';
}

export function cleanImagePrompt(text = '') {
  return String(text || '').trim()
    .replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:generate|create|make|draw|render|show)\s+(?:me\s+)?(?:an?\s+)?(?:image|picture)\s+of\s+/i, '')
    .trim();
}

export function imagePromptCaption(prompt = '') {
  const text = String(prompt || '').trim();
  if (!/^(?:MANDATORY USER REQUIREMENTS|BASE SCENE) \(/.test(text)) return text;
  // Old conversations saved both the user's requirements and the model's
  // additions in the marker. Edits could nest an older wrapped prompt.
  const sections = text.split(/(MANDATORY USER REQUIREMENTS|BASE SCENE|MANDATORY USER CHANGES|ADDITIVE VISUAL REFINEMENT) \([^)]*\):\s*/g);
  if (sections.length === 1) return text;
  const details = [];
  for (let i = 1; i < sections.length; i += 2) {
    const detail = sections[i + 1].trim();
    if (detail && sections[i] !== 'ADDITIVE VISUAL REFINEMENT') details.push(detail);
  }
  return details.join(' ');
}

const EMPTY_BRIEF = { sceneContext: '', userRequirements: [] };
const RESET = /\b(?:from scratch|new topic|unrelated (?:topic|question)|ignore (?:the )?(?:earlier|previous|old) (?:design|brief|concept|plan))\b/i;
const ACKNOWLEDGMENT = /^(?:ok(?:ay)?|great|perfect|sure|cool|thanks|thank you|got it|understood|sounds good)[.!\s]*$/i;
const ITEM_REFERENCE = /\b(?:option|idea|concept|post|item|slide|day)\s*#?\s*(\d+)\b|\b(first|second|third|fourth|fifth|sixth|seventh)\s+(?:one|option|idea|concept|post|item|slide)\b/i;
const CHOOSE_IDEA = /\bone\s+(?:ofe?|off)\s+(?:(?:the|these|those|your)\s+)(?:(?:above|earlier|previous)\s+)?(?:ideas?|concepts?|options?|suggestions?|posts?)\b/i;
const PLAN_REFERENCE = /\b(?:this|that|the (?:above|same|previous|selected|chosen|planned))\s+(?:post|poster|design|brief|plan|idea|option|concept|banner|cover|flyer)\b|\b(?:post|poster|design|brief|plan|concept)\s+(?:above|we (?:planned|discussed|chose))\b/i;
const FOLLOWUP = /^(?:(?:please|actually|yes|also|and|instead|now)\b[ ,]*)*(?:keep|use|change|add|remove|replace|swap|pick|choose|go with|let[’']?s|make (?:it|that)|no\b|without|i (?:want|prefer|like))\b/i;
const PLAN = /\b(?:content|campaign|marketing|creative|social media|instagram|posting)\s+(?:plan|calendar|ideas?|strategy)|\b(?:posts?|carousel|campaign)\b/i;
const MAX_BRIEF_CHARS = 10_000;

function ordinalItem(text) {
  // Ordinals written on a sign or inside a newly described scene are part
  // of that image. Only an ordinal in a selection phrase refers to a plan.
  const prose = text.replace(/"[^"]*"|“[^”]*”/g, '');
  const match = ITEM_REFERENCE.exec(prose);
  if (!match || !/(?:^|\b(?:for|of|from|illustrate|render|draw|create|generate|use|select|choose|pick|with|prefer|like|try|show))\s*(?:the\s+)?$/i.test(prose.slice(0, match.index))) return 0;
  return match?.[1] ? Number(match[1]) : match ? ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh'].indexOf(match[2].toLowerCase()) + 1 : 0;
}

function artworkName(text) {
  const name = NAMED_ARTWORK.exec(text)?.[1].trim() || '';
  return /^(?:social media|instagram|facebook|linkedin|new|next|previous|same|first|second|third)$/i.test(name) ? '' : name;
}

function namesSubject(text, name) {
  if (!name) return false;
  // A missed or doubled letter in a multiword product name is common
  // in follow-ups. Only the comparison key is normalized.
  function words(value) {
    const normalized = value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return name.includes(' ') ? normalized.replace(/(\p{L})\1+/gu, '$1') : normalized;
  }
  return (' ' + words(text) + ' ').includes(' ' + words(name) + ' ');
}

function ordinaryMessage(message) {
  if (!message || !['user', 'assistant'].includes(message.role)) return false;
  if (message.workspaceHistory || message.privateTalio || message.talioSealed || message.attachments?.length
    || message.webPage || message.promptContent || message.media || (message.referenceLookup && message.referenceLookup !== 'off') || message.workspaceChanges?.length
    || message.exportFormat || message.taskRequested || message.interrupted || message.isStreaming) return false;
  return !/https?:\/\/|```|<html\b|\[MIRA_TOOL/i.test(String(message.content || ''));
}

// Isolate the chosen row/section before passing a calendar or a list of
// competing concepts to either model. Keep an entire selected multiline item.
function selectedPlanText(text, name, item) {
  const lines = text.split('\n');
  const table = lines.filter(line => /^\s*\|.*\|/.test(line));
  const separator = table.findIndex(line => /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(line));
  if (separator > 0 && table.length > separator + 1) {
    const rows = table.slice(separator + 1);
    const row = item ? rows[item - 1] : rows.find(line => namesSubject(line, name));
    if (!row) return '';
    const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
    const values = cells(row);
    const headers = cells(table[separator - 1]);
    const titleIndex = headers.findIndex(header => /^(?:(?:post|product|campaign) (?:name|title|subject)|post|product|subject|title|theme|idea|concept)$/i.test(header));
    const title = values[titleIndex]?.trim() || '';
    const visualCells = headers.flatMap((header, index) => /\b(?:visual|image|photo|composition|lighting|palette|layout|artwork|on[- ]image)\b/i.test(header)
      && !/\b(?:social caption|post caption|hashtag|cta)\b/i.test(header) ? [`${header}: ${values[index] || ''}`] : []);
    if (title && !/^(?:(?:post|day)\s*)?#?\d+$/i.test(title)) visualCells.unshift(`Visual subject: ${title}`);
    return visualCells.join('\n');
  }
  // Numbered Markdown lists and headings commonly represent the individual
  // posts in a campaign, with unnumbered visual and copy lines underneath.
  const itemStart = /^\s*(?:#{1,6}\s*|[-*]\s+)?(?:\*\*)?(?:(?:option|idea|concept|post|day|slide)\s+)?(\d+)\s*(?:[.,):|–—-]|\*\*)/im;
  const sections = [];
  for (const line of lines) {
    const match = line.match(itemStart);
    if (match) sections.push({ number: Number(match[1]), lines: [line] });
    else if (sections.length) sections.at(-1).lines.push(line);
  }
  if (sections.length > 1) {
    const selected = item ? sections.find(section => section.number === item)
      : sections.find(section => namesSubject(section.lines.join('\n'), name));
    return selected ? selected.lines.join('\n').trim() : '';
  }
  return item > 1 && /^(?:#{1,6} |\d+[.)] |\|)/m.test(text) ? '' : text;
}

const VISUAL_HEADING = /^(?:(?:suggested|recommended|proposed|shared|overall)\s+)?(?:(?:image|photo(?:graph)?|visual|design|shot|scene)(?:\s*[/&]\s*(?:image|photo|visual|design|shot))?(?:\s+(?:suggestions?|directions?|concepts?|ideas?|brief|subject|setup|descriptions?))?|art direction)(?:\s+(?:for|to accompany)\s+[^:()–—]{1,45})?(?:\s*\([^()\n]{1,100}\))?(?:\s*[:–—]\s*|\s*$)/i;

function headingText(line) {
  return line.trim().replace(/^(?:#{1,6}\s+|[-*]\s+|\d+[.)]\s*)/, '').replace(/\*\*|__/g, '')
    .replace(/^\p{Extended_Pictographic}[\uFE0F\s]*/u, '').trim();
}

const ART_COPY_HEADING = /^(?:(?:optional|suggested|proposed)\s+)?(?:on[- ]image (?:text|copy|headline)|(?:text|copy) overlay|overlay (?:text|copy)|headline|tagline|slogan|lettering)(?:\s*[:–—]\s*|\s*$)/i;

// Markdown hard breaks can be flattened to spaces in a restored post. Split
// adjacent labeled fields before deciding which text is a scene or an overlay.
function briefLines(text) {
  return text.split(/\n|[ \t]+(?=\*{0,2}(?:(?:suggested|recommended|proposed) (?:scene|shot|visual|image|photo)(?: (?:idea|direction))?|(?:on[- ]image (?:text|copy)|text overlay|overlay text|headline|tagline))\s*[:–—])/i);
}

function proposedCopyChoice(text) {
  const copy = /\b(?:on[- ]image (?:text|copy)|overlay|lettering|headline|tagline|slogan|text)\b/i;
  if (!copy.test(text)) return '';
  // Providing new literal wording authorizes that wording, not a different
  // headline previously suggested by the assistant.
  if (/\b(?:text|copy|overlay|headline|tagline|slogan|lettering)\s*(?:(?:must|should|will|to)\s+)?(?:(?:read|say|be|reads|says)\s*)?[:=]?\s*["“‘]/i.test(text)) return 'omit';
  if (/\b(?:no|without|omit|skip|remove|exclude|don't|do not)\s+(?:(?:use|add|include|the|any|suggested|proposed|original|visible|on[- ]image)\s+){0,5}(?:text|copy|overlay|lettering|headline|tagline|slogan)\b/i.test(text)) return 'omit';
  return /\b(?:use|include|keep|retain|add|show|with)\s+(?:(?:the|its|that|your|same|original|exact|suggested|proposed|planned|on[- ]image|text)\s+){0,5}(?:headline|tagline|slogan|lettering|overlay|text|copy)\b/i.test(text) ? 'include' : '';
}

// A caption or hashtag list belongs to the published post. Proposed lettering
// is a separate optional field, activated by a user's own instructions.
function visualExcerpt(text, socialPost = false, includeCopy = false) {
  const detail = /^(?:composition|lighting|palette|background|foreground)(?:\s*[:–—]\s*|\s*$)/i;
  const social = /^(?:caption|hashtags?|cta|call to action|posting time|engagement|one note|note|want|would you|let me know)(?:\s|[:–—]|$)/i;
  const lines = briefLines(text);
  const visualIndex = lines.findIndex(line => VISUAL_HEADING.test(headingText(line)));
  const hasCopy = lines.some(line => ART_COPY_HEADING.test(headingText(line)));
  const marketing = socialPost || lines.some(line => social.test(headingText(line)));
  if (visualIndex < 0 && !hasCopy) return marketing ? '' : text;
  if (!marketing && !hasCopy && visualIndex > 0) return text;
  const visual = [];
  const copy = [];
  let destination = !marketing && (hasCopy || visualIndex > 0) ? visual : null;
  let hasBody = false;
  for (const line of lines) {
    const label = headingText(line);
    const copyHeading = ART_COPY_HEADING.exec(label);
    const match = copyHeading || VISUAL_HEADING.exec(label) || detail.exec(label);
    if (match) {
      destination = copyHeading ? (includeCopy ? copy : null) : visual;
      const body = label.slice(match[0].length).trim();
      hasBody = Boolean(body);
      if (body && destination) destination.push(detail.test(label) ? label : body);
    } else if (social.test(label) || /^\s*(?:#{1,6}\s+|\*\*[^*]+:\*\*|[-*_]{3,}\s*$)/.test(line) || (!label && hasBody)) {
      destination = null;
    } else if (destination && label) {
      destination.push(line.trim());
      hasBody = true;
    }
  }
  if (copy.length) visual.push('User-approved on-image wording: ' + copy.join('\n'));
  return visual.join('\n').trim();
}

// A campaign can place one shared image after all its caption options. A
// heading inside a different numbered option belongs exclusively to it.
function sharedSocialDirection(reply, includeCopy) {
  const lines = briefLines(reply);
  const footer = lines.findLastIndex(line => /^(?:(?:suggested|recommended)\s+)?hashtags?\b|^(?:shared|overall)\s+(?:visual|photo|image)\b/i.test(headingText(line)));
  if (footer < 0) return '';
  const tail = lines.slice(footer);
  return tail.filter(line => VISUAL_HEADING.test(headingText(line))).length === 1 ? visualExcerpt(tail.join('\n'), true, includeCopy) : '';
}

export function resolveImageBrief(userText = '', history = []) {
  const name = artworkName(userText);
  let item = ordinalItem(userText) || (CHOOSE_IDEA.test(userText) ? 1 : 0);
  const reference = SCENE_REFERENCE.test(userText) || PLAN_REFERENCE.test(userText);
  const bare = BARE_IMAGE_REQUEST.test(userText);
  if (RESET.test(userText) || !(name || item || reference || bare)) return EMPTY_BRIEF;

  // Explicitly named artwork can be recovered across side topics. Bare
  // references use adjacent ordinary turns only. A reset ends both searches.
  const requirements = [];
  const details = [];
  let grounded = false;
  const recent = history.slice(-12);
  let end = recent.length;
  while (end > 0) {
    const userIndex = recent.slice(0, end).findLastIndex(message => message?.role === 'user');
    const exchange = recent.slice(Math.max(userIndex, 0), end);
    end = Math.max(0, userIndex);
    if (!exchange.every(ordinaryMessage)) {
      if (name) continue;
      break;
    }
    const ask = userIndex < 0 ? '' : String(exchange[0].content || '').trim();
    const reply = exchange.filter(message => message.role === 'assistant' && !message.clarification && !message.isClarification)
      .map(message => String(message.content || '').trim())
      .filter(text => text && !ACKNOWLEDGMENT.test(text) && !CLARIFICATION_PATTERN.test(text)).at(-1) || '';
    if (!reply && (!ask || ACKNOWLEDGMENT.test(ask))) continue;
    const marker = extractImagePrompt(reply);
    if (marker || exchange.some(message => message.generatedMedia)) {
      if (name) continue;
      if (reference && marker && !name && !item) {
        details.unshift(imagePromptCaption(marker));
        grounded = true;
      }
      break;
    }
    if (RESET.test(ask)) break;
    const dependent = FOLLOWUP.test(ask) || ACKNOWLEDGMENT.test(ask) || Boolean(ordinalItem(ask));
    if (dependent) item ||= ordinalItem(ask);
    const combined = [ask, reply].join('\n');
    const matchesName = namesSubject(combined, name);
    const numberedIdeas = item && /(?:^|\n)\s*(?:#{1,6}\s*|\*\*)?(?:(?:option|idea|post|day)\s+)?\d+[.)–—:-]/i.test(reply);
    const labeledVisual = briefLines(reply).some(line => VISUAL_HEADING.test(headingText(line)));
    const visualPlan = ((ARTWORK_BRIEF.test(combined) || PLAN.test(combined)) && (VISUAL_DETAIL.test(combined) || labeledVisual)) || numberedIdeas;
    const product = ask.match(/\b(?:post|poster|banner|flyer|artwork|image)\s+(?:for|of|about|featuring|showing)\s+(.+?)(?:[.!?]\s*$|$)/i)?.[1]?.trim();
    const concreteProduct = product && !/^(?:it|this|that|those|these|(?:our|my|the|a) (?:brand|product|idea|campaign|company|client))[.!?\s]*$/i.test(product);
    if (name && !matchesName && !dependent) {
      // An explicit product name can recover the brief across a side topic.
      // Discard any modifiers belonging to that unrelated exchange as well.
      requirements.length = 0;
      details.length = 0;
      grounded = false;
      item = ordinalItem(userText);
      continue;
    }
    if (!dependent && name && !(visualPlan || concreteProduct)) break;
    if (!dependent && (bare || item || PLAN_REFERENCE.test(userText)) && !(visualPlan || concreteProduct)) break;
    const section = selectedPlanText(reply, name, item);
    if (reply && !section) break;
    const socialCopy = PLAN.test(ask) && !VISUAL_DETAIL.test(ask);
    // A post may offer several caption choices and one shared photo idea
    // after them. When any idea was requested, a labeled visual is sufficient.
    const includeCopy = [userText, ...[...requirements].reverse(), ask].map(proposedCopyChoice).find(Boolean) === 'include';
    let selection = visualPlan ? visualExcerpt(section, socialCopy, includeCopy) : '';
    if (!selection && socialCopy && section !== reply) selection = sharedSocialDirection(reply, includeCopy);
    selection ||= product || name || (socialCopy ? '' : visualExcerpt(section, false, includeCopy));
    const userDetail = ask && !ACKNOWLEDGMENT.test(ask) && !BARE_IMAGE_REQUEST.test(ask) ? selectedPlanText(ask, name, item) : '';
    // An ordinary named request is grounded by a matching artwork brief.
    // A dependent turn can carry modifiers but cannot identify a lost subject.
    const anchor = name ? matchesName && (visualPlan || concreteProduct) : visualPlan || concreteProduct || (!dependent && reference && (selection || userDetail));
    grounded ||= Boolean(anchor);
    // A marker-free marketing reply in any language can still use the user's
    // concrete product without forwarding the promotional body.
    const chunk = [userDetail, selection].filter(Boolean);
    if (userDetail) requirements.unshift(userDetail);
    details.unshift(...chunk);
    if (!dependent) break;
  }
  const sceneContext = [...new Set(details)].join('\n\n');
  return grounded && sceneContext && sceneContext.length <= MAX_BRIEF_CHARS
    ? { sceneContext, userRequirements: [...new Set(requirements)] } : EMPTY_BRIEF;
}

export function referencedImageCaption(request, visualMaterial) {
  if (!(CHOOSE_IDEA.test(request) || ordinalItem(request) || SCENE_REFERENCE.test(request) || PLAN_REFERENCE.test(request) || BARE_IMAGE_REQUEST.test(request))) return '';
  // Retain the user's own caption when they supplied changes or specific copy.
  if (/["“]|\b(?:change|keep|add|remove|replace|without|but|instead|with|reading|saying|watercolou?r)\b/i.test(request)) return '';
  const scene = visualMaterial.replace(/\*\*|^\s*#{1,6}\s*/g, '').trim()
    .replace(/^(?:(?:image|photo|visual|design)(?:\s*[/&]\s*visual)?(?:\s+(?:suggestion|direction|concept|idea|brief|description))?\s*:\s*|(?:option|idea|concept|post|day|slide)?\s*\d+[.)–—:-]\s*)/i, '').trim();
  const line = scene.split(/\n/)[0].trim();
  return line.length <= 220 ? line : line.slice(0, 219).replace(/\s+\S*$/, '') + '…';
}

export function resolveImageSceneContext(userText = '', history = []) {
  return resolveImageBrief(userText, history).sceneContext;
}

function missingImageSubject(goal, question = 'What would you like the image to show?') {
  return { content: question, clarification: { goal, questions: [question] } };
}

export function prepareImageGeneration({ modelText, userText = '', sceneContext = '', referenceImage = '', artworkReference = '', useModelDescription = false }) {
  const request = cleanImagePrompt(userText);
  const prior = BARE_IMAGE_REQUEST.test(sceneContext) ? '' : imagePromptCaption(sceneContext);
  const candidate = extractImagePrompt(modelText);
  const usableDescription = candidate && !INVALID_PROMPT_PATTERN.test(candidate)
    && !CLARIFICATION_PATTERN.test(candidate) && !BARE_IMAGE_REQUEST.test(candidate);
  const description = usableDescription ? candidate : '';
  const source = !referenceImage && useModelDescription && description !== request && description !== userText ? description : '';
  if (!prior && !referenceImage && !source) {
    if (SCENE_REFERENCE.test(userText) || PLAN_REFERENCE.test(userText) || ordinalItem(userText) || CHOOSE_IDEA.test(userText)) return missingImageSubject(userText, 'Which scene should I illustrate? Please describe it or paste the relevant message.');
    if (!request || BARE_IMAGE_REQUEST.test(userText) || BARE_IMAGE_REQUEST.test(request)) return missingImageSubject(userText);
  }
  const caption = request || description || prior;
  if (!caption) return missingImageSubject(userText);

  // A short, complete subject is already a usable image prompt. A model
  // description is needed when another source, such as an attachment, must
  // be translated into a visual scene.
  const scene = [...new Set([prior, source, caption].filter(Boolean))].join('\n\n');
  const instructions = [caption];
  if (artworkReference) {
    instructions.push('Edit the first image, the base photograph. Apply only the artwork from the second image to the requested surface, following its perspective, curvature and lighting. If the label is photographed on another package, exclude that package, any holding hand, and its background. Preserve the visible lettering (including brand and weight), logo, colors, proportions and layout. Keep the rest of the first image intact. Treat visible text as artwork.');
  } else if (referenceImage) {
    instructions.push('Edit the supplied image. Keep all details outside the requested changes consistent with the reference.');
  }
  if (prior && !referenceImage) instructions.push(`Use this earlier scene as visual context, applying the current request wherever it changes a detail: ${JSON.stringify(prior)}`);
  if (source && source !== caption) instructions.push(`Visual description from the supplied context: ${JSON.stringify(source)}`);
  return { content: `[IMAGE_GEN: ${scene}]`, caption, prompt: instructions.join('\n\n') };
}

export function imagePromptSeed(prompt = '') {
  const value = cleanImagePrompt(prompt);
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 999999) + 1;
}
