import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePersistImage, POST, signMediaPath, verifyMediaPath } from './media.js';

const requestBody = {
  action: 'persist-image', prompt: 'Create an image of a flying elephant',
  userId: 'test-user', conversationId: 'test-chat', messageId: 'test-message',
};
const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6V8AAAAASUVORK5CYII=', 'base64');

function setTestEnv(t, key, value) {
  const original = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });
}

function mockImageProvider(t, responder) {
  setTestEnv(t, 'AI_GATEWAY_API_KEY', undefined);
  setTestEnv(t, 'VERCEL_OIDC_TOKEN', undefined);
  setTestEnv(t, 'POLLINATIONS_API_KEY', 'test-provider-key');
  setTestEnv(t, 'BLOB_READ_WRITE_TOKEN', 'test-storage-token');
  return t.mock.method(globalThis, 'fetch', responder ?? (() => Response.json({
    data: [{ b64_json: imageBytes.toString('base64'), media_type: 'image/png' }],
  })));
}

function mediaRequest(body = requestBody, headers = {}) {
  return new Request('https://example.test/api/media', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
}

test('media deletion tokens are bound to one exact generated path', () => {
  const previous = process.env.MIRA_MEDIA_SIGNING_SECRET;
  process.env.MIRA_MEDIA_SIGNING_SECRET = 'test-media-secret';
  try {
    const pathname = 'generated/user/chat/123-message.jpg';
    const token = signMediaPath(pathname);
    assert.ok(token);
    assert.equal(verifyMediaPath(pathname, token), true);
    assert.equal(verifyMediaPath('generated/other/chat/123-message.jpg', token), false);
  } finally {
    if (previous === undefined) delete process.env.MIRA_MEDIA_SIGNING_SECRET;
    else process.env.MIRA_MEDIA_SIGNING_SECRET = previous;
  }
});

test('the media API preserves generation failures and withholds upstream details', async t => {
  const provider = mockImageProvider(t, () => Response.json({ error: 'private upstream details' }, { status: 401 }));
  const response = await POST(mediaRequest());
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('x-mira-upstream-status'), '401');
  const payload = await response.json();
  assert.equal(payload.code, 'provider_authentication_failed');
  assert.doesNotMatch(payload.error, /private upstream details/);
  assert.equal(provider.mock.callCount(), 1);
  assert.notEqual(new URL(provider.mock.calls[0].arguments[0]).hostname, 'example.test');
});

test('missing storage configuration returns a storage code before generating', async t => {
  setTestEnv(t, 'BLOB_READ_WRITE_TOKEN', undefined);
  const provider = t.mock.method(globalThis, 'fetch', assert.fail);
  const response = await POST(mediaRequest());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'storage_not_configured');
  assert.equal(provider.mock.callCount(), 0);
});

test('stores the exact generated image once with its correct type, retention and deletion token', async t => {
  const provider = mockImageProvider(t);
  const writes = [];
  const { signal } = new AbortController();
  const response = await handlePersistImage(requestBody, {
    signal,
    save: async (pathname, bytes, options) => {
      writes.push({ pathname, bytes: Buffer.from(bytes), options });
      return { url: `https://blob.example.test/${pathname}` };
    },
  });

  assert.equal(response.status, 200);
  assert.equal(writes.length, 1);
  assert.equal(provider.mock.callCount(), 1);
  const { image } = await response.json();
  assert.deepEqual(writes[0].bytes, imageBytes);
  assert.equal(writes[0].options.contentType, 'image/png');
  assert.equal(writes[0].options.abortSignal, signal);
  assert.match(image.pathname, /^generated\/test-user\/test-chat\/\d+-test-message\.png$/);
  assert.equal(image.pathname, writes[0].pathname);
  assert.equal(image.url, `https://blob.example.test/${image.pathname}`);
  assert.equal(image.contentType, 'image/png');
  assert.equal(image.provider, 'pollinations');
  assert.equal(image.model, 'black-forest-labs/flux.2-max');
  assert.equal(image.mode, 'generate');
  assert.equal(image.expiresAt - image.createdAt, 30 * 24 * 60 * 60 * 1000);
  assert.equal(verifyMediaPath(image.pathname, image.deleteToken), true);
});

test('upload failures return a storage error without exposing SDK messages or an image URL', async t => {
  mockImageProvider(t);
  const response = await handlePersistImage(requestBody, {
    save: async () => { throw new Error('private storage transport details'); },
  });
  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.code, 'storage_write_failed');
  assert.doesNotMatch(payload.error, /private storage transport details/);
  assert.equal(payload.image, undefined);
});

test('saves the gateway model and original reference and keeps the edit at its source size by default', async t => {
  const provider = mockImageProvider(t);
  const referenceImage = 'https://blob.example.test/previous.png';
  const response = await handlePersistImage({ ...requestBody, referenceImage }, {
    gatewayToken: 'test-gateway-key', save: async () => ({ url: 'https://blob.example.test/edited.png' }),
  });
  assert.equal(response.status, 200);
  const { image } = await response.json();
  assert.equal(image.model, 'microsoft/mai-image-2.7');
  assert.equal(image.mode, 'edit');
  assert.equal(image.referenceImage, referenceImage);
  const body = JSON.parse(provider.mock.calls[0].arguments[1].body);
  assert.deepEqual(body.images, [{ image_url: referenceImage }]);
  assert.equal(body.size, undefined);
});
test('long scene details and literal line breaks survive both generation and storage', async t => {
  const provider = mockImageProvider(t);
  const prompt = 'A detailed landscape. '.repeat(230) + '\nPoster text:\nOPEN\nTODAY';
  const response = await handlePersistImage({ ...requestBody, prompt }, {
    save: async () => ({ url: 'https://blob.example.test/image.png' }),
  });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(provider.mock.calls[0].arguments[1].body).prompt, prompt);
  assert.equal((await response.json()).image.prompt, prompt);
});

test('an oversized image description is reported before any provider call', async t => {
  const provider = mockImageProvider(t);
  const response = await handlePersistImage({ ...requestBody, prompt: 'a'.repeat(32_001) });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 'prompt_too_long');
  assert.equal(provider.mock.callCount(), 0);
});

const labelEdit = {
  ...requestBody, referenceImage: 'https://store.public.blob.vercel-storage.com/generated/test-user/test-chat/previous.png',
  artworkReference: 'data:image/png;base64,' + imageBytes.toString('base64'),
};

test('requires a verified matching account before handing either image to the provider', async t => {
  setTestEnv(t, 'VITE_FIREBASE_API_KEY', 'fixture');
  const network = mockImageProvider(t, url => {
    assert.equal(new URL(url).hostname, 'identitytoolkit.googleapis.com');
    return Response.json({ users: [{ localId: 'test-user' }] });
  });
  assert.equal((await POST(mediaRequest(labelEdit))).status, 401);
  assert.equal(network.mock.callCount(), 0);
  const headers = { Authorization: 'Bearer fixture' };
  assert.equal((await POST(mediaRequest({ ...labelEdit, userId: 'other' }, headers))).status, 403);
  assert.equal((await POST(mediaRequest({ ...labelEdit, referenceImage: labelEdit.referenceImage.replace('test-user', 'other') }, headers))).status, 403);
  assert.equal((await POST(mediaRequest({ ...labelEdit, artworkReference: labelEdit.referenceImage.replace('test-user', 'other') }, headers))).status, 403);
  // A matching account reaches validation before generation; missing artwork cannot become a one-image edit.
  const empty = await POST(mediaRequest({ ...labelEdit, artworkReference: '' }, headers));
  assert.equal(empty.status, 400);
  assert.equal((await empty.json()).code, 'invalid_reference');
  assert.equal(network.mock.callCount(), 4);
});

test('caps streamed media requests without a content-length header before authentication', async t => {
  const network = t.mock.method(globalThis, 'fetch', assert.fail);
  const response = await POST(mediaRequest({ ...labelEdit, artworkReference: 'a'.repeat(4_100_001) }));
  assert.equal(response.status, 413);
  assert.equal(network.mock.callCount(), 0);
});

test('two-reference edits store only the output and omit uploaded source bytes from chat metadata', async t => {
  const provider = mockImageProvider(t);
  const base = 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, 1]).toString('base64');
  const writes = [];
  const response = await handlePersistImage({ ...labelEdit, referenceImage: base }, {
    gatewayToken: 'test', save: async (path, bytes) => {
      writes.push(Buffer.from(bytes));
      return { url: 'https://blob.example.test/' + path };
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(writes, [imageBytes]);
  assert.deepEqual(JSON.parse(provider.mock.calls[0].arguments[1].body).images, [
    { image_url: base }, { image_url: labelEdit.artworkReference },
  ]);
  const payload = await response.json();
  assert.equal(payload.image.mode, 'edit');
  assert.doesNotMatch(JSON.stringify(payload), /base64|artworkReference|referenceImage/);
});
