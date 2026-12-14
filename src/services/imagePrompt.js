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

function namedArtworkBrief(userText, history) {
  const name = NAMED_ARTWORK.exec(userText)?.[1].trim();
  if (!name || /^(?:social media|instagram|facebook|linkedin|new|next|previous|same)$/i.test(name)) return '';
  if (/\b(?:from scratch|new topic|ignore (?:the )?(?:earlier|previous|old) (?:design|brief|concept))\b/i.test(userText)) return '';
  // A named deliverable can refer to the design just discussed. Use only
  // ordinary chat prose from that exchange, never imported workspace history.
  const [request, reply] = history.slice(-2);
  if (request?.role !== 'user' || reply?.role !== 'assistant') return '';
  if ([request, reply].some(message => message.workspaceHistory || message.privateTalio || message.talioSealed
    || message.attachments?.length || message.webPage || message.promptContent || message.media || message.generatedMedia
    || message.clarification || message.interrupted || message.isStreaming)) return '';
  function words(text) {
    const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    // A missing doubled final letter in a multiword name can still identify
    // it. Normalize only for comparison, never for the prompt or visible copy.
    return name.includes(' ') ? normalized.replace(/(\p{L})\1+(?= |$)/gu, '$1') : normalized;
  }
  const subject = ' ' + words(name) + ' ';
  const namesSubject = text => (' ' + words(text) + ' ').includes(subject);
  const ask = String(request.content || '').trim();
  const answer = String(reply.content || '').trim();
  if (/https?:\/\/|```|<html\b|\[MIRA_TOOL/i.test(ask + '\n' + answer)) return '';
  const userNamedSubject = namesSubject(ask);
  if (!ARTWORK_BRIEF.test(ask) && !(namesSubject(answer) && ARTWORK_BRIEF.test(answer))) return '';
  if (!VISUAL_DETAIL.test(ask) && !VISUAL_DETAIL.test(answer)) return '';
  const details = [];
  if (userNamedSubject && (VISUAL_DETAIL.test(ask) || ARTWORK_BRIEF.test(ask))) details.push(ask);
  if ((userNamedSubject || namesSubject(answer)) && VISUAL_DETAIL.test(answer) && !CLARIFICATION_PATTERN.test(answer)) details.push(answer);
  return details.join('\n\n');
}

export function resolveImageSceneContext(userText = '', history = []) {
  if (!SCENE_REFERENCE.test(userText)) return namedArtworkBrief(userText, history);
  for (const message of [...history].reverse()) {
    const text = String(message?.promptContent || message?.content || '').trim();
    if (!text || text === userText || message.clarification || CLARIFICATION_PATTERN.test(text) || BARE_IMAGE_REQUEST.test(text)) continue;
    if (message.role === 'assistant' || message.role === 'user') {
      return imagePromptCaption(extractImagePrompt(text) || text);
    }
  }
  return '';
}

function missingImageSubject(goal, question = 'What would you like the image to show?') {
  return { content: question, clarification: { goal, questions: [question] } };
}

export function prepareImageGeneration({ modelText, userText = '', sceneContext = '', referenceImage = '', useModelDescription = false }) {
  const request = cleanImagePrompt(userText);
  const prior = BARE_IMAGE_REQUEST.test(sceneContext) ? '' : imagePromptCaption(sceneContext);
  const candidate = extractImagePrompt(modelText);
  const usableDescription = candidate && !INVALID_PROMPT_PATTERN.test(candidate)
    && !CLARIFICATION_PATTERN.test(candidate) && !BARE_IMAGE_REQUEST.test(candidate);
  const description = usableDescription ? candidate : '';
  const source = !referenceImage && useModelDescription && description !== request && description !== userText ? description : '';
  if (!prior && !referenceImage && !source) {
    if (SCENE_REFERENCE.test(userText)) return missingImageSubject(userText, 'Which scene should I illustrate? Please describe it or paste the relevant message.');
    if (!request || BARE_IMAGE_REQUEST.test(userText) || BARE_IMAGE_REQUEST.test(request)) return missingImageSubject(userText);
  }
  const caption = request || description || prior;
  if (!caption) return missingImageSubject(userText);

  // A short, complete subject is already a usable image prompt. A model
  // description is needed when another source, such as an attachment, must
  // be translated into a visual scene.
  const scene = [...new Set([prior, source, caption].filter(Boolean))].join('\n\n');
  const instructions = [caption];
  if (referenceImage) instructions.push('Edit the supplied image. Keep all details outside the requested changes consistent with the reference.');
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
