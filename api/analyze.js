import { authenticateMiraAccount } from './auth.js';
import { gatewayImageToken } from './_gatewayImage.js';
import { guardRequest } from './_requestSecurity.js';

export const config = { maxDuration: 60 };

const MAX_BODY_BYTES = 12 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PROMPT_CHARS = 12000;
const MAX_IMAGES = 6;
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const ALLOWED_IMAGE_MIME = /^image\/(?:png|jpe?g|webp|gif|heic|heif)$/i;
const POLLINATIONS_ORIGIN = String(process.env.POLLINATIONS_API_URL || 'https://gen.pollinations.ai')
  .trim()
  .replace(/\/+$/, '');
const GATEWAY_CHAT_URL = 'https://ai-gateway.vercel.sh/v1/chat/completions';
const GATEWAY_VISION_MODEL = 'openai/gpt-4o-mini';
const POLLINATIONS_CHAT_URL = `${POLLINATIONS_ORIGIN}/v1/chat/completions`;

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
    },
  });
}

function normalizeBase64(value = '') {
  return String(value || '')
    .replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '')
    .replace(/\s+/g, '');
}

function decodedSize(base64 = '') {
  const padding = base64.endsWith('==') ? 2 : (base64.endsWith('=') ? 1 : 0);
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function visionError(status, message) {
  return Object.assign(new Error(message), { status });
}

function buildVisionMessages({ prompt = '', images = [] } = {}) {
  const cleanPrompt = String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, MAX_PROMPT_CHARS);
  if (!cleanPrompt) throw visionError(400, 'A prompt is required for image analysis.');
  if (!Array.isArray(images) || images.length === 0) throw visionError(400, 'At least one image is required.');
  if (images.length > MAX_IMAGES) throw visionError(400, `A maximum of ${MAX_IMAGES} images can be analyzed at once.`);

  const imageParts = images.map((image) => {
    const mimeType = String(image?.mimeType || image?.type || '').toLowerCase().trim();
    const data = normalizeBase64(image?.base64 || image?.data || '');
    if (!ALLOWED_IMAGE_MIME.test(mimeType)) throw visionError(400, 'Unsupported image type.');
    if (!data || !/^[a-z0-9+/]+={0,2}$/i.test(data)) throw visionError(400, 'Invalid image data.');
    if (decodedSize(data) > MAX_IMAGE_BYTES) throw visionError(400, 'An image exceeds the 8 MB analysis limit.');
    return { type: 'image_url', image_url: { url: `data:${mimeType};base64,${data}` } };
  });

  return [{ role: 'user', content: [{ type: 'text', text: cleanPrompt }, ...imageParts] }];
}

export function buildPollinationsVisionPayload(input) {
  return {
    model: String(process.env.POLLINATIONS_VISION_MODEL || 'openai').trim(),
    messages: buildVisionMessages(input),
  };
}

function providerFailure(status, problem = {}) {
  const reason = String(problem?.code || problem?.type || '');
  if (/content_filter|content_policy|prompt_blocked|moderation|safety/i.test(reason)) {
    return visionError(422, 'The image provider declined this request under its content policy.');
  }
  if (status === 402 || /insufficient_(?:quota|credits|funds|balance)|payment_required/i.test(reason)) {
    return visionError(503, 'Image analysis is unavailable because the provider account needs credit.');
  }
  if (status === 401) return visionError(503, 'Image analysis is unavailable because the provider rejected its server credential.');
  if (status === 403) return visionError(503, 'The provider denied access to the configured image-analysis model.');
  if (status === 404) return visionError(503, 'The configured image-analysis model is unavailable.');
  if (status === 429) return visionError(429, 'Image analysis is temporarily rate limited.');
  if (status === 408 || status === 504) return visionError(504, 'Image analysis timed out.');
  return visionError(502, 'The image provider could not analyze this request.');
}

async function requestAnalysis({ url, token, payload, signal }) {
  if (!token) throw visionError(503, 'The image-analysis provider is not configured.');
  const requestBody = JSON.stringify(payload);
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(22_000);
    const attemptSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response, data;
    try {
      response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: requestBody, signal: attemptSignal, redirect: 'error',
      });
      data = await response.json().catch(() => null);
    } catch {
      signal?.throwIfAborted();
      if (attempt === 0) continue;
      throw providerFailure(timeout.aborted ? 504 : 502);
    }
    if (!response.ok) {
      if (attempt === 0 && RETRYABLE_STATUS.has(response.status)) {
        await new Promise(resolve => setTimeout(resolve, 350));
        continue;
      }
      throw providerFailure(response.status, data?.error);
    }
    if (data?.error) throw providerFailure(502, data.error);
    const choice = data?.choices?.[0];
    if (choice?.finish_reason === 'content_filter' || choice?.message?.refusal) {
      throw providerFailure(422, { code: 'content_filter' });
    }
    const content = choice?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw visionError(502, 'Image analysis returned no text.');
    // Pollinations can return an account notice inside a successful completion.
    if (url === POLLINATIONS_CHAT_URL
        && /^This request needs about [^\n]{1,60} available\. That is more than your balance\./i.test(content.trim())
        && /Pollinations account/i.test(content)) {
      throw providerFailure(402);
    }
    return content.trim();
  }
}

export async function generatePollinationsVisionAnalysis({ prompt, images, signal } = {}) {
  const payload = buildPollinationsVisionPayload({ prompt, images });
  return requestAnalysis({ url: POLLINATIONS_CHAT_URL, token: process.env.POLLINATIONS_API_KEY?.trim(), payload, signal });
}

export async function generateVisionAnalysis({ prompt, images, signal, gatewayToken = gatewayImageToken() } = {}) {
  // Choose a single provider before sending attachments or consented screen captures.
  if (!gatewayToken) return generatePollinationsVisionAnalysis({ prompt, images, signal });
  const payload = { model: GATEWAY_VISION_MODEL, messages: buildVisionMessages({ prompt, images }), max_tokens: 2048 };
  return requestAnalysis({ url: GATEWAY_CHAT_URL, token: gatewayToken, payload, signal });
}

export async function POST(req) {
  const guarded = guardRequest(req, { limit: 12, windowMs: 60_000, key: 'analyze' });
  if (guarded) return guarded;
  if (Number(req.headers.get('content-length')) > MAX_BODY_BYTES) return json({ error: 'Request body is too large.' }, 413);
  let body;
  try {
    const raw = await req.text();
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return json({ error: 'Request body is too large.' }, 413);
    body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
  } catch {
    return json({ error: 'A valid image-analysis request is required.' }, 400);
  }
  try {
    const account = await authenticateMiraAccount(req, body);
    if (!account?.uid) return json({ error: 'Sign in to analyze an image.' }, 401);
    if (body.accountId !== undefined && body.accountId !== account.uid) return json({ error: 'Your MIRA account changed. Reopen this chat to continue.' }, 403);
  } catch {
    return json({ error: 'MIRA could not verify your sign-in. Please try again.' }, 503);
  }
  try {
    const result = await generateVisionAnalysis({
      prompt: body.prompt, images: body.images, signal: req.signal, gatewayToken: gatewayImageToken(req),
    });
    return json({ result });
  } catch (error) {
    if (req.signal.aborted) return json({ error: 'Image analysis was cancelled.' }, 499);
    return error.status ? json({ error: error.message }, error.status) : json({ error: 'Image analysis failed.' }, 502);
  }
}
