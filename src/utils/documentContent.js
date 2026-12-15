import { resolveImageSceneContext } from '../services/imagePrompt.js';

function isConversationalDocumentLine(line) {
  const text = String(line || '').trim().replace(/^#{1,6}\s+/, '');
  if (!text) return false;
  return /^(sure|okay|ok|absolutely|of course|certainly)\b(?:[!.,:\s-]*$|[,!: -]+(?:here|below|i['’]ve|i have)\b)/i.test(text)
    || /^(here(?:['’]s| is)|below is|the following is)\b[\s\S]*\b(pdf|docx|word|pptx|powerpoint|presentation|document|file|markdown)\b[\s\S]*:?$/i.test(text)
    || /^i(?:['’]ve| have)\s+(created|generated|prepared|drafted|made)\b[\s\S]*:?$/i.test(text)
    || /^as requested\b[\s\S]*:?$/i.test(text)
    || /^here\s+is\s+the\s+complete\b[\s\S]*:?$/i.test(text);
}

function isDocumentMetaLine(line) {
  const text = String(line || '').trim().replace(/^#{1,6}\s+/, '');
  if (!text) return false;
  return /^\[(page\s+\d+|cover page|front cover|back cover|download button|image:\s*[^\]]+|note:\s*[^\]]*download[^\]]*)\]$/i.test(text)
    || /^download\s+(the\s+)?[\w\s-]*(pdf|docx|word document|pptx|powerpoint|presentation)\s*$/i.test(text)
    || /^\[?note:\s*[\s\S]*\b(download button|google drive|download the pdf|download the document)\b[\s\S]*\]?$/i.test(text);
}

export function sanitizeDocumentContent(content = '') {
  const original = String(content || '').trim();
  const body = original.replace(/^```(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i, '$1')
    .replace(/\[Download[^\]]*(?:PDF|DOCX|PPTX|Word|PowerPoint|Presentation|Slides|Document|File)[^\]]*\]\([^)]*\)/gi, '')
    .replace(/^\s*\[Download Button\]\s*$/gim, '');
  const lines = body.split(/\r?\n/);
  while (lines.length && (!lines[0].trim() || isConversationalDocumentLine(lines[0]) || /^#{1,6}\s*$/.test(lines[0].trim()))) {
    lines.shift();
  }
  return lines.filter((line) => !isDocumentMetaLine(line)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const formatName = '(?:pdf|docx|(?:microsoft )?word(?: document| file)?|pptx|powerpoint(?: presentation)?|slide deck|presentation|slides)';
const fileName = '(?:document|downloadable file)';
const article = '(?:(?:a|an|the|my|your|this|that|one) )?';
const formatTarget = new RegExp('\\b(?:as|into|in|to) ' + article + '(' + formatName + '|' + fileName + ')\\b', 'i');
const creation = /\b(?:create|generate|make|export|download|write|draft|prepare|produce|build|give me|send(?: me)?|provide(?: me)?|save|convert|turn|transform|put|deliver|share)\b/gi;
const directFormat = new RegExp('^\\s*(?:me\\s+)?' + article + '(?:(?:more detailed|downloadable|editable|detailed|complete|full|final|professional|formatted|short|brief|comprehensive|multi-page|[0-9]+[- ]page) )*(' + formatName + '|' + fileName + ')\\b', 'i');
const shortFormat = new RegExp('^(?:please )?(?:as |in )?' + article + '(' + formatName + ')(?: format)?(?:,? please)?[.!?]*$', 'i');
const fileReference = '(?:it|this|that|the above|the same|(?:this|that|the|my|your|the previous|the above|the same) (?:plan|outline|(?:instagram |social media )?post|caption|answer|response|report|document|content|text|proposal|draft))';
const wordsOnly = /^(?:(?:please|can you|could you|would you) )*(?:create|generate|make|send(?: me)?|give me|export|download|save) (?:an? |the )?(?:pdf|docx|word (?:document|file)|powerpoint|pptx|presentation|document)(?: version| copy)?(?:,? please)?[.!?]*$/i;
const formatOnly = new RegExp('^(?:please |(?:can|could|would) you |now )*(?:(?:export|download|convert|turn|transform|make|save|put|give me|send me|create|generate|share) (?:' +
  fileReference + '(?: (?:as|into|to|in) ' + article + '(?:' + formatName + '|' + fileName + ')(?: file| format)?)?|' +
  article + '(?:' + formatName + '|' + fileName + ')(?: (?:copy|version))? (?:of|for|from) ' + fileReference + ')|' +
  fileReference + ' (?:as|in) ' + article + formatName + ')(?:,? please)?[.!?]*$', 'i');
const informationRequest = /^(?:(?:please )?(?:explain|show me how|teach me how|tell me how)|how (?:do|can|should|would|to)|what (?:is|are)|(?:can|could) (?:i|one)|(?:can|could) you (?:explain|show me how))\b/i;
const acknowledgment = /^(?:ok(?:ay)?|sure|great|got it|thanks(?: a lot)?|thank you|you['’]re welcome|you are welcome|my pleasure)[\s.!]*$/i;

function normalizeFormat(name) {
  if (/docx|word/i.test(name)) return 'docx';
  if (/pptx|powerpoint|slide|presentation/i.test(name)) return 'pptx';
  return 'pdf';
}

function isDeliveryClaim(body) {
  return !body.includes('\n') && /^(?:(?:done[!., ]+)?(?:your|the)\b.*\b(?:ready|attached|created|downloadable)\b|(?:you can |click .* to )?download\b|i(?:['’]ll| will)\s+(?:create|prepare|generate|export)\b|\[[^\]]+\]\([^)]+\)$)/i.test(body);
}

export function isDocumentBody(content) {
  const body = sanitizeDocumentContent(content);
  if (!body || !/[\p{L}\p{N}]/u.test(body) || acknowledgment.test(body)) return false;
  const first = body.split('\n', 1)[0].replace(/^[\s#*>-]+/, '').trim();
  if (/^(?:this task is incomplete|i completed \d+ of \d+ parts)\b/i.test(first)) return false;
  const refusal = /^(?:(?:sorry|unfortunately)[,!.\s]+)?(?:as an ai[^,.]*[, ]+)?i(?: (?:can(?:not|['’]t)|could(?: not|n['’]t)|won['’]t|am unable to|am not able to)|['’]m (?:unable|not able) to)\s+(?:help|assist|comply|fulfil+l?|do|process|perform|complete|verify|access|retrieve|provide|supply|attach|download|upload|create|generate|prepare|export|deliver|make|write|produce|send|save|open|carry out)\b/i;
  if (refusal.test(first)) return false;
  if (/^\[(?:MIRA_TOOL|TOOL_CALL|IMAGE_GEN|VIDEO_GEN|WEB_SEARCH)\b|^\{\s*"(?:tool|status|name)"\s*:/i.test(body)) return false;
  // Standalone delivery claims, download links and promises are not file contents.
  if (isDeliveryClaim(body) || /_Response interrupted before completion\. Ask me to continue from here\._$/i.test(body)) return false;
  if (!body.includes('\n') && /^(?:which (?:of (?:the|these|those) \w+ |plan|document|format)|(?:can|could) you (?:share|provide|specify|clarify)|what .*(?:should I include|would you like))\b.*\?$/i.test(body)) return false;
  return true;
}

// The model writes the body; only the host can verify a completed download.
// Retry an empty file-delivery claim once. Preserve substantive refusals and
// clarification questions so they never turn into files or silent retries.
export async function recoverDocumentBody(text, writeBody) {
  if (isDocumentBody(text)) return { content: text, exportable: true };
  const body = sanitizeDocumentContent(text);
  if (body && !isDeliveryClaim(body)) return { content: text, exportable: false };
  const result = await writeBody();
  if (isDocumentBody(result)) return { content: result, exportable: true };
  return { content: 'MIRA did not receive the document contents needed to create the download. Please retry the export.', exportable: false };
}

// A post brief may separate the approved caption from design notes and scheduling details.
function getCaption(body, ask) {
  const lines = body.split('\n');
  const label = /^\s*(?:#{1,6}\s+|[-*]\s+)?(?:\*\*)?(?:(?:instagram|post|social media) )?caption(?:\*\*)?(?:\s*:\s*(?:\*\*)?\s*|\s*$)(.*)$/i;
  const labels = lines.flatMap((line, index) => label.test(line) ? [index] : []);
  if (labels.length === 0) return /\bcaption\b/i.test(ask) ? body : '';
  if (labels.length > 1) return '';
  const index = labels[0];
  const caption = [lines[index].match(label)[1]];
  const nextSection = /^(?:hashtags?|cta|call to action|posting time|schedule|(?:visual|art|design)(?:s| brief| direction| suggestion)?(?: for the post)?|image(?: prompt| idea| suggestion)?)(?:\s*[:–—]|\s*$)/i;
  for (const line of lines.slice(index + 1)) {
    const labelText = line.trim().replace(/^(?:[-*]\s+|\d+[.)]\s*)/, '').replace(/\*\*|__/g, '');
    if (/^\s*(?:#{1,6}\s+|(?:[-*]\s+)?\*\*[^*]+?:?\*\*\s*:)/.test(line) || nextSection.test(labelText)) break;
    caption.push(line);
  }
  return caption.join('\n').trim();
}

// Examine adjacent exchanges. A related illustration may intervene when the user
// explicitly asks for the plan, but its image marker can never become a document.
function previousDocumentSource(history, request) {
  const namedPlan = /\b(?:plan|outline)\b/i.test(request);
  const namedPost = /\b(?:post|caption)\b/i.test(request);
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index];
    if (!message || !['user', 'assistant'].includes(message.role)) continue;
    if (message.workspaceHistory || message.isStreaming || message.interrupted || message.clarification || message.isClarification) return null;
    const raw = String(message.content || '').trim();
    if (acknowledgment.test(raw)) continue;
    if (message.role !== 'assistant') return null;
    const previous = history[index - 1];
    if (previous?.workspaceHistory) return null;
    const ask = previous?.role === 'user' ? String(previous.content || '') : '';
    if (message.generatedMedia || /^\[(?:IMAGE|VIDEO)_GEN[:\]]/i.test(raw)) {
      if ((!namedPlan && !namedPost) || !ask || previous.attachments?.length) return null;
      const relatedImage = /\b(?:(?:of|from|for|based on|using|illustrate|depict) (?:it|this|that|the (?:above|plan|outline|post|caption))|its (?:image|illustration))\b/i.test(ask)
        || Boolean(resolveImageSceneContext(ask, history.slice(0, index - 1)));
      if (!relatedImage) return null;
      index--;
      continue;
    }
    const body = sanitizeDocumentContent(raw);
    if (!isDocumentBody(body)) return null;
    if (namedPlan && !/\b(?:plan|outline|calendar|strategy|roadmap|schedule|milestones)\b/i.test(ask + '\n' + body)) return null;
    if (namedPost && !/\b(?:post|caption)\b/i.test(ask + '\n' + body)) return null;
    if (/\bcaption\b/i.test(request)) {
      const caption = getCaption(body, ask);
      return caption ? { body: caption, format: message.exportFormat } : null;
    }
    return { body, format: message.exportFormat };
  }
  return null;
}

// An explicit format-only follow-up can reuse the approved text without another model pass.
// Requests to expand, summarize or otherwise change it must generate their own document body.
export function getDocumentExportSource(request = '', history = []) {
  const text = String(request).trim().replace(/\s+/g, ' ');
  if (!(formatOnly.test(text) || wordsOnly.test(text) || shortFormat.test(text))) return '';
  return previousDocumentSource(history, text)?.body || '';
}

// An explicit request for both artifacts can use the immediately preceding saved
// illustration. Keep its storage URL separate from chat text for future downloads.
export function getIllustratedDocument(request, history, { userId, conversationId }) {
  const imageClause = /(?:,?\s+(?:and(?: include| add)?|with|including|plus)\s+)(?:(?:the|this|that|its|our)\s+)(?:(?:saved|generated|previous|last)\s+)?(?:image|illustration|picture|artwork)(?:\s+(?:(?:that|which)\s+)?(?:you|we)\s+(?:just |already )?(?:made|created|generated|drew))?\b/i;
  const plainRequest = String(request).replace(imageClause, '').trim();
  if (plainRequest === request || !/\b(?:post|caption|plan|outline)\b/i.test(plainRequest)
    || !(formatOnly.test(plainRequest) && detectDocumentRequest(plainRequest, false, history))) return null;
  const question = 'Which saved image and post or plan should I include in the document? Please identify them in this chat.';
  const isOrdinary = message => message && !message.workspaceHistory && !message.privateTalio && !message.talioSealed
    && !message.isStreaming && !message.interrupted && !message.clarification && !message.isClarification
    && !message.attachments?.length && !message.webPage && !message.promptContent && !message.workspaceChanges?.length
    && !message.media && (!message.referenceLookup || message.referenceLookup === 'off');
  const chat = history.filter(message => ['user','assistant'].includes(message?.role));
  while (chat.length >= 2 && chat.slice(-2).every(message => isOrdinary(message) && acknowledgment.test(message.content))) {
    chat.splice(-2);
  }
  const latest = chat.at(-1);
  const image = latest?.generatedMedia?.images?.length === 1 && latest.generatedMedia.images[0];
  if (!userId || !conversationId || !image || chat.length < 4 || !chat.slice(-4).every(isOrdinary) || latest.role !== 'assistant') return { question };
  let url;
  try { url = new URL(image.url); } catch { return { question }; }
  const path = String(image.pathname || '').split('/');
  if (!url || url.protocol !== 'https:' || !url.hostname.endsWith('.public.blob.vercel-storage.com')
    || url.pathname !== '/' + image.pathname || path.length !== 4 || path[0] !== 'generated'
    || path[1] !== userId || path[2] !== conversationId || !latest.id
    || !path[3].slice(0, path[3].lastIndexOf('.')).endsWith('-' + latest.id)) return { question };
  const ask = String(chat.at(-2)?.content || '').trim();
  const subject = ask.match(/\b(?:of|for) (?:this|that) ([\p{L}\p{N}-]+)/iu)?.[1];
  if (subject && !/^(?:post|caption|plan|outline|scene|idea|concept|design|image)$/i.test(subject)
    && !chat.slice(-4, -2).some(message => String(message.content).toLowerCase().includes(subject.toLowerCase()))) return { question };
  const refersToPrevious = /\b(?:its (?:image|illustration)|(?:of|from|for|using|based on) (?:it|the above|(?:(?:this|that|the) (?:plan|outline|post|caption))))(?:\s+please)?[.!?\s]*$/i.test(ask)
    || Boolean(resolveImageSceneContext(ask, chat.slice(-4, -2)));
  if (!refersToPrevious) return { question };
  // Check the image request against this particular preceding text exchange.
  // An unrelated intervening exchange cannot supply part of the document.
  const body = getDocumentExportSource(plainRequest, chat.slice(-4));
  return body ? { body, imageUrl: url.href } : { question };
}

export function detectDocumentRequest(message = '', hasFileAttachments = false, history = []) {
  const text = String(message).trim().replace(/\s+/g, ' ');
  if (!text || informationRequest.test(text) || /\b(?:do not|don['’]t|never|no need to)\s+(?:create|generate|make|export|download|write|send|save)\b/i.test(text)) return null;
  const source = () => previousDocumentSource(history, text);
  const shorthand = shortFormat.exec(text) || (formatOnly.test(text) && formatTarget.exec(text));
  if (shorthand && (hasFileAttachments || source())) return normalizeFormat(shorthand[1]);
  for (const action of text.matchAll(creation)) {
    const after = text.slice(action.index + action[0].length);
    const destination = formatTarget.exec(after)?.[1];
    const direct = directFormat.exec(after)?.[1];
    if (destination && (!direct || /^(?:document|downloadable file)$/i.test(direct) || /^(?:convert|export|save|turn|transform)$/i.test(action[0]))) {
      return normalizeFormat(destination);
    }
    if (direct && !/^word$/i.test(direct)) return normalizeFormat(direct);
    if (/^(?:download|export|save)$/i.test(action[0])) {
      if (/\b(?:file|document)\b/i.test(after)) return 'pdf';
      if (formatOnly.test(text) && (hasFileAttachments || source())) return source()?.format || 'pdf';
    }
  }
  return null;
}

export function documentFilename(body, format) {
  const title = sanitizeDocumentContent(body).split('\n', 1)[0]
    .replace(/^[#*\s]+|[*\s]+$/g, '').replace(/[^\p{L}\p{N} _-]+/gu, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 80).trim();
  return `${title || 'MIRA document'}.${format}`;
}
