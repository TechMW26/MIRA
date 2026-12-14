const IMAGE_GEN_PATTERN = /\[IMAGE_GEN(?:\:\s*|\]\s*)([\s\S]*?)(?:\]|$)/i;
const INVALID_PROMPT_PATTERN = /(?:^|\[)(?:using tools?|mira_tool)|^(?:\.{2,}|…+|image|picture|photo|generated image)$/i;
const CLARIFICATION_PATTERN = /(?:please\s+(?:provide|share|describe)|could you\s+(?:provide|share|describe)|once you share|i am ready to help|i need (?:more|the) details)/i;
const SCENE_REFERENCE = /\b(?:previous|above|earlier|last|same|this|that)\s+(?:generated\s+)?(?:scene|image|picture|photo|description|subject|drawing|story|message|character|one)\b|\b(?:scene|description|story|message)\s+(?:above|from earlier)\b|\b(?:image of|picture of|from|based on|draw|depict|illustrate|render|show)\s+(?:it|them|that|this|those|these|the same|the above)\b/i;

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

export function resolveImageSceneContext(userText = '', history = []) {
  if (!SCENE_REFERENCE.test(userText)) return '';
  for (const message of [...history].reverse()) {
    const text = String(message?.promptContent || message?.content || '').trim();
    if (!text || text === userText || CLARIFICATION_PATTERN.test(text)) continue;
    if (message.role === 'assistant' || message.role === 'user') {
      return imagePromptCaption(extractImagePrompt(text) || text);
    }
  }
  return '';
}

export function prepareImageGeneration({ modelText, userText, sceneContext = '', referenceImage = '', useModelDescription = false }) {
  const request = cleanImagePrompt(userText);
  const prior = imagePromptCaption(sceneContext);
  const candidate = extractImagePrompt(modelText);
  const description = candidate && !INVALID_PROMPT_PATTERN.test(candidate) && !CLARIFICATION_PATTERN.test(candidate) ? candidate : '';
  if (!prior && !referenceImage && !useModelDescription && SCENE_REFERENCE.test(userText)) {
    return { content: 'Which scene should I illustrate? Please describe it or paste the relevant message.' };
  }
  const caption = request || description;
  if (!caption) return { content: 'What would you like the image to show?' };

  // A short, complete subject is already a usable image prompt. A model
  // description is needed when another source, such as an attachment, must
  // be translated into a visual scene.
  const source = !referenceImage && useModelDescription && description && description !== caption ? description : '';
  const scene = [prior, source, caption].filter(Boolean).join('\n\n');
  const instructions = [caption];
  if (referenceImage) instructions.push('Edit the supplied image. Keep all details outside the requested changes consistent with the reference.');
  if (prior && !referenceImage) instructions.push(`Use this earlier scene as visual context, applying the current request wherever it changes a detail: ${JSON.stringify(prior)}`);
  if (source) instructions.push(`Visual description from the supplied context: ${JSON.stringify(source)}`);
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
