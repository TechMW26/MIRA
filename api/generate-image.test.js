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

for (const status of [401, 402]) {
  test(`recovers from Pollinations ${status} with one gateway generation`, async (t) => {
    const upstream = t.mock.method(globalThis, 'fetch', async (url) => {
      if (new URL(url).hostname === 'gen.pollinations.ai') return new Response(null, { status });
      return Response.json({ data: [{ b64_json: PNG }] });
    });
    const response = await generateImageResponse({ prompt: 'a flying elephant', gatewayToken: 'test-gateway-key' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-mira-image-provider'), 'vercel-ai-gateway');
    assert.equal(response.headers.get('x-mira-image-mode'), 'generate');
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(PNG, 'base64'));
    assert.equal(upstream.mock.callCount(), 2);
    const target = new URL(upstream.mock.calls[1].arguments[0]);
    assert.equal(target.hostname, 'ai-gateway.vercel.sh');
    assert.equal(target.pathname, '/v1/images/generations');
    const body = JSON.parse(upstream.mock.calls[1].arguments[1].body);
    assert.equal(body.model, 'bfl/flux-2-max');
    assert.equal(body.prompt, 'a flying elephant');
    assert.equal(body.size, '1024x1024');
    assert.equal(response.headers.get('x-mira-image-model'), body.model);
  });
}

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
  assert.equal(body.model, 'bfl/flux-2-max');
  assert.equal(response.headers.get('x-mira-image-model'), body.model);
  assert.deepEqual(body.images, [{ image_url: referenceImage }]);
});

for (const [status, code, expectedCode] of [
  [400, 'content_policy_violation', 'prompt_blocked'],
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
  delete process.env.POLLINATIONS_API_KEY;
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
