import test from 'node:test';
import assert from 'node:assert/strict';
import { persistGeneratedImageAsset } from './generatedImage.js';

const request = { prompt: 'A flying elephant', userId: 'test-user', conversationId: 'chat', messageId: 'turn' };

test('one image request returns the stored asset and forwards the original reference on edits', async t => {
  const referenceImage = 'https://example.org/elephant.png';
  const image = { url: 'https://example.org/flying.png', mode: 'edit' };
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/media');
    const body = JSON.parse(options.body);
    assert.equal(body.action, 'persist-image');
    assert.equal(body.referenceImage, referenceImage);
    assert.equal(body.messageId, request.messageId);
    return Response.json({ image });
  });
  assert.deepEqual(await persistGeneratedImageAsset({ ...request, referenceImage }), image);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('reports generation and storage failures separately without copying raw provider diagnostics', async t => {
  let code;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code, error: 'private diagnostic' }, {status: 503}));
  for (const [reason, expected] of [
    ['provider_authentication_failed', /connection to the image provider/],
    ['provider_balance_required', /account needs credit/],
    ['storage_write_failed', /generated the image, but couldn’t save/],
    ['unknown', /couldn’t generate the image/],
  ]) {
    code = reason;
    await assert.rejects(persistGeneratedImageAsset(request), err => expected.test(err.message) && !err.message.includes('private diagnostic'));
  }
});
