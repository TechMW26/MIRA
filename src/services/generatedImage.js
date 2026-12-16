import { cleanImagePrompt, imagePromptSeed } from './imagePrompt.js';
import { currentAccountToken } from './authenticatedAccountRequest.js';
import { fitArtworkReferences } from '../utils/imageFiles.js';

const unavailable = 'MIRA couldn’t generate the image this time. Please try again.';
const imageErrors = {
  prompt_blocked: 'MIRA can’t generate that image request. Please try a different description.',
  invalid_prompt: 'MIRA needs a description of the image you want to create.',
  prompt_too_long: 'The image description and its context exceed 32,000 characters. Please shorten the description or use a shorter scene reference.',
  invalid_reference: 'MIRA couldn’t use the reference image. Please select the image again.',
  sign_in_required: 'Please sign in to MIRA again to edit your images.',
  account_mismatch: 'Your MIRA account changed. Please reopen the chat before editing your images.',
  reference_too_large: 'The reference images are too large. Please upload smaller PNG, JPEG, or WebP copies.',
  provider_authentication_failed: 'Image generation is unavailable because MIRA’s connection to the image provider needs to be restored.',
  provider_not_configured: 'Image generation is unavailable because MIRA’s image provider has not been connected.',
  provider_balance_required: 'Image generation is unavailable because the image provider account needs credit.',
  provider_rate_limited: 'The image provider is busy. Please try again in a moment.',
  provider_request_failed: unavailable,
  storage_not_configured: 'MIRA’s image storage is unavailable. Images can be saved once the connection is restored.',
  storage_write_failed: 'MIRA generated the image, but couldn’t save it to your chat. Please try again.',
};

const statusErrors = {
  400: 'MIRA couldn’t use that image request. Please check the prompt or reference image.',
  401: imageErrors.sign_in_required,
  413: imageErrors.reference_too_large,
  429: imageErrors.provider_rate_limited,
  504: 'Image generation timed out. Please try again.',
};

// Only explicit output sizes and layout cues affect the canvas. Quoted copy
// (e.g. a sign reading "16:9") and counts in the scene stay in the artwork.
function requestedCanvas(text = '') {
  const value = String(text).replace(/"[^"]*"|“[^”]*”|https?:\/\/\S+/g, ' ');
  const pixels = /\b(\d{3,4})\s*(?:px\s*)?[x×]\s*(\d{3,4})(?:\s*px)?\b/i.exec(value);
  if (pixels) return { width: Number(pixels[1]), height: Number(pixels[2]) };
  const sizes = {
    '1:1': [1280, 1280], '4:5': [1024, 1280], '5:4': [1280, 1024],
    '16:9': [1536, 864], '9:16': [864, 1536], '3:2': [1440, 960],
    '2:3': [960, 1440], '4:3': [1280, 960], '3:4': [960, 1280],
    '2:1': [1536, 768], '1:2': [768, 1536],
  };
  const ratio = /\b(16|[1-9])\s*:\s*(16|[1-9])\b/.exec(value);
  let key = ratio && ratio[1] + ':' + ratio[2];
  if (!key && /\b(?:vertical (?:format|canvas|layout)|portrait (?:format|orientation|layout)|(?:instagram|ig) story)\b/i.test(value)) key = '9:16';
  if (!key && /\b(?:wide(?:screen| format)|landscape (?:format|orientation|layout))\b/i.test(value)) key = '16:9';
  if (!key && /\bsquare (?:image|format|canvas|layout|post)\b/i.test(value)) key = '1:1';
  return sizes[key] ? { width: sizes[key][0], height: sizes[key][1] } : null;
}

export async function persistGeneratedImageAsset({ prompt, userId, conversationId, messageId, referenceImage, artworkReference, sizeRequest, sizeContext, signal }, getToken = currentAccountToken) {
  const cleanPrompt = cleanImagePrompt(prompt);
  if (!cleanPrompt || !userId || !conversationId || !messageId) throw new Error('MIRA needs a prompt and an open chat to save an image.');

  const size = requestedCanvas(sizeRequest ?? cleanPrompt)
    || (!referenceImage && requestedCanvas(sizeContext))
    || (referenceImage ? {} : { width: 1280, height: 1280 });
  const headers = { 'Content-Type': 'application/json' };
  if (artworkReference !== undefined) {
    if (!referenceImage || !artworkReference) throw new Error(imageErrors.invalid_reference);
    [referenceImage, artworkReference] = await fitArtworkReferences(referenceImage, artworkReference, signal);
    const token = await getToken(userId);
    if (typeof token !== 'string' || token.length > 4096 || !/^[\w.-]+$/.test(token)) throw new Error(statusErrors[401]);
    headers.Authorization = `Bearer ${token}`;
  }
  let response;
  try {
    response = await fetch('/api/media', {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        action: 'persist-image', prompt: cleanPrompt, unsafe: false,
        userId, conversationId, messageId, ...size, seed: imagePromptSeed(cleanPrompt),
        ...(referenceImage ? { referenceImage } : {}),
        ...(artworkReference ? { artworkReference } : {}),
      }),
    });
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    throw new Error('MIRA lost the connection while requesting the image. Please try again when you’re connected.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = Object.hasOwn(imageErrors, data?.code)
      ? imageErrors[data.code] : statusErrors[response.status] || unavailable;
    throw new Error(message);
  }
  if (!data?.image?.url) throw new Error('MIRA didn’t receive a saved image to display. Please try again.');
  return data.image;
}

export async function generateImageReply(request, target, getToken) {
  target.signal?.throwIfAborted();
  if (!request.prompt) {
    return request.clarification
      ? { content: request.content, clarification: { ...request.clarification, imageSubject: true } }
      : { content: request.content };
  }
  try {
    const image = await persistGeneratedImageAsset({ ...target, prompt: request.prompt }, getToken);
    const { referenceImage } = target;
    const generation = {
      caption: request.caption, mode: referenceImage ? 'edit' : 'generate',
      ...(referenceImage?.startsWith('https://') ? { referenceImage } : {}),
    };
    return { content: request.content, generatedMedia: { images: [image], generation } };
  } catch (error) {
    if (target.signal?.aborted || error.name === 'AbortError') throw error;
    return { content: error.message };
  }
}
