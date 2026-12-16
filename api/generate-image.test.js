import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPollinationsPayload,
  generateImageResponse,
  GET,
} from './generate-image.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRxkAAAAASUVORK5CYII=';

beforeEach((t) => {
  for (const key of ['POLLINATIONS_IMAGE_API_KEY', 'POLLINATIONS_API_KEY', 'AI_GATEWAY_API_KEY', 'VERCEL_OIDC_TOKEN']) {
    const original = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  process.env.POLLINATIONS_API_KEY = 'test-key';
});

test('uses FLUX.2 Max for fresh images and cannot accept a client-selected model', () => {
  const payload = buildPollinationsPayload({
    prompt: 'an elephant',
    width: 1024,
    height: 1024,
    model: 'zimage',
  });
  assert.equal(payload.model, 'black-forest-labs/flux.2-max');
  assert.equal(payload.image, undefined);
  assert.equal(payload.response_format, 'b64_json');
});

test('uses FLUX.2 Max and sends the exact previous image for edits', () => {
  const payload = buildPollinationsPayload({
    prompt: 'make the sky blue',
    width: 1024,
    height: 1024,
    referenceImage: 'https://blob.example/previous.png',
  });
  assert.equal(payload.model, 'black-forest-labs/flux.2-max');
  assert.equal(payload.image, 'https://blob.example/previous.png');
});

test('requires a server-side Pollinations key', async () => {
  const originalKey = process.env.POLLINATIONS_API_KEY;
  delete process.env.POLLINATIONS_API_KEY;
  try {
    const response = await GET(new Request('http://localhost/api/generate-image?prompt=an%20elephant'));
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'provider_not_configured');
  } finally {
    if (originalKey === undefined) delete process.env.POLLINATIONS_API_KEY;
    else process.env.POLLINATIONS_API_KEY = originalKey;
  }
});

test('posts a fresh generation to Pollinations with FLUX.2 Max and bearer authentication', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.POLLINATIONS_API_KEY;
  const requests = [];
  process.env.POLLINATIONS_API_KEY = 'server-secret';
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({
      created: Date.now(),
      data: [{ b64_json: PNG, media_type: 'image/jpeg' }],
      usage: {},
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    const response = await GET(new Request('http://localhost/api/generate-image?prompt=an%20elephant'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(PNG, 'base64'));
    assert.equal(response.headers.get('x-mira-image-mode'), 'generate');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://gen.pollinations.ai/v1/images/generations');
    assert.equal(requests[0].options.method, 'POST');
    assert.equal(requests[0].options.headers.Authorization, 'Bearer server-secret');
    assert.equal(requests[0].body.model, 'black-forest-labs/flux.2-max');
    assert.equal(requests[0].body.image, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.POLLINATIONS_API_KEY;
    else process.env.POLLINATIONS_API_KEY = originalKey;
  }
});

test('posts edits with FLUX.2 Max and the previous image reference', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.POLLINATIONS_API_KEY;
  let body;
  process.env.POLLINATIONS_API_KEY = 'server-secret';
  globalThis.fetch = async (_url, options = {}) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({
      created: Date.now(),
      data: [{ b64_json: Buffer.from([255, 216, 255, 0]).toString('base64'), media_type: 'image/jpeg' }],
      usage: {},
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    const requestUrl = new URL('http://localhost/api/generate-image');
    requestUrl.searchParams.set('prompt', 'make the sky blue');
    requestUrl.searchParams.set('referenceImage', 'https://blob.example/previous.png');
    const response = await GET(new Request(requestUrl));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-mira-image-mode'), 'edit');
    assert.equal(body.model, 'black-forest-labs/flux.2-max');
    assert.equal(body.image, 'https://blob.example/previous.png');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.POLLINATIONS_API_KEY;
    else process.env.POLLINATIONS_API_KEY = originalKey;
  }
});

test('surfaces rejected provider credentials without retrying', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.POLLINATIONS_API_KEY;
  let attempts = 0;
  process.env.POLLINATIONS_API_KEY = 'stale-server-secret';
  globalThis.fetch = async () => {
    attempts += 1;
    return new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const response = await GET(new Request('http://localhost/api/generate-image?prompt=an%20elephant'));
    const payload = await response.json();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('x-mira-upstream-status'), '401');
    assert.equal(payload.code, 'provider_authentication_failed');
    assert.match(payload.error, /credential/i);
    assert.equal(attempts, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.POLLINATIONS_API_KEY;
    else process.env.POLLINATIONS_API_KEY = originalKey;
  }
});

test('returns the provider balance error to the persistence flow without retrying', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('private provider details', { status: 402 }));
  const response = await generateImageResponse({ prompt: 'a flying elephant' });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('x-mira-upstream-status'), '402');
  assert.deepEqual(await response.json(), {
    code: 'provider_balance_required',
    error: 'The image provider account requires additional balance.',
  });
  assert.equal(upstream.mock.callCount(), 1);
});

test('prefers the dedicated server image key without changing the shared key', async (t) => {
  process.env.POLLINATIONS_IMAGE_API_KEY = 'image-only-test-credential';
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ b64_json: PNG }] }));
  const response = await generateImageResponse({ prompt: 'a flying elephant' });
  assert.equal(response.status, 200);
  assert.equal(upstream.mock.calls[0].arguments[1].headers.Authorization, 'Bearer image-only-test-credential');
});

test('rejects non-image bytes even when the provider labels them as PNG', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: [{ b64_json: Buffer.from('<html>Provider error</html>').toString('base64'), media_type: 'image/png' }],
  }));
  const response = await generateImageResponse({ prompt: 'a flying elephant', gatewayToken: 'test-gateway-key' });
  assert.equal(response.status, 502);
  assert.equal((await response.json()).code, 'provider_request_failed');
  assert.equal(provider.mock.callCount(), 1);
});

test('cancelling a generation stops provider retries', async (t) => {
  const controller = new AbortController();
  const upstream = t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    controller.abort();
    signal.throwIfAborted();
  });
  const response = await generateImageResponse({ prompt: 'a flying elephant', signal: controller.signal });
  assert.equal(response.status, 499);
  assert.equal((await response.json()).code, 'request_aborted');
  assert.equal(upstream.mock.callCount(), 1);
});

test('uses MAI-Image-2.7 first when both image services are configured', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ b64_json: PNG }] }));
  const response = await generateImageResponse({ prompt: 'a flying elephant', gatewayToken: 'test-gateway-key' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-mira-image-provider'), 'vercel-ai-gateway');
  assert.equal(response.headers.get('x-mira-image-mode'), 'generate');
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(PNG, 'base64'));
  assert.equal(upstream.mock.callCount(), 1);
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(url, 'https://ai-gateway.vercel.sh/v1/images/generations');
  const body = JSON.parse(options.body);
  assert.equal(body.model, 'microsoft/mai-image-2.7');
  assert.equal(body.prompt, 'a flying elephant');
  assert.equal(body.size, '1024x1024');
  assert.equal(response.headers.get('x-mira-image-model'), body.model);
});

for (const [status, type] of [[401, 'authentication_error'], [402, 'insufficient_funds']]) {
  test(`uses the configured Pollinations service after an explicit gateway ${type} rejection`, async (t) => {
    const upstream = t.mock.method(globalThis, 'fetch', async (url) => {
      if (new URL(url).hostname === 'ai-gateway.vercel.sh') return Response.json({ error: { type } }, { status });
      return Response.json({ data: [{ b64_json: PNG }] });
    });
    const referenceImage = 'https://blob.example/previous.png';
    const response = await generateImageResponse({ prompt: 'make the sky blue', referenceImage, gatewayToken: 'test-gateway-key' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-mira-image-provider'), 'pollinations');
    assert.equal(response.headers.get('x-mira-image-model'), 'black-forest-labs/flux.2-max');
    assert.equal(response.headers.get('x-mira-image-mode'), 'edit');
    assert.equal(upstream.mock.callCount(), 2);
    assert.equal(JSON.parse(upstream.mock.calls[1].arguments[1].body).image, referenceImage);
  });
}

test('a gateway model entitlement rejection preserves the prompt and original reference on FLUX.2 Max', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(new URL(url).pathname, '/v1/images/edits');
    if (JSON.parse(body).model === 'microsoft/mai-image-2.7') {
      return Response.json({ error: {
        type: 'no_providers_available', message: 'Free tier users do not have access to this model.',
      } }, { status: 403 });
    }
    return Response.json({ data: [{ b64_json: PNG }] });
  });
  const referenceImage = 'https://blob.example/previous.png';
  const response = await generateImageResponse({ prompt: 'change the sky', referenceImage, gatewayToken: 'test-gateway-key' });
  assert.equal(response.headers.get('x-mira-image-model'), 'bfl/flux-2-max');
  assert.equal(provider.mock.callCount(), 2);
  const bodies = provider.mock.calls.map(call => JSON.parse(call.arguments[1].body));
  assert.deepEqual(bodies[0].images, [{ image_url: referenceImage }]);
  assert.deepEqual(bodies[1], { ...bodies[0], model: 'bfl/flux-2-max' });
});

test('edits the original reference through the gateway when Pollinations is unconfigured', async (t) => {
  delete process.env.POLLINATIONS_API_KEY;
  process.env.AI_GATEWAY_API_KEY = 'test-gateway-key';
  const referenceImage = 'https://blob.example/previous.png';
  const provider = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ b64_json: PNG }] }));
  const response = await generateImageResponse({ prompt: 'add white clouds', referenceImage });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-mira-image-mode'), 'edit');
  assert.equal(response.headers.get('x-mira-image-provider'), 'vercel-ai-gateway');
  assert.equal(provider.mock.callCount(), 1);
  const [url, options] = provider.mock.calls[0].arguments;
  assert.equal(new URL(url).pathname, '/v1/images/edits');
  const body = JSON.parse(options.body);
  assert.equal(body.model, 'microsoft/mai-image-2.7');
  assert.equal(response.headers.get('x-mira-image-model'), body.model);
  assert.deepEqual(body.images, [{ image_url: referenceImage }]);
  assert.equal(body.size, undefined);
});

for (const [width, height, expectedSize, editing] of [
  [1920, 1080, '1920x1080', false],
  [864, 1536, '864x1536', true],
  [1280, 720, '1365x768', false],
  [4096, 4096, '2048x2048', false],
]) {
  test(`requests provider-compatible dimensions for ${width}×${height} ${editing ? 'edits' : 'generations'}`, async (t) => {
    const provider = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ b64_json: PNG }] }));
    const response = await generateImageResponse({
      width, height, prompt: 'a blue sphere', gatewayToken: 'test-gateway-key',
      referenceImage: editing ? 'https://blob.example/previous.png' : '',
    });
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(provider.mock.calls[0].arguments[1].body).size, expectedSize);
  });
}

for (const [status, code, expectedCode] of [
  [400, 'content_policy_violation', 'prompt_blocked'],
  [402, 'content_filter', 'prompt_blocked'],
  [402, 'quota_for_entity_exceeded', 'provider_balance_required'],
  [403, 'no_providers_available', 'provider_request_failed'],
  [403, 'FORBIDDEN', 'provider_request_failed'],
  [429, 'RATE_LIMITED', 'provider_rate_limited'],
  [503, 'UNAVAILABLE', 'provider_request_failed'],
]) {
  test(`a ${code} response stops after one provider request`, async (t) => {
    const provider = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { code } }, { status }));
    const response = await generateImageResponse({ prompt: 'a flying elephant', gatewayToken: 'test-gateway-key' });
    assert.equal((await response.json()).code, expectedCode);
    assert.equal(provider.mock.callCount(), 1);
  });
}

test('a dropped connection never submits a second image generation', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('connection reset'); });
  const response = await generateImageResponse({ prompt: 'a flying elephant', gatewayToken: 'test-gateway-key' });
  assert.equal((await response.json()).code, 'provider_request_failed');
  assert.equal(provider.mock.callCount(), 1);
});

test('a gateway safety refusal ends generation and suppresses upstream details', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async () => Response.json({
    error: { code: 'content_policy_violation', message: 'private upstream details' },
  }, { status: 403 }));
  const response = await generateImageResponse({ prompt: 'a flying elephant', gatewayToken: 'test-gateway-key' });
  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.code, 'prompt_blocked');
  assert.doesNotMatch(payload.error, /private upstream/);
  assert.equal(provider.mock.callCount(), 1);
});

test('a safety refusal in the gateway message overrides an apparent credential rejection', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async () => Response.json({
    error: { type: 'authentication_error', message: 'Image blocked by the content filter.' },
  }, { status: 401 }));
  const response = await generateImageResponse({ prompt: 'a flying elephant', gatewayToken: 'test-gateway-key' });
  assert.equal((await response.json()).code, 'prompt_blocked');
  assert.equal(provider.mock.callCount(), 1);
});

test('invalid edit references are rejected before a gateway request', async (t) => {
  delete process.env.POLLINATIONS_API_KEY;
  const provider = t.mock.method(globalThis, 'fetch', assert.fail);
  const response = await generateImageResponse({
    prompt: 'add white clouds', referenceImage: 'http://localhost/previous.png', gatewayToken: 'test-gateway-key',
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 'invalid_reference');
  assert.equal(provider.mock.callCount(), 0);
});

const artwork = 'data:image/png;base64,' + PNG;
const base = 'https://blob.example/previous.png';

test('sends the base followed by the original artwork to each eligible gateway edit model', async t => {
  const provider = t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(new URL(url).pathname, '/v1/images/edits');
    const edit = JSON.parse(body);
    assert.deepEqual(edit.images, [{ image_url: base }, { image_url: artwork }]);
    assert.equal(edit.size, undefined);
    if (edit.model === 'microsoft/mai-image-2.7') {
      return Response.json({ error: {
        type: 'no_providers_available', message: 'Free tier users do not have access to this model.',
      } }, { status: 403 });
    }
    return Response.json({ data: [{ b64_json: PNG }] });
  });
  const response = await generateImageResponse({
    prompt: 'Apply the supplied label to the jar.', referenceImage: base, artworkReference: artwork, gatewayToken: 'test',
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-mira-image-mode'), 'edit');
  assert.equal(response.headers.get('x-mira-image-model'), 'bfl/flux-2-max');
  assert.equal(provider.mock.callCount(), 2);
});

test('never sends an artwork edit to a provider that only receives one reference', async t => {
  const provider = t.mock.method(globalThis, 'fetch', () => Response.json({
    error: { type: 'authentication_error' },
  }, { status: 401 }));
  const input = { prompt: 'Apply the label.', referenceImage: base, artworkReference: artwork };
  const unconfigured = await generateImageResponse({ ...input, gatewayToken: '' });
  assert.equal(unconfigured.status, 503);
  assert.equal(provider.mock.callCount(), 0);
  const rejected = await generateImageResponse({ ...input, gatewayToken: 'test' });
  assert.equal(rejected.status, 503);
  assert.equal(provider.mock.callCount(), 1);
});

test('rejects incomplete, unsupported, oversized and restricted references before provider calls', async t => {
  const provider = t.mock.method(globalThis, 'fetch', assert.fail);
  const pngBytes = Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.alloc(1_500_000)]);
  const largeBase = 'data:image/png;base64,' + pngBytes.toString('base64');
  pngBytes[pngBytes.length - 1] = 1;
  for (const [referenceImage, artworkReference] of [
    ['', artwork], [base, ''], [base, null], [base, []], [base, base],
    ['http://10.0.0.5/base.jpg', artwork], [base, 'https://user:pass@blob.example/label.png'],
    [base, 'data:image/svg+xml;base64,PHN2Zy8+'], [base, 'data:image/jpeg;base64,' + PNG],
    [base, 'data:image/png;base64,invalid'], [largeBase, 'data:image/png;base64,' + pngBytes.toString('base64')],
  ]) {
    const response = await generateImageResponse({ prompt: 'Apply this label.', referenceImage, artworkReference, gatewayToken: 'test' });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'invalid_reference');
  }
  const query = await GET(new Request('https://example.test/api/generate-image?prompt=apply+the+label&artworkReference=label'));
  assert.equal(query.status, 400);
  assert.equal(provider.mock.callCount(), 0);
});
