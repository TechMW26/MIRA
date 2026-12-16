import { decodeImageResponse, detectImageMime } from './_generatedImageBytes.js';
import { validatePublicHttpUrl } from './_publicUrl.js';

const origin = 'https://ai-gateway.vercel.sh/v1/images';
const preferredModel = 'microsoft/mai-image-2.7';
const fallbackModel = 'bfl/flux-2-max';
const MAX_INLINE_BYTES = 3_000_000;

// Inline artwork belongs only to this edit. Pass the original bytes directly
// to the provider without creating a second public blob or storing base64 in chat.
export function artworkEditSources(base, artwork) {
  let remainingBytes = MAX_INLINE_BYTES;
  const sources = [];
  for (const value of [base, artwork]) {
    if (typeof value !== 'string' || !value) return null;
    if (value.startsWith('data:')) {
      const prefix = /^data:(image\/(?:png|jpeg|webp));base64,/.exec(value);
      if (!prefix) return null;
      const encoded = value.slice(prefix[0].length);
      if (!encoded.length || encoded.length > 4 * Math.ceil(remainingBytes / 3)
          || encoded.length % 4 !== 0 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded)) return null;
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.length > remainingBytes || detectImageMime(bytes) !== prefix[1]) return null;
      remainingBytes -= bytes.length;
      sources.push(value);
    } else {
      if (value.length > 4096) return null;
      const url = validatePublicHttpUrl(value);
      if (url?.protocol !== 'https:' || !/[.:]/.test(url.hostname.replace(/\.$/, ''))) return null;
      sources.push(url.href);
    }
  }
  return sources[0] === sources[1] ? null : sources;
}

export function gatewayImageToken(req) {
  const platformToken = process.env.VERCEL === '1' ? req?.headers?.get('x-vercel-oidc-token') : '';
  return process.env.AI_GATEWAY_API_KEY?.trim() || platformToken || process.env.VERCEL_OIDC_TOKEN?.trim() || '';
}

function gatewayError(status, code) {
  return Object.assign(new Error('MIRA’s image gateway could not complete this request.'), { status, code });
}

function rejectionCode(status, error) {
  const types = [error?.code, error?.type].filter(value => typeof value === 'string');
  const policyCode = /safety|moderation|policy|content[_ -]?(?:filter|blocked)|prompt_blocked/i;
  const policyMessage = /content (?:policy|filter)|safety (?:policy|filter|system)|blocked by .*moderation/i;
  if (types.some(type => policyCode.test(type)) || policyMessage.test(error?.message || '')) {
    return 'prompt_blocked';
  }
  if (status === 403 && types.includes('no_providers_available')
      && /^Free tier users do not have access to this model\./i.test(error?.message || '')) {
    return 'model_entitlement_required';
  }
  if (status === 401 && types.some(type => ['authentication_error', 'invalid_api_key', 'unauthorized'].includes(type))) {
    return 'gateway_credential_rejected';
  }
  if (status === 402 && types.some(type => ['insufficient_funds', 'insufficient_balance', 'payment_required'].includes(type))) {
    return 'gateway_balance_required';
  }
  return 'gateway_request_failed';
}

export async function generateGatewayImage({ token, prompt, width, height, referenceImage, artworkSources, signal }) {
  const sources = artworkSources || (referenceImage ? [referenceImage] : []);
  const editing = sources.length > 0;
  if (!artworkSources && editing && (!validatePublicHttpUrl(referenceImage) || !referenceImage.startsWith('https://'))) {
    throw gatewayError(400, 'invalid_reference');
  }
  const input = {
    ...(editing ? { images: sources.map(image_url => ({ image_url })) } : {}),
    ...(width && height ? { size: `${width}x${height}` } : {}),
  };
  for (const model of [preferredModel, fallbackModel]) {
    signal?.throwIfAborted();
    const response = await fetch(`${origin}/${editing ? 'edits' : 'generations'}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, ...input, n: 1, response_format: 'b64_json' }),
      signal,
      redirect: 'error',
    });
    if (response.ok) return { ...await decodeImageResponse(response), model };
    const detail = await response.json().catch(() => null);
    const code = rejectionCode(response.status, detail?.error);
    if (model === preferredModel && code === 'model_entitlement_required') continue;
    throw gatewayError(response.status, code);
  }
}
