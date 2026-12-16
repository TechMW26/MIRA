import { extractImagePrompt, imagePromptCaption } from './imagePrompt.js';

const GREETING_WORDS_PATTERN = /^(?:(?:hi+|hii+|hello+|hey+|heya+|yo+|sup+|ssup+|wassup|wazzup|howdy|hola|namaste)\s*){1,3}$/i;
const GREETING_CHECK_IN_PATTERN = /^(?:(?:hi+|hii+|hello+|hey+|heya+|yo+|sup+|ssup+|wassup|wazzup|howdy|hola|namaste)\s+)?(?:what'?s\s+up|whats\s+up|how\s+are\s+(?:you|u)|how'?s\s+it\s+going|good\s+(?:morning|afternoon|evening))$/i;
const MIRA_PRONOUN_QUESTION = /^(?:mira )?(?:(?:what are|what's|what is) your (?:pronouns|gender)|(?:what|which) pronouns do you use|are you (?:male or female|female or male|(?:a )?(?:woman|man)|female|male))(?: please)?$/i;

function normalizeConversationalPrompt(text = '') {
  return String(text || '')
    .replace(/[’]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isSimpleGreeting(text = '') {
  const value = String(text || '')
    .replace(/[’]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!value) return false;
  if (value.split(/\s+/).length > 6) return false;
  return GREETING_WORDS_PATTERN.test(value) || GREETING_CHECK_IN_PATTERN.test(value);
}

export function buildGreetingResponse(text = '') {
  const value = String(text || '').toLowerCase();
  if (/good\s+morning/.test(value)) return 'Good morning! What can I help you with?';
  if (/good\s+afternoon/.test(value)) return 'Good afternoon! What can I help you with?';
  if (/good\s+evening/.test(value)) return 'Good evening! What can I help you with?';
  return 'Hey! What can I help you with?';
}

export function isAssistantIdentityQuestion(text = '') {
  const value = normalizeConversationalPrompt(text);
  if (!value || value.split(/\s+/).length > 12) return false;
  if (MIRA_PRONOUN_QUESTION.test(value)) return true;
  return /^(?:please\s+)?(?:who\s+are\s+you|what\s+are\s+you|what(?:'s|\s+is)\s+your\s+name|your\s+name|introduce\s+yourself|describe\s+yourself|tell\s+me\s+(?:(?:something|more|a\s+bit|a\s+little)\s+)?about\s+yourself|what\s+can\s+you\s+do|what\s+are\s+your\s+capabilities|how\s+can\s+you\s+help(?:\s+me)?)(?:\s+please)?$/i.test(value);
}

export function buildAssistantIdentityResponse(question = '') {
  if (MIRA_PRONOUN_QUESTION.test(normalizeConversationalPrompt(question))) {
    return "I'm a female AI assistant, and I use she/her pronouns.";
  }
  return [
    "I'm MIRA, an AI assistant built by MW FutureTech.",
    'I can help you think through questions, research current information when it is actually needed, create content, and keep follow-up questions connected to the conversation. In the desktop app, I can also work with the files and tools you explicitly give me access to.',
    "I’ll be clear about what I know, what I verified, and what I actually completed.",
  ].join('\n\n');
}

export function getMostRecentAssistantMessage(history = []) {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (history[index]?.role === 'assistant') return history[index];
  }
  return null;
}

export function generatedImageContext(message) {
  if (message?.role !== 'assistant' || message.workspaceHistory || message.webPage || message.promptContent
    || message.isStreaming || message.interrupted) return null;
  const image = message.generatedMedia?.images?.[0];
  const marker = extractImagePrompt(message.content);
  if (!image && !marker) return null;
  const prompt = imagePromptCaption(marker || message.generatedMedia?.generation?.caption || image?.prompt || '');
  const referenceImage = String(image?.url || (marker && typeof message.image === 'string' ? message.image : '') || '').trim();
  return { prompt, referenceImage };
}

export function getPreviousGeneratedImageContext(history = []) {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const context = generatedImageContext(history[index]);
    if (context) return context;
  }
  return null;
}

export function isPreviousImageEditRequest(text = '', history) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (!value || value.length > 500) return false;
  const action = /\b(edit|modify|refine|retouch|adjust|tweak|change|replace|remove|add|swap|restyle|rework|fix|improve|redo|regenerate|make|turn)\b/i;
  const explicitReference = /\b(previous|last|same|this|that)\s+(?:generated\s+)?(?:image|photo|picture|render|result|output|one)\b|\b(?:edit|modify|refine|retouch|adjust|tweak|change|replace|remove|add|swap|restyle|rework|fix|improve|redo|regenerate|make|turn)\s+(?:it|this|that|the\s+(?:image|photo|picture|render))\b/i;
  if (!action.test(value) || !explicitReference.test(value)) return false;
  if (!history || /\b(?:image|photo|picture|render)\b/i.test(value)) return true;
  // Bare references like "make it warmer" belong to the most recent reply.
  const last = getMostRecentAssistantMessage(history);
  return Boolean(last?.generatedMedia?.images?.length || extractImagePrompt(last?.content));
}
