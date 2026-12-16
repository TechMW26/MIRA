export const config = { maxDuration: 120 };
import { artworkEditSources, gatewayImageToken, generateGatewayImage } from './_gatewayImage.js';
import { decodeImageResponse } from './_generatedImageBytes.js';
import { guardRequest } from './_requestSecurity.js';

const DEFAULT_SIZE = 1024;
const MAX_IMAGE_PIXELS = 2048 * 2048;
const MAX_PROMPT_CHARS = 32_000;
const MAX_REFERENCE_URL_CHARS = 4096;
// Leave time within the 120s function duration to save the completed image.
const GENERATION_TIMEOUT_MS = 100_000;
const NSFW_PROMPT_PATTERN = /\b(nude|nudity|naked|explicit|erotic|porn|pornographic|xxx|18\+|lewd|nsfw|genitals?|penis|vagina|sex|sexual|breasts?|nipples?)\b/i;
const INVALID_PROMPT_PATTERN = /(?:^|\[)(?:using tools?|mira_tool)|^(?:\.{2,}|…+|image|picture|photo|generated image)$/i;
const POLLINATIONS_ORIGIN = String(process.env.POLLINATIONS_API_URL || 'https://gen.pollinations.ai')
  .trim()
  .replace(/\/+$/, '');
const POLLINATIONS_GENERATIONS_URL = `${POLLINATIONS_ORIGIN}/v1/images/generations`;
const POLLINATIONS_IMAGE_MODEL = 'black-forest-labs/flux.2-max';

function boundedDimensions(width, height, minSide) {
  const dimension = value => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.max(1, Math.min(n, MAX_IMAGE_PIXELS)) : DEFAULT_SIZE;
  };
  const w = dimension(width);
  const h = dimension(height);
  const scale = Math.min(
    Math.max(1, minSide / Math.min(w, h)),
    Math.sqrt(MAX_IMAGE_PIXELS / (w * h)),
    (MAX_IMAGE_PIXELS / minSide) / Math.max(w, h),
  );
  return { width: Math.max(minSide, Math.floor(w * scale)), height: Math.max(minSide, Math.floor(h * scale)) };
}

function normalizeReferenceImage(value = '') {
  const candidate = String(value || '').trim();
  if (!candidate) return '';
  if (candidate.length > MAX_REFERENCE_URL_CHARS) return null;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function buildPollinationsPayload({ prompt, width, height, referenceImage = '' }) {
  const normalizedReference = normalizeReferenceImage(referenceImage);
  if (normalizedReference === null) throw new TypeError('Invalid reference image URL');

  return {
    prompt,
    model: POLLINATIONS_IMAGE_MODEL,
    n: 1,
    ...(width && height ? { size: `${width}x${height}` } : {}),
    quality: 'high',
    response_format: 'b64_json',
    safe: 'true,nsfw',
    ...(normalizedReference ? { image: normalizedReference } : {}),
  };
}

function fetchPollinationsImage(payload, pollinationsKey, signal) {
  return fetch(POLLINATIONS_GENERATIONS_URL, {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${pollinationsKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'MIRA-GeneratedImage/1.0',
      'Cache-Control': 'no-cache',
    },
    body: JSON.stringify(payload),
  });
}

function imageResponse({ bytes, contentType }, provider, model, referenceImage) {
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=86400, immutable',
      'Access-Control-Allow-Origin': '*',
      'X-MIRA-Safety': 'safe',
      'X-MIRA-Image-Provider': provider,
      'X-MIRA-Image-Model': model,
      'X-MIRA-Image-Mode': referenceImage ? 'edit' : 'generate',
    },
  });
}

function failureResponse(status, code, error, headers = {}) {
  return new Response(JSON.stringify({ error, code }), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...headers,
    },
  });
}

function upstreamFailureResponse(status, code) {
  const headers = { 'X-MIRA-Upstream-Status': String(status) };
  if (['prompt_blocked', 'content_blocked', 'content_policy_violation'].includes(code)) {
    return failureResponse(400, 'prompt_blocked', 'This prompt is blocked by the image safety policy.', headers);
  }
  if (['invalid_reference', 'invalid_image_url', 'failed_to_download_image'].includes(code)) {
    return failureResponse(400, 'invalid_reference', 'The reference image URL is invalid or unavailable.', headers);
  }
  switch (status) {
    case 401:
      return failureResponse(503, 'provider_authentication_failed', 'The image provider rejected its server credential.', headers);
    case 402:
      return failureResponse(503, 'provider_balance_required', 'The image provider account requires additional balance.', headers);
    case 429:
      return failureResponse(503, 'provider_rate_limited', 'The image provider is temporarily rate limited.', headers);
    case 408:
    case 504:
      return failureResponse(504, 'provider_timeout', 'Image generation timed out.', headers);
    default:
      return failureResponse(502, 'provider_request_failed', 'The image provider could not complete the request.', headers);
  }
}

export async function generateImageResponse({ prompt, width, height, referenceImage = '', artworkReference, signal, gatewayToken = gatewayImageToken() }) {
  const rawPrompt = String(prompt || '').trim();
  if (rawPrompt.length > MAX_PROMPT_CHARS) {
    return failureResponse(400, 'prompt_too_long', 'The image description exceeds the provider limit of 32,000 characters.');
  }
  if (!rawPrompt) {
    return failureResponse(400, 'invalid_prompt', 'Missing prompt');
  }
  if (rawPrompt.length < 3 || INVALID_PROMPT_PATTERN.test(rawPrompt)) {
    return failureResponse(400, 'invalid_prompt', 'The image prompt is incomplete.');
  }
  if (NSFW_PROMPT_PATTERN.test(rawPrompt)) {
    return failureResponse(400, 'prompt_blocked', 'This prompt is blocked by the image safety policy.');
  }

  const artworkEdit = artworkReference !== undefined;
  const artworkSources = artworkEdit ? artworkEditSources(referenceImage, artworkReference) : undefined;
  if (artworkEdit && !artworkSources) {
    return failureResponse(400, 'invalid_reference', 'Two valid images are required: the original image and the artwork.');
  }
  if (artworkEdit && !gatewayToken) {
    return failureResponse(503, 'provider_not_configured', 'The image editing provider is not configured.');
  }
  const normalizedReference = artworkEdit ? artworkSources[0] : normalizeReferenceImage(referenceImage);
  if (normalizedReference === null) {
    return failureResponse(400, 'invalid_reference', 'The reference image URL is invalid.');
  }

  const pollinationsKey = process.env.POLLINATIONS_IMAGE_API_KEY?.trim()
    || process.env.POLLINATIONS_API_KEY?.trim();
  const timeout = AbortSignal.timeout(GENERATION_TIMEOUT_MS);
  const generationSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const imageRequest = {
    prompt: rawPrompt,
    ...(!normalizedReference || (width && height) ? boundedDimensions(width, height, gatewayToken ? 768 : 512) : {}),
    referenceImage: normalizedReference,
    artworkSources,
    signal: generationSignal,
  };
  try {
    generationSignal.throwIfAborted();
    if (gatewayToken) {
      try {
        const image = await generateGatewayImage({ ...imageRequest, token: gatewayToken });
        return imageResponse(image, 'vercel-ai-gateway', image.model, normalizedReference);
      } catch (error) {
        // Only explicit account rejections establish that generation never began.
        const accessRejected = ['gateway_credential_rejected', 'gateway_balance_required', 'model_entitlement_required'].includes(error?.code);
        if (artworkEdit || !pollinationsKey || !accessRejected) throw error;
      }
    }
    if (!pollinationsKey) {
      return failureResponse(503, 'provider_not_configured', 'The image provider is not configured.');
    }
    generationSignal.throwIfAborted();
    const upstream = await fetchPollinationsImage(buildPollinationsPayload(imageRequest), pollinationsKey, generationSignal);
    if (!upstream.ok) {
      const detail = await upstream.json().catch(() => null);
      return upstreamFailureResponse(upstream.status, detail?.error?.code);
    }
    return imageResponse(await decodeImageResponse(upstream), 'pollinations', POLLINATIONS_IMAGE_MODEL, normalizedReference);
  } catch (error) {
    if (signal?.aborted) return failureResponse(499, 'request_aborted', 'The image request was cancelled.');
    if (error?.status) return upstreamFailureResponse(error.status, error.code);
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return timedOut
      ? failureResponse(504, 'provider_timeout', 'Image generation timed out.')
      : failureResponse(502, 'provider_request_failed', 'Image generation failed.');
  }
}

export async function GET(req) {
  const guarded = guardRequest(req, { limit: 12, windowMs: 60_000, key: 'generate-image' });
  if (guarded) return guarded;
  const { searchParams } = new URL(req.url);
  if (searchParams.has('artworkReference')) {
    return failureResponse(400, 'invalid_reference', 'Submit artwork edits through the authenticated media endpoint.');
  }
  return generateImageResponse({
    prompt: searchParams.get('prompt'),
    width: searchParams.get('width'),
    height: searchParams.get('height'),
    referenceImage: searchParams.get('referenceImage'),
    signal: req.signal,
    gatewayToken: gatewayImageToken(req),
  });
}
