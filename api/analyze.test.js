import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPollinationsVisionPayload,
  generatePollinationsVisionAnalysis,
  generateVisionAnalysis,
  POST,
} from './analyze.js';

test('builds Pollinations vision requests only when image input is present', () => {
  assert.throws(
    () => buildPollinationsVisionPayload({ prompt: 'Explain this', images: [] }),
    /image is required/i,
  );
  const payload = buildPollinationsVisionPayload({
    prompt: 'Read this image',
    images: [{ mimeType: 'image/png', base64: 'YWJj' }],
  });
  assert.equal(payload.model, 'openai');
  assert.deepEqual(payload.messages[0].content[0], { type: 'text', text: 'Read this image' });
  assert.deepEqual(payload.messages[0].content[1], {
    type: 'image_url',
    image_url: { url: 'data:image/png;base64,YWJj' },
  });
});

test('honors an explicit Pollinations vision model override', () => {
  const previous = process.env.POLLINATIONS_VISION_MODEL;
  process.env.POLLINATIONS_VISION_MODEL = 'gpt-4o';
  try {
    const payload = buildPollinationsVisionPayload({
      prompt: 'Read this image',
      images: [{ mimeType: 'image/jpeg', base64: 'YWJj' }],
    });
    assert.equal(payload.model, 'gpt-4o');
  } finally {
    if (previous === undefined) delete process.env.POLLINATIONS_VISION_MODEL;
    else process.env.POLLINATIONS_VISION_MODEL = previous;
  }
});

test('streams image analysis through Pollinations with bearer authentication', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.POLLINATIONS_API_KEY;
  process.env.POLLINATIONS_API_KEY = 'pollinations-secret';
  let upstream;
  globalThis.fetch = async (url, options) => {
    upstream = { url: String(url), options };
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'Visible image details' } }],
    }), { status: 200 });
  };

  try {
    const result = await generatePollinationsVisionAnalysis({
      prompt: 'Describe it',
      images: [{ mimeType: 'image/jpeg', base64: 'YWJj' }],
    });
    assert.equal(result, 'Visible image details');
    assert.equal(upstream.url, 'https://gen.pollinations.ai/v1/chat/completions');
    assert.equal(upstream.options.headers.Authorization, 'Bearer pollinations-secret');
    assert.doesNotMatch(upstream.options.body, /pollinations-secret/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.POLLINATIONS_API_KEY;
    else process.env.POLLINATIONS_API_KEY = originalKey;
  }
});

test('reports when neither server-side vision connection is configured', async () => {
  const previousKey = process.env.POLLINATIONS_API_KEY;
  delete process.env.POLLINATIONS_API_KEY;
  try {
    await assert.rejects(generateVisionAnalysis({
      prompt: 'Describe it', images: [{ mimeType: 'image/png', base64: 'YWJj' }], gatewayToken: '',
    }), { status: 503, message: /not configured/i });
  } finally {
    if (previousKey !== undefined) process.env.POLLINATIONS_API_KEY = previousKey;
  }
});

test('uses only the configured Pollinations service outside the project gateway', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.POLLINATIONS_API_KEY;
  const calls = [];
  process.env.POLLINATIONS_API_KEY = 'vision-key';
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'Pollinations visual details' } }],
    }), { status: 200 });
  };

  try {
    const result = await generateVisionAnalysis({
      gatewayToken: '', prompt: 'Describe it',
      images: [{ mimeType: 'image/jpeg', base64: 'YWJj' }],
    });
    assert.equal(result, 'Pollinations visual details');
    assert.equal(calls.some((url) => url.includes('gen.pollinations.ai')), true);
    assert.equal(calls.some((url) => url.includes('googleapis.com')), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.POLLINATIONS_API_KEY;
    else process.env.POLLINATIONS_API_KEY = originalKey;
  }
});

const sample = { prompt: 'Describe it', images: [{ mimeType: 'image/png', base64: 'YWJj' }] };

function analysisRequest(body, headers = {}) {
  return new Request('http://localhost/api/analyze', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
}

function fixtureEnv(t, name, value) {
  const previous = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

test('signed-out requests are rejected before provider work and cannot claim an account', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  for (const body of [sample, { ...sample, accountId: 'another-account' }]) {
    const response = await POST(analysisRequest(body));
    assert.equal(response.status, 401);
    assert.match(response.headers.get('Cache-Control'), /no-store/);
  }
});

test('verifies the account and passes only the prompt and inline images to the project gateway', async (t) => {
  fixtureEnv(t, 'VITE_FIREBASE_API_KEY', 'fixture-identity');
  fixtureEnv(t, 'AI_GATEWAY_API_KEY', 'fixture-gateway');
  const gatewayCalls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://identitytoolkit.googleapis.com/')) {
      const { idToken } = JSON.parse(options.body);
      return idToken === 'fixture-session'
        ? Response.json({ users: [{ localId: 'fixture-account' }] })
        : new Response(null, { status: 400 });
    }
    assert.equal(url, 'https://ai-gateway.vercel.sh/v1/chat/completions');
    gatewayCalls.push(options);
    return Response.json({ choices: [{ message: { content: 'A red circle and a blue square.' } }] });
  });
  const headers = { Authorization: 'Bearer fixture-session' };
  assert.equal((await POST(analysisRequest(sample, { Authorization: 'Bearer bad' }))).status, 401);
  assert.equal((await POST(analysisRequest({ ...sample, accountId: 'other' }, headers))).status, 403);
  const rejected = await POST(analysisRequest({ ...sample, images: [] }, headers));
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).error, /image is required/i);
  assert.equal(gatewayCalls.length, 0);

  const response = await POST(analysisRequest({ ...sample, accountId: 'fixture-account' }, headers));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).result, 'A red circle and a blue square.');
  assert.equal(gatewayCalls.length, 1);
  const [request] = gatewayCalls;
  assert.equal(request.headers.Authorization, 'Bearer fixture-gateway');
  assert.equal(request.redirect, 'error');
  assert.doesNotMatch(request.body, /fixture-account|fixture-session|fixture-gateway/);
  assert.equal(JSON.parse(request.body).model, 'openai/gpt-4o-mini');
  assert.equal(JSON.parse(request.body).messages[0].content[1].image_url.url, 'data:image/png;base64,YWJj');
});

test('a gateway rejection is sanitized and never forwards the images to a second service', async (t) => {
  for (const [status, code, expectedStatus, message] of [
    [401, 'invalid_api_key', 503, /server credential/i], [403, 'no_providers_available', 503, /access/i],
    [402, 'insufficient_funds', 503, /credit/i], [403, 'content_policy_violation', 422, /content policy/i],
    [404, 'model_not_found', 503, /model is unavailable/i], [429, 'rate_limit', 429, /rate limited/i],
  ]) {
    const mock = t.mock.method(globalThis, 'fetch', async (url) => {
      assert.equal(url, 'https://ai-gateway.vercel.sh/v1/chat/completions');
      return Response.json({ error: { code, message: 'sensitive upstream details' } }, { status });
    });
    await assert.rejects(generateVisionAnalysis({ ...sample, gatewayToken: 'test-gateway' }), {
      status: expectedStatus, message,
    });
    assert.equal(mock.mock.callCount(), status === 429 ? 2 : 1);
    mock.mock.restore();
  }
});

test('an HTTP 200 Pollinations balance notice cannot become verified image evidence', async (t) => {
  fixtureEnv(t, 'POLLINATIONS_API_KEY', 'fixture-pollinations');
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: 'This request needs about $0.0160 available. That is more than your balance. If this isn’t your Pollinations account, contact whoever runs the app.' } }],
  }));
  await assert.rejects(generateVisionAnalysis({ ...sample, gatewayToken: '' }), { status: 503, message: /credit/i });
});

test('an explicit content-filter finish cannot masquerade as a visual description', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ choices: [{ finish_reason: 'content_filter', message: { content: 'Declined' } }] }));
  await assert.rejects(generateVisionAnalysis({ ...sample, gatewayToken: 'fixture' }), { status: 422, message: /content policy/i });
});
