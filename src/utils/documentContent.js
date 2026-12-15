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
  if (/^(?:(?:sorry|unfortunately)[,!.\s]+)?(?:as an ai\b|i (?:can(?:not|['’]t)|could(?: not|n['’]t)|won['’]t|am unable|am not able)\b|i['’]m (?:unable|not able)\b|this task is incomplete\b|i completed \d+ of \d+ parts\b)/i.test(first)) return false;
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
  for (const line of lines.slice(index + 1)) {
    if (/^\s*(?:#{1,6}\s+|(?:[-*]\s+)?\*\*[^*]+?:?\*\*\s*:|(?:[-*]\s+)?(?:\*\*)?(?:visuals?|hashtags?|design(?: brief)?|call to action|posting time|image prompt)\b\s*:)/i.test(line)) break;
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
