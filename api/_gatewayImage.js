import { decodeImageResponse } from './_generatedImageBytes.js';
import { validatePublicHttpUrl } from './_publicUrl.js';

const origin = 'https://ai-gateway.vercel.sh/v1/images';

export function gatewayImageToken(req) {
  const platformToken = process.env.VERCEL === '1' ? req?.headers?.get('x-vercel-oidc-token') : '';
  return process.env.AI_GATEWAY_API_KEY?.trim() || platformToken || process.env.VERCEL_OIDC_TOKEN?.trim() || '';
}

function gatewayError(status, code) {
  return Object.assign(new Error('MIRA’s image gateway could not complete this request.'), { status, code });
}

export async function generateGatewayImage({ token, prompt, width, height, referenceImage, signal }) {
  const editing = Boolean(referenceImage);
  if (editing && (!validatePublicHttpUrl(referenceImage) || !referenceImage.startsWith('https://'))) {
    throw gatewayError(400, 'invalid_reference');
  }
  const body = editing
    ? { model: 'bfl/flux-kontext-pro', prompt, images: [{ image_url: referenceImage }] }
    : { model: 'bfl/flux-2-klein-4b', prompt, size: `${width}x${height}` };
  const timeout = AbortSignal.timeout(48_000);
  const response = await fetch(`${origin}/${editing ? 'edits' : 'generations'}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, n: 1, response_format: 'b64_json' }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: 'error',
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const code = String(data?.error?.code || data?.error?.type || '');
    const moderation = /safety|content_policy|moderation|content_filter/i.test(code);
    throw gatewayError(response.status, moderation ? 'prompt_blocked' : 'gateway_request_failed');
  }
  return decodeImageResponse(response);
}
