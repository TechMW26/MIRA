import { decodeImageResponse } from './_generatedImageBytes.js';
import { validatePublicHttpUrl } from './_publicUrl.js';

const origin = 'https://ai-gateway.vercel.sh/v1/images';
const preferredModel = 'microsoft/mai-image-2.7';
const fallbackModel = 'bfl/flux-2-max';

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

export async function generateGatewayImage({ token, prompt, width, height, referenceImage, signal }) {
  const editing = Boolean(referenceImage);
  if (editing && (!validatePublicHttpUrl(referenceImage) || !referenceImage.startsWith('https://'))) {
    throw gatewayError(400, 'invalid_reference');
  }
  const input = {
    ...(editing ? { images: [{ image_url: referenceImage }] } : {}),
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
