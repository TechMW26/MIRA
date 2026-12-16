import { attachedArtworkTarget } from './engine.js';
import { generatedImageContext } from './contextPolicy.js';
import { validatePublicHttpUrl } from './publicWebUrl.js';

const artworkName = /(?:^|[^a-z])(?:label|lable|logo|artwork|decal|sticker)(?:[^a-z]|$)/i;
const genericWords = new Set('a an the my our that this it one last latest earlier previous generated original attached uploaded product image photo picture render mockup front of on from chat above please'.split(' '));
const words = text => String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const sourceReply = /^(?:(?:here(?: it is| you go)?|this(?: is it)?|(?:use )?this (?:one|image|photo)|attached)[.!\s]*)?$/i;

function localTurn(message, { userId, conversationId }) {
  const owner = message?.author?.uid || message?.generatedBy?.uid || message?.userId;
  return message && !message.workspaceHistory && !message.privateTalio && !message.talioSealed
    && !message.webPage && !message.promptContent && !message.interrupted && !message.isStreaming
    && (!message.conversationId || message.conversationId === conversationId) && (!owner || owner === userId);
}

function attachmentSource(attachment) {
  const raw = String(attachment?.base64 || '');
  if (!raw || raw.startsWith('data:')) return raw;
  return `data:${attachment.mimeType || attachment.type || 'image/jpeg'};base64,${raw}`;
}

function matchesTarget(text, targetWords) {
  const tokens = new Set(words(text));
  return targetWords.every(word => tokens.has(word));
}

function previousBase(targetWords, history, scope) {
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    if (!localTurn(message, scope)) continue;
    if (message.role === 'assistant') {
      const saved = generatedImageContext(message);
      const url = validatePublicHttpUrl(saved?.referenceImage);
      if (url?.protocol !== 'https:') continue;
      // Generated paths carry their owner and conversation on current and
      // rehydrated assets. Older messages may have just a URL and marker.
      const path = message.generatedMedia?.images?.[0]?.pathname;
      const prefix = `generated/${scope.userId}/${scope.conversationId}/`;
      if ((path && path !== url.pathname.slice(1))
        || (url.pathname.startsWith('/generated/') && !url.pathname.slice(1).startsWith(prefix))) continue;
      const subject = [saved.prompt, message.generatedMedia?.images?.[0]?.prompt].join(' ');
      if (matchesTarget(subject, targetWords)) return { referenceImage: saved.referenceImage, sceneContext: saved.prompt };
    } else if (message.role === 'user' && !attachedArtworkTarget(message.content)
      && !/\b(?:this|attached|uploaded)\s+(?:label|lable|artwork|logo|sticker|decal)\b/i.test(message.content)) {
      const images = (message.attachments || []).filter(image => image?.isImage && image.base64 && !artworkName.test(image.name));
      const following = history[i + 1];
      const description = following?.role === 'assistant' && localTurn(following, scope)
        && !following.generatedMedia && !following.media && !following.taskRequested ? following.content : '';
      const matches = images.filter(image => matchesTarget(image.name, targetWords)
        || (images.length === 1 && (matchesTarget(message.content, targetWords) || matchesTarget(description, targetWords))));
      if (matches.length === 1) return { referenceImage: attachmentSource(matches[0]), sceneContext: '' };
    }
  }
  return null;
}

// An upload-only reply can complete the immediately preceding request for a
// missing base. Retain the actual attachment on its original user message.
export function resolveArtworkEdit(request, uploads, history, scope) {
  let target = uploads.length && attachedArtworkTarget(request);
  let base;
  let artwork;
  const prior = history.at(-2);
  const question = history.at(-1);
  if (!target && (question?.needsArtworkBase || question?.needsArtworkOrder)
    && question.role === 'assistant' && localTurn(question, scope) && prior?.role === 'user' && localTurn(prior, scope)) {
    const priorUploads = (prior.attachments || []).filter(item => item?.isImage);
    const priorTarget = attachedArtworkTarget(prior.content);
    const identifiesBase = /^(?:here(?:'s| is)|this is|attached is)\s+/i.test(request) &&
      matchesTarget(request, words(priorTarget).filter(word => !genericWords.has(word))) && !/[?\n]/.test(request);
    if (question.needsArtworkBase && uploads.length === 1 && priorUploads.length === 1 && (sourceReply.test(request.trim()) || identifiesBase)) {
      request = prior.content;
      target = priorTarget;
      artwork = priorUploads[0];
      base = { referenceImage: attachmentSource(uploads[0]), sceneContext: '' };
    } else if (question.needsArtworkOrder && !uploads.length && priorUploads.length === 2) {
      const which = /^(?:(?:the )?(?:artwork|label|logo) is )?(?:the )?(first|second|1|2)(?: one| image| file)?[.!\s]*$/i.exec(request.trim());
      if (which) {
        const index = /^(?:first|1)$/i.test(which[1]) ? 0 : 1;
        return { request: prior.content, referenceImage: attachmentSource(priorUploads[1 - index]), artworkReference: attachmentSource(priorUploads[index]), sceneContext: '' };
      }
    }
  }
  if (!target) return null;
  const targetWords = words(target).filter(word => !genericWords.has(word));
  if (uploads.length > 2) return { request, question: 'Please attach the base image and one artwork file for this edit.' };
  if (uploads.length === 2) {
    const label = uploads.filter(image => artworkName.test(image.name));
    const namedBase = uploads.filter(image => targetWords.length && matchesTarget(image.name, targetWords));
    const source = label.length === 1 ? uploads.find(image => image !== label[0])
      : namedBase.length === 1 ? namedBase[0] : null;
    if (!source) return { request, needsArtworkOrder: true, question: 'Which upload contains the artwork, the first or the second? I’ll use the other image as the base.' };
    base = { referenceImage: attachmentSource(source), sceneContext: '' };
    artwork = uploads.find(image => image !== source);
  }
  base ||= previousBase(targetWords, history, scope);
  if (!base) return {
    request, needsArtworkBase: true,
    question: `Please attach a photo of ${target}. I’ll apply the artwork you already sent.`,
  };
  const artworkReference = attachmentSource(artwork || uploads[0]);
  if (!base.referenceImage || !artworkReference) return { request, question: 'Please attach both images again so I can read the base and the artwork.' };
  return { request, ...base, artworkReference };
}
