import { cleanImagePrompt, imagePromptSeed } from './imagePrompt.js';

const unavailable = 'MIRA couldn’t generate the image this time. Please try again.';
const imageErrors = {
  prompt_blocked: 'MIRA can’t generate that image request. Please try a different description.',
  invalid_prompt: 'MIRA needs a description of the image you want to create.',
  prompt_too_long: 'The image description and its context exceed 32,000 characters. Please shorten the description or use a shorter scene reference.',
  invalid_reference: 'MIRA couldn’t use the reference image. Please select the image again.',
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
  429: imageErrors.provider_rate_limited,
  504: 'Image generation timed out. Please try again.',
};

export async function persistGeneratedImageAsset({ prompt, userId, conversationId, messageId, referenceImage, signal }) {
  const cleanPrompt = cleanImagePrompt(prompt);
  if (!cleanPrompt || !userId || !conversationId || !messageId) throw new Error('MIRA needs a prompt and an open chat to save an image.');

  let response;
  try {
    response = await fetch('/api/media', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        action: 'persist-image', prompt: cleanPrompt, unsafe: false,
        userId, conversationId, messageId, width: 1280, height: 1280, seed: imagePromptSeed(cleanPrompt),
        ...(referenceImage ? { referenceImage } : {}),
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

export async function generateImageReply(request, target) {
  target.signal?.throwIfAborted();
  if (!request.prompt) {
    return request.clarification
      ? { content: request.content, clarification: { ...request.clarification, imageSubject: true } }
      : { content: request.content };
  }
  try {
    const image = await persistGeneratedImageAsset({ ...target, prompt: request.prompt });
    const { referenceImage } = target;
    const generation = {
      caption: request.caption, mode: referenceImage ? 'edit' : 'generate',
      ...(referenceImage ? { referenceImage } : {}),
    };
    return { content: request.content, generatedMedia: { images: [image], generation } };
  } catch (error) {
    if (target.signal?.aborted || error.name === 'AbortError') throw error;
    return { content: error.message };
  }
}
