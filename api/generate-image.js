export const config = { maxDuration: 60 };
import { setTimeout as delay } from 'node:timers/promises';
import { guardRequest } from './_requestSecurity.js';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const DEFAULT_SIZE = 1024;
const MAX_PROMPT_CHARS = 4000;
const MAX_REFERENCE_URL_CHARS = 4096;
const UPSTREAM_TIMEOUT_MS = 26000;
const UPSTREAM_RETRY_ATTEMPTS = 2;
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 522, 524]);
const NSFW_PROMPT_PATTERN = /\b(nude|nudity|naked|explicit|erotic|porn|pornographic|xxx|18\+|lewd|nsfw|genitals?|penis|vagina|sex|sexual|breasts?|nipples?)\b/i;
const INVALID_PROMPT_PATTERN = /(?:^|\[)(?:using tools?|mira_tool)|^(?:\.{2,}|…+|image|picture|photo|generated image)$/i;
const POLLINATIONS_ORIGIN = String(process.env.POLLINATIONS_API_URL || 'https://gen.pollinations.ai')
  .trim()
  .replace(/\/+$/, '');
const POLLINATIONS_GENERATIONS_URL = `${POLLINATIONS_ORIGIN}/v1/images/generations`;
const FRESH_IMAGE_MODEL = 'klein';
const EDIT_IMAGE_MODEL = 'kontext';

function compactPrompt(value = '') {
  const compact = String(value || '').replace(/\s+/g, ' ').trim();
  if (compact.length <= MAX_PROMPT_CHARS) return compact;
  return compact.slice(0, MAX_PROMPT_CHARS).replace(/\s+\S*$/, '').trim();
}

function boundedSize(value) {
  const size = Number(value || DEFAULT_SIZE);
  if (!Number.isFinite(size)) return DEFAULT_SIZE;
  return Math.max(512, Math.min(1280, Math.round(size)));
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
    model: normalizedReference ? EDIT_IMAGE_MODEL : FRESH_IMAGE_MODEL,
    n: 1,
    size: `${width}x${height}`,
    quality: 'high',
    response_format: 'b64_json',
    safe: 'true,nsfw',
    ...(normalizedReference ? { image: normalizedReference } : {}),
  };
}

async function fetchGenerationWithRetries(payload, pollinationsKey, signal) {
  for (let attempt = 0; attempt < UPSTREAM_RETRY_ATTEMPTS; attempt += 1) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
    const attemptSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;
    const lastAttempt = attempt === UPSTREAM_RETRY_ATTEMPTS - 1;
    try {
      const upstream = await fetch(POLLINATIONS_GENERATIONS_URL, {
        method: 'POST',
        signal: attemptSignal,
        redirect: 'follow',
        headers: {
          Authorization: `Bearer ${pollinationsKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'MIRA-GeneratedImage/1.0',
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache',
        },
        body: JSON.stringify(payload),
      });
      if (upstream.ok || !RETRYABLE_STATUS.has(upstream.status) || lastAttempt) {
        return upstream;
      }
      await upstream.body?.cancel().catch(() => {});
    } catch (error) {
      if (lastAttempt || signal?.aborted) throw error;
    }
    await delay(900 + attempt * 900, undefined, { signal });
  }
  throw new Error('Image generation failed');
}

function detectImageMime(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 4, 8) === 'ftyp' && bytes.length >= 16) {
    const boxSize = Math.min(bytes.readUInt32BE(0), bytes.length);
    for (let offset = 8; offset + 4 <= boxSize; offset += 4) {
      if (offset !== 12 && /^(avif|avis)$/.test(bytes.toString('ascii', offset, offset + 4))) return 'image/avif';
    }
  }
  return '';
}

async function decodeImageResponse(upstream) {
  const payload = await upstream.json();
  const item = payload?.data?.[0];
  const encoded = String(item?.b64_json || '').replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
  if (!encoded || !/^[a-z0-9+/=\s]+$/i.test(encoded)) {
    throw new Error('Pollinations returned no image data');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new Error('Generated image has an invalid size');
  }
  const contentType = detectImageMime(bytes);
  if (!contentType) throw new Error('Pollinations returned an unsupported image format');
  return { bytes, contentType };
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

async function upstreamFailureResponse(upstream) {
  await upstream.body?.cancel?.().catch?.(() => {});
  const headers = { 'X-MIRA-Upstream-Status': String(upstream.status) };
  switch (upstream.status) {
    case 401:
    case 403:
      return failureResponse(503, 'provider_authentication_failed', 'The image provider rejected its server credential.', headers);
    case 402:
      return failureResponse(503, 'provider_balance_required', 'The image provider account requires additional balance.', headers);
    case 429:
      return failureResponse(503, 'provider_rate_limited', 'The image provider is temporarily rate limited.', headers);
    default:
      return failureResponse(502, 'provider_request_failed', 'The image provider could not complete the request.', headers);
  }
}

export async function generateImageResponse({ prompt, width, height, referenceImage = '', signal }) {
  const rawPrompt = compactPrompt(prompt);
  if (!rawPrompt) {
    return failureResponse(400, 'invalid_prompt', 'Missing prompt');
  }
  if (rawPrompt.length < 3 || INVALID_PROMPT_PATTERN.test(rawPrompt)) {
    return failureResponse(400, 'invalid_prompt', 'The image prompt is incomplete.');
  }
  if (NSFW_PROMPT_PATTERN.test(rawPrompt)) {
    return failureResponse(400, 'prompt_blocked', 'This prompt is blocked by the image safety policy.');
  }

  const normalizedReference = normalizeReferenceImage(referenceImage);
  if (normalizedReference === null) {
    return failureResponse(400, 'invalid_reference', 'The reference image URL is invalid.');
  }

  const pollinationsKey = process.env.POLLINATIONS_IMAGE_API_KEY?.trim()
    || process.env.POLLINATIONS_API_KEY?.trim();
  if (!pollinationsKey) {
    return failureResponse(503, 'provider_not_configured', 'The image provider is not configured.');
  }

  try {
    const payload = buildPollinationsPayload({
      prompt: rawPrompt,
      width: boundedSize(width),
      height: boundedSize(height),
      referenceImage: normalizedReference,
    });
    const upstream = await fetchGenerationWithRetries(payload, pollinationsKey, signal);
    if (!upstream.ok) {
      return upstreamFailureResponse(upstream);
    }

    const { bytes, contentType } = await decodeImageResponse(upstream);
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400, immutable',
        'Access-Control-Allow-Origin': '*',
        'X-MIRA-Safety': 'safe',
        'X-MIRA-Image-Provider': 'pollinations',
        'X-MIRA-Image-Mode': normalizedReference ? 'edit' : 'generate',
      },
    });
  } catch (error) {
    if (signal?.aborted) return failureResponse(499, 'request_aborted', 'The image request was cancelled.');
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
  return generateImageResponse({
    prompt: searchParams.get('prompt'),
    width: searchParams.get('width'),
    height: searchParams.get('height'),
    referenceImage: searchParams.get('referenceImage'),
    signal: req.signal,
  });
}
