import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deepSeekChatResponse,
  managedFallbackResponse,
  miraChatResponse,
  isMiraFallbackEligible,
  POST,
  sanitizeTools,
} from './chat.js';

test('allows fallback only for retryable MIRA outages', () => {
  assert.equal(isMiraFallbackEligible(Object.assign(new Error('busy'), { status: 503 })), true);
  assert.equal(isMiraFallbackEligible(Object.assign(new Error('rate limited'), { status: 429 })), true);
  assert.equal(isMiraFallbackEligible(Object.assign(new Error('bad token'), { status: 401 })), false);
  assert.equal(isMiraFallbackEligible(Object.assign(new Error('bad request'), { status: 400 })), false);
});

async function providerTestChat(t, fetchImpl) {
  const previous = { SCRIPT_NINJA_KEY: process.env.SCRIPT_NINJA_KEY, DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY };
  process.env.SCRIPT_NINJA_KEY = 'test-primary-key';
  process.env.DEEPSEEK_API_KEY = 'test-fallback-key';
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  t.mock.method(globalThis, 'fetch', fetchImpl);
  const { POST: post } = await import(`./chat.js?primary-errors=${encodeURIComponent(t.name)}`);
  return (model = 'mira-pro') => post(new Request('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': 'test-primary-errors' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Explain the follow-up.' }] }),
  }));
}

test('a configured primary returns the specific rejection without retrying, switching provider or echoing details', async t => {
  const cases = [
    [400, 'Invalid request body: private upstream details', 'mira_provider_request_rejected', 422],
    [400, 'Too big: expected array to have <=30 items', 'mira_context_length', 413],
    [400, 'Too big: expected string to have <=30000 characters', 'mira_context_length', 413],
    [402, 'Insufficient credits', 'mira_provider_billing', 503],
    [403, 'Permission denied', 'mira_provider_access_denied', 503],
    [409, 'Billing reconciliation is required.', 'mira_provider_billing', 503],
    [404, 'Unknown model', 'mira_model_unavailable', 503],
    [422, { code: 'content_policy_violation' }, 'mira_request_declined', 422],
    [429, { code: 'insufficient_quota' }, 'mira_provider_billing', 503],
  ];
  let problem;
  let requests = 0;
  const chat = await providerTestChat(t, async url => {
    requests += 1;
    assert.equal(String(url), 'https://scriptninja.pro/api/v1/chat/completions');
    return Response.json({ error: problem.body }, { status: problem.status });
  });
  for (const [status, reason, code, httpStatus] of cases) {
    problem = { status, body: typeof reason === 'string' ? reason : { ...reason, message: 'private upstream details' } };
    const result = await chat();
    const body = await result.json();
    assert.equal(result.status, httpStatus);
    assert.equal(body.code, code);
    assert.equal(body.retryable, false);
    assert.doesNotMatch(body.error, /not fully configured|private upstream details/i);
  }
  assert.equal(requests, cases.length);
});

test('a rate-limited Fast model reports recovery timing and leaves the Pro primary available', async t => {
  const models = [];
  const chat = await providerTestChat(t, async (url, options) => {
    const { model } = JSON.parse(options.body);
    models.push(model);
    if (model === 'ninja-pro') {
      return Response.json({ choices: [{ message: { content: 'Pro answer' }, finish_reason: 'stop' }] });
    }
    const status = model === 'ninja-fast' ? 429 : 503;
    return Response.json({ error: 'busy' }, { status });
  });
  let firstCallCount = 0;
  for (let i = 0; i < 2; i++) {
    const result = await chat('mira-fast');
    assert.equal(result.status, 429);
    assert.ok(Number(result.headers.get('retry-after')) > 0);
    assert.equal((await result.json()).code, 'mira_provider_rate_limited');
    if (i === 0) firstCallCount = models.length;
    else assert.equal(models.length, firstCallCount);
  }
  const pro = await chat('mira-pro');
  assert.equal(pro.status, 200);
  assert.equal(pro.headers.get('x-mira-provider'), 'script-ninja');
  assert.equal(JSON.parse(await pro.text()).message.content, 'Pro answer');
  assert.deepEqual(models.slice(0, 2), ['ninja-fast', 'ninja-fast']);
  assert.ok(models.slice(2, -1).includes('deepseek-v4-flash'));
  assert.equal(models.at(-1), 'ninja-pro');
});

test('returns a stream-compatible DeepSeek response for desktop coding fallback', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'deepseek-server-secret';
  globalThis.fetch = async () => new Response(JSON.stringify({
    model: 'deepseek-v4-flash',
    choices: [{ message: { content: 'Fast answer.' } }],
  }), { status: 200 });
  try {
    const response = await deepSeekChatResponse({
      messages: [{ role: 'user', content: 'Hello' }],
      think: false,
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-mira-provider'), 'deepseek');
    assert.deepEqual(JSON.parse((await response.text()).trim()), {
      model: 'deepseek-v4-flash',
      message: { content: 'Fast answer.' },
      done: true,
      done_reason: 'stop',
    });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = originalKey;
  }
});

test('returns a stream-compatible managed response when the model server is unavailable', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.POLLINATIONS_API_KEY;
  process.env.POLLINATIONS_API_KEY = 'server-secret';
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/text/models')) return new Response(JSON.stringify([]), { status: 200 });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Recovered answer.' } }] }), { status: 200 });
  };
  try {
    const response = await managedFallbackResponse({
      messages: [{ role: 'user', content: 'Hello' }],
      tools: [{ type: 'function', function: { name: 'not.allowed', parameters: { type: 'object' } } }],
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-mira-recovery'), 'managed');
    assert.deepEqual(JSON.parse((await response.text()).trim()), {
      message: { content: 'Recovered answer.' },
      done: true,
    });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.POLLINATIONS_API_KEY;
    else process.env.POLLINATIONS_API_KEY = originalKey;
  }
});

test('proxies the streaming MIRA response from the primary provider', async () => {
  const originalFetch = globalThis.fetch;
  const originalBaseUrl = process.env.MIRA_OPENAI_BASE_URL;
  const originalKey = process.env.MIRA_API_TOKEN;
  const originalModel = process.env.MIRA_CHAT_MODEL;
  process.env.MIRA_OPENAI_BASE_URL = 'https://mira.example.test/v1';
  process.env.MIRA_API_TOKEN = 'mira-server-secret';
  process.env.MIRA_CHAT_MODEL = 'MIRA:latest';
  const sseBody = 'data: {"choices":[{"delta":{"content":"Hello from MIRA."}}]}\n\ndata: [DONE]\n\n';
  let captured;
  globalThis.fetch = async (url, options = {}) => {
    captured = {
      url: String(url),
      authorization: options.headers?.Authorization,
      body: JSON.parse(options.body || '{}'),
    };
    return new Response(sseBody, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  try {
    const freshModule = await import(`./chat.js?mira-primary=${Date.now()}`);
    const response = await freshModule.miraChatResponse({
      messages: [{ role: 'user', content: 'Hello MIRA' }],
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-mira-provider'), 'mira');
    assert.equal(response.headers.get('content-type'), 'text/event-stream');
    assert.equal(await response.text(), sseBody);
    assert.equal(captured.url, 'https://mira.example.test/v1/chat/completions');
    assert.equal(captured.authorization, 'Bearer mira-server-secret');
    assert.equal(captured.body.model, 'MIRA:latest');
    assert.equal(captured.body.stream, true);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBaseUrl === undefined) delete process.env.MIRA_OPENAI_BASE_URL;
    else process.env.MIRA_OPENAI_BASE_URL = originalBaseUrl;
    if (originalKey === undefined) delete process.env.MIRA_API_TOKEN;
    else process.env.MIRA_API_TOKEN = originalKey;
    if (originalModel === undefined) delete process.env.MIRA_CHAT_MODEL;
    else process.env.MIRA_CHAT_MODEL = originalModel;
  }
});

test('routes web chat through the MIRA primary provider when configured', async () => {
  const originalFetch = globalThis.fetch;
  const originalBaseUrl = process.env.MIRA_OPENAI_BASE_URL;
  const originalKey = process.env.MIRA_API_TOKEN;
  const originalDeepSeekKey = process.env.DEEPSEEK_API_KEY;
  process.env.MIRA_OPENAI_BASE_URL = 'https://mira-primary.test/v1';
  process.env.MIRA_API_TOKEN = 'mira-server-secret';
  process.env.DEEPSEEK_API_KEY = 'web-fallback-key';
  const requestedUrls = [];
  globalThis.fetch = async (url) => {
    const target = String(url);
    requestedUrls.push(target);
    if (target === 'https://mira-primary.test/v1/chat/completions') {
      return new Response('data: {"choices":[{"delta":{"content":"Primary MIRA answer."}}]}\n\ndata: [DONE]\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    throw new Error(`Unexpected provider request: ${target}`);
  };
  try {
    const freshModule = await import(`./chat.js?mira-primary-route=${Date.now()}`);
    const response = await freshModule.POST(new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello MIRA' }] }),
    }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-mira-provider'), 'mira');
    assert.match(await response.text(), /Primary MIRA answer/);
    assert.equal(requestedUrls.some((url) => /deepseek/i.test(url)), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBaseUrl === undefined) delete process.env.MIRA_OPENAI_BASE_URL;
    else process.env.MIRA_OPENAI_BASE_URL = originalBaseUrl;
    if (originalKey === undefined) delete process.env.MIRA_API_TOKEN;
    else process.env.MIRA_API_TOKEN = originalKey;
    if (originalDeepSeekKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = originalDeepSeekKey;
  }
});

test('falls back to DeepSeek Flash when the MIRA primary provider fails', async () => {
  const originalFetch = globalThis.fetch;
  const originalBaseUrl = process.env.MIRA_OPENAI_BASE_URL;
  const originalKey = process.env.MIRA_API_TOKEN;
  const originalDeepSeekKey = process.env.DEEPSEEK_API_KEY;
  process.env.MIRA_OPENAI_BASE_URL = 'https://mira-down.test/v1';
  process.env.MIRA_API_TOKEN = 'mira-server-secret';
  process.env.DEEPSEEK_API_KEY = 'web-fallback-key';
  let miraAttempts = 0;
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target === 'https://mira-down.test/v1/chat/completions') {
      miraAttempts += 1;
      return new Response(JSON.stringify({ error: 'model loading' }), { status: 503 });
    }
    if (target === 'https://api.deepseek.com/chat/completions') {
      return new Response(JSON.stringify({
        model: 'deepseek-v4-flash',
        choices: [{ message: { content: 'DeepSeek recovered.' } }],
      }), { status: 200 });
    }
    throw new Error(`Unexpected provider request: ${target}`);
  };
  try {
    const freshModule = await import(`./chat.js?mira-deepseek-fallback=${Date.now()}`);
    const response = await freshModule.POST(new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }] }),
    }));
    assert.equal(response.status, 200);
    assert.equal(miraAttempts, 2);
    assert.equal(response.headers.get('x-mira-provider'), 'deepseek');
    assert.equal(response.headers.get('x-mira-recovery'), 'mira-retryable-outage');
    assert.match(await response.text(), /DeepSeek recovered/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBaseUrl === undefined) delete process.env.MIRA_OPENAI_BASE_URL;
    else process.env.MIRA_OPENAI_BASE_URL = originalBaseUrl;
    if (originalKey === undefined) delete process.env.MIRA_API_TOKEN;
    else process.env.MIRA_API_TOKEN = originalKey;
    if (originalDeepSeekKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = originalDeepSeekKey;
  }
});

test('never hides MIRA authentication failures behind DeepSeek', async () => {
  const originalFetch = globalThis.fetch;
  const originalBaseUrl = process.env.MIRA_OPENAI_BASE_URL;
  const originalKey = process.env.MIRA_API_TOKEN;
  const originalDeepSeekKey = process.env.DEEPSEEK_API_KEY;
  process.env.MIRA_OPENAI_BASE_URL = 'https://mira-auth.test/v1';
  process.env.MIRA_API_TOKEN = 'invalid-mira-secret';
  process.env.DEEPSEEK_API_KEY = 'web-fallback-key';
  const requestedUrls = [];
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    return new Response(JSON.stringify({ error: 'invalid bearer token' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const freshModule = await import(`./chat.js?mira-auth-failure=${Date.now()}`);
    const response = await freshModule.POST(new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }] }),
    }));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: 'The MIRA API credential is missing or invalid.',
      code: 'mira_primary_authentication_failed',
      retryable: false,
    });
    assert.deepEqual(requestedUrls, ['https://mira-auth.test/v1/chat/completions']);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBaseUrl === undefined) delete process.env.MIRA_OPENAI_BASE_URL;
    else process.env.MIRA_OPENAI_BASE_URL = originalBaseUrl;
    if (originalKey === undefined) delete process.env.MIRA_API_TOKEN;
    else process.env.MIRA_API_TOKEN = originalKey;
    if (originalDeepSeekKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = originalDeepSeekKey;
  }
});

test('fails over to DeepSeek when the MIRA gateway returns a 200 error page', async () => {
  const originalFetch = globalThis.fetch;
  const originalBaseUrl = process.env.MIRA_OPENAI_BASE_URL;
  const originalKey = process.env.MIRA_API_TOKEN;
  const originalDeepSeekKey = process.env.DEEPSEEK_API_KEY;
  process.env.MIRA_OPENAI_BASE_URL = 'https://mira-buffered-error.test/v1';
  process.env.MIRA_API_TOKEN = 'mira-server-secret';
  process.env.DEEPSEEK_API_KEY = 'web-fallback-key';
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target === 'https://mira-buffered-error.test/v1/chat/completions') {
      return new Response('<!DOCTYPE html><html><body>The tunnel is temporarily unavailable.</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    if (target === 'https://api.deepseek.com/chat/completions') {
      return new Response(JSON.stringify({
        model: 'deepseek-v4-flash',
        choices: [{ message: { content: 'DeepSeek recovered.' } }],
      }), { status: 200 });
    }
    throw new Error(`Unexpected provider request: ${target}`);
  };
  try {
    const freshModule = await import(`./chat.js?mira-buffered-error=${Date.now()}`);
    const response = await freshModule.POST(new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }] }),
    }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-mira-provider'), 'deepseek');
    assert.match(await response.text(), /DeepSeek recovered/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBaseUrl === undefined) delete process.env.MIRA_OPENAI_BASE_URL;
    else process.env.MIRA_OPENAI_BASE_URL = originalBaseUrl;
    if (originalKey === undefined) delete process.env.MIRA_API_TOKEN;
    else process.env.MIRA_API_TOKEN = originalKey;
    if (originalDeepSeekKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = originalDeepSeekKey;
  }
});

test('rejects raw images on the general chat endpoint', async () => {
  const response = await POST(new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: 'Describe this' }],
      images: [{ base64: 'YWJj', mimeType: 'image/png' }],
    }),
  }));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /only by \/api\/analyze/i);
});

test('accepts the desktop screen-context schema for the native companion relay', () => {
  const tools = sanitizeTools([{
    type: 'function',
    function: {
      name: 'desktop.screen_context',
      description: 'Inspect the current desktop screen.',
      parameters: {
        type: 'object',
        properties: { focus: { type: 'string' } },
        required: ['focus'],
      },
    },
  }]);
  assert.equal(tools.length, 1);
  assert.equal(tools[0].function.name, 'desktop.screen_context');
});

test('requires MIRA primary configuration even when DeepSeek exists', async () => {
  const originalFetch = globalThis.fetch;
  const originalBaseUrl = process.env.MIRA_OPENAI_BASE_URL;
  const originalMiraKey = process.env.MIRA_API_TOKEN;
  const originalDeepSeekKey = process.env.DEEPSEEK_API_KEY;
  delete process.env.MIRA_OPENAI_BASE_URL;
  delete process.env.MIRA_API_TOKEN;
  process.env.DEEPSEEK_API_KEY = 'fallback-only-key';
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  try {
    const freshModule = await import(`./chat.js?all-unavailable=${Date.now()}`);
    const response = await freshModule.POST(new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }] }),
    }));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: 'The MIRA API is not fully configured.',
      code: 'mira_primary_not_configured',
      retryable: false,
    });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBaseUrl === undefined) delete process.env.MIRA_OPENAI_BASE_URL;
    else process.env.MIRA_OPENAI_BASE_URL = originalBaseUrl;
    if (originalMiraKey === undefined) delete process.env.MIRA_API_TOKEN;
    else process.env.MIRA_API_TOKEN = originalMiraKey;
    if (originalDeepSeekKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = originalDeepSeekKey;
  }
});
