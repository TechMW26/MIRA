import { put, del } from '@vercel/blob';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { guardRequest } from './_requestSecurity.js';
import { authenticateMiraAccount } from './auth.js';
import { gatewayImageToken } from './_gatewayImage.js';
import { generateImageResponse } from './generate-image.js';

const RETENTION_DAYS = 30;
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 4_100_000;
const NSFW_PROMPT_PATTERN = /\b(nude|nudity|naked|explicit|erotic|porn|pornographic|xxx|18\+|lewd|nsfw|genitals?|penis|vagina|sex|sexual|breasts?|nipples?)\b/i;
const INVALID_PROMPT_PATTERN = /(?:^|\[)(?:using tools?|mira_tool)|^(?:\.{2,}|…+|image|picture|photo|generated image)$/i;
const IMAGE_EXTENSIONS = new Map([
  ['image/jpeg', 'jpg'], ['image/jpg', 'jpg'], ['image/png', 'png'],
  ['image/webp', 'webp'], ['image/gif', 'gif'], ['image/avif', 'avif'],
]);

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function safeId(value = '') {
  return String(value || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
}

function belongsToOtherAccount(value, uid) {
  if (typeof value !== 'string' || value.length > 4096) return false;
  try {
    const url = new URL(value);
    if (!url.hostname.replace(/\.$/, '').endsWith('.blob.vercel-storage.com')) return false;
    const path = decodeURIComponent(url.pathname);
    return path.startsWith('/generated/') && !path.startsWith(`/generated/${safeId(uid)}/`);
  } catch { return false; }
}

async function readMediaBody(req) {
  if (Number(req.headers.get('content-length')) > MAX_BODY_BYTES) throw new RangeError();
  let length = 0;
  const chunks = [];
  for await (const chunk of req.body || []) {
    length += chunk.byteLength;
    if (length > MAX_BODY_BYTES) throw new RangeError();
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError();
  return body;
}

function mediaSigningSecret() {
  return String(process.env.MIRA_MEDIA_SIGNING_SECRET || process.env.BLOB_READ_WRITE_TOKEN || '').trim();
}

export function signMediaPath(pathname) {
  const secret = mediaSigningSecret();
  if (!secret || !pathname) return '';
  return createHmac('sha256', secret).update(String(pathname)).digest('base64url');
}

export function verifyMediaPath(pathname, token) {
  const expected = signMediaPath(pathname);
  if (!expected || !token) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(String(token));
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function handlePersistImage(body, { save = put, signal, gatewayToken } = {}) {
  const prompt = String(body?.prompt || '').trim();
  const userId = safeId(body?.userId || '');
  const conversationId = safeId(body?.conversationId || '');
  const messageId = safeId(body?.messageId || '');

  if (!prompt) return json({ error: 'Missing prompt', code: 'invalid_prompt' }, 400);
  if (prompt.length < 3 || INVALID_PROMPT_PATTERN.test(prompt)) {
    return json({ error: 'The generated image prompt is incomplete.', code: 'invalid_prompt' }, 400);
  }
  if (!userId || !conversationId || !messageId) {
    return json({ error: 'userId, conversationId and messageId are required' }, 400);
  }

  if (!String(process.env.BLOB_READ_WRITE_TOKEN || '').trim()) {
    return json({ error: 'Image storage is not configured.', code: 'storage_not_configured' }, 503);
  }
  if (body.referenceImage != null && typeof body.referenceImage !== 'string') {
    return json({ error: 'The reference image is invalid.', code: 'invalid_reference' }, 400);
  }
  const referenceImage = (body.referenceImage || '').trim();
  const response = await generateImageResponse({
    prompt, referenceImage, artworkReference: body.artworkReference, signal, gatewayToken,
    width: body?.width || (referenceImage ? undefined : 1280),
    height: body?.height || (referenceImage ? undefined : 1280),
  });
  if (!response.ok) return response;

  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const extension = IMAGE_EXTENSIONS.get(contentType);
  const bytes = await response.arrayBuffer();
  if (!extension || !bytes.byteLength) {
    return json({ error: 'The image provider returned an invalid image.', code: 'provider_request_failed' }, 502);
  }
  const safety = response.headers.get('x-mira-safety');
  const mode = response.headers.get('x-mira-image-mode') === 'edit' ? 'edit' : 'generate';
  const promptMarkedNsfw = NSFW_PROMPT_PATTERN.test(prompt);
  const nsfw = safety === 'unsafe' || promptMarkedNsfw;
  const effectiveSafety = nsfw ? 'unsafe' : 'safe';

  const createdAt = Date.now();
  const pathname = `generated/${userId}/${conversationId}/${createdAt}-${messageId}.${extension}`;
  let blob;
  try {
    blob = await save(pathname, bytes, {
      access: 'public',
      addRandomSuffix: false,
      contentType,
      cacheControlMaxAge: RETENTION_MS / 1000,
      abortSignal: signal,
    });
  } catch {
    if (signal?.aborted) return json({ error: 'The image request was cancelled.', code: 'request_aborted' }, 499);
    return json({ error: 'The generated image could not be saved to storage.', code: 'storage_write_failed' }, 503);
  }

  const expiresAt = createdAt + RETENTION_MS;
  const deleteToken = signMediaPath(pathname);
  return json({
    image: {
      url: blob.url,
      pathname,
      contentType,
      provider: response.headers.get('x-mira-image-provider') || 'pollinations',
      model: response.headers.get('x-mira-image-model'),
      prompt,
      safety: effectiveSafety,
      nsfw,
      createdAt,
      expiresAt,
      mode,
      ...(deleteToken ? { deleteToken } : {}),
      ...(referenceImage && !referenceImage.startsWith('data:') ? { referenceImage } : {}),
    },
  });
}

async function handleDelete(body) {
  const userId = safeId(body?.userId || '');
  const items = Array.isArray(body?.items)
    ? body.items
    : (Array.isArray(body?.pathnames) ? body.pathnames.map((pathname) => ({ pathname })) : []);
  if (!userId || items.length === 0) return json({ deleted: 0 });

  const ownPrefix = `generated/${userId}/`;
  const toDelete = items
    .map((value) => ({ pathname: String(value?.pathname || ''), token: String(value?.deleteToken || value?.token || '') }))
    .filter((value) => value.pathname.startsWith(ownPrefix) && verifyMediaPath(value.pathname, value.token))
    .map((value) => value.pathname);

  if (toDelete.length === 0) return json({ deleted: 0 });

  await Promise.allSettled(toDelete.map((pathname) => del(pathname)));
  return json({ deleted: toDelete.length });
}

export async function POST(req) {
  const guarded = guardRequest(req, { limit: 16, windowMs: 60_000, key: 'media' });
  if (guarded) return guarded;
  let body;
  try {
    body = await readMediaBody(req);
  } catch (error) {
    return error instanceof RangeError
      ? json({ error: 'The image request is too large.', code: 'reference_too_large' }, 413)
      : json({ error: 'A valid media request is required.' }, 400);
  }
  try {
    const action = String(body?.action || '').trim();

    if (action === 'persist-image') {
      if (Object.hasOwn(body, 'artworkReference')) {
        const account = await authenticateMiraAccount(req);
        if (!account) return json({ error: 'Sign in to edit an image with artwork.', code: 'sign_in_required' }, 401);
        if (body.userId !== account.uid || belongsToOtherAccount(body.referenceImage, account.uid)
            || belongsToOtherAccount(body.artworkReference, account.uid)) {
          return json({ error: 'The image request belongs to a different account.', code: 'account_mismatch' }, 403);
        }
      }
      return await handlePersistImage(body, { signal: req.signal, gatewayToken: gatewayImageToken(req) });
    }
    if (action === 'delete') {
      return await handleDelete(body);
    }

    return json({ error: 'Unsupported action' }, 400);
  } catch {
    return json({ error: 'The media request could not be completed.', code: 'media_request_failed' }, 500);
  }
}
